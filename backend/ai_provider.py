"""Server-side AI provider configuration and the provisional Chat Completions adapter.

Refinement is disabled unless DAYMOTE_AI_PROVIDER names a supported provider and every required value is
valid. The adapter only talks to endpoints on a fixed allowlist, never follows redirects and never reads proxy
or netrc settings from the environment. Errors carry a stable code, never a provider body or credential.
"""

import json
import os
import re
import time
from dataclasses import dataclass, field
from typing import Protocol

import httpx2

from backend.ai_editor import PROMPT_VERSION, editor_messages

MAX_RESPONSE_BYTES = 512 * 1024
MODEL_PATTERN = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,63}")
KEY_PATTERN = re.compile(r"[\x21-\x7e]{16,256}")
DEFAULT_TIMEOUT_SECONDS = 30
TIMEOUT_RANGE = range(5, 121)

# Provisional selection: DeepSeek's OpenAI-compatible Chat Completions API with JSON output mode.
# Adding a provider or endpoint is a reviewed code change, not runtime configuration.
PROVIDERS: dict[str, tuple[str, ...]] = {
    "deepseek": ("https://api.deepseek.com/chat/completions", "https://api.deepseek.com/v1/chat/completions"),
}


class ProviderFailure(Exception):
    """A provider call ended without a usable result. `code` is stable and contains no provider content."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


@dataclass(frozen=True)
class ProviderResult:
    content: str
    input_tokens: int | None = None
    output_tokens: int | None = None


class Refiner(Protocol):
    provider: str
    model: str
    prompt_version: str

    def refine(self, source: str) -> ProviderResult: ...


@dataclass(frozen=True)
class AiSettings:
    provider: str
    model: str
    endpoint: str
    timeout_seconds: float
    api_key: str = field(repr=False)


@dataclass(frozen=True)
class AiConfiguration:
    settings: AiSettings | None
    reason: str  # configured, not_configured or invalid_configuration
    problem: str | None = None  # the variable name only, never its value


def configuration_from_environment(environ: dict[str, str] | None = None) -> AiConfiguration:
    env = os.environ if environ is None else environ
    provider = env.get("DAYMOTE_AI_PROVIDER", "").strip()
    if not provider:
        return AiConfiguration(None, "not_configured")

    def invalid(name: str) -> AiConfiguration:
        return AiConfiguration(None, "invalid_configuration", name)

    if provider not in PROVIDERS:
        return invalid("DAYMOTE_AI_PROVIDER")
    model = env.get("DAYMOTE_AI_MODEL", "")
    if not MODEL_PATTERN.fullmatch(model):
        return invalid("DAYMOTE_AI_MODEL")
    key = env.get("DAYMOTE_AI_API_KEY", "")
    if not KEY_PATTERN.fullmatch(key):
        return invalid("DAYMOTE_AI_API_KEY")
    timeout_text = env.get("DAYMOTE_AI_TIMEOUT_SECONDS", "") or str(DEFAULT_TIMEOUT_SECONDS)
    if not re.fullmatch(r"[0-9]{1,3}", timeout_text) or int(timeout_text) not in TIMEOUT_RANGE:
        return invalid("DAYMOTE_AI_TIMEOUT_SECONDS")
    endpoint = env.get("DAYMOTE_AI_ENDPOINT", "") or PROVIDERS[provider][0]
    if endpoint not in PROVIDERS[provider]:
        return invalid("DAYMOTE_AI_ENDPOINT")
    return AiConfiguration(AiSettings(provider, model, endpoint, float(timeout_text), key), "configured")


def max_tokens(source: str) -> int:
    return min(8_192, 512 + len(source))


def count(value: object) -> int | None:
    return value if type(value) is int and 0 <= value < 2**31 else None


class ChatCompletionsProvider:
    """OpenAI-compatible Chat Completions with `response_format: json_object`."""

    prompt_version = PROMPT_VERSION

    def __init__(self, settings: AiSettings, *, transport: httpx2.BaseTransport | None = None) -> None:
        self._settings = settings
        self._transport = transport
        self.provider = settings.provider
        self.model = settings.model

    def __repr__(self) -> str:
        return f"ChatCompletionsProvider(provider={self.provider!r}, model={self.model!r})"

    def request_body(self, source: str) -> dict:
        return {
            "model": self.model,
            "messages": editor_messages(source),
            "response_format": {"type": "json_object"},
            "temperature": 0,
            "max_tokens": max_tokens(source),
            "stream": False,
        }

    def refine(self, source: str) -> ProviderResult:
        settings = self._settings
        deadline = time.monotonic() + settings.timeout_seconds
        body = json.dumps(self.request_body(source), ensure_ascii=False).encode("utf-8")
        headers = {
            "Authorization": "Bearer " + settings.api_key, "Content-Type": "application/json",
            "Accept": "application/json",
        }
        timeout = httpx2.Timeout(settings.timeout_seconds, connect=min(10.0, settings.timeout_seconds))
        try:
            with httpx2.Client(
                timeout=timeout, transport=self._transport, trust_env=False, follow_redirects=False,
            ) as client, client.stream("POST", settings.endpoint, headers=headers, content=body) as response:
                status = response.status_code
                raw = bytearray()
                for chunk in response.iter_bytes():
                    raw.extend(chunk)
                    if len(raw) > MAX_RESPONSE_BYTES:
                        raise ProviderFailure("oversized_output")
                    if time.monotonic() > deadline:
                        raise ProviderFailure("provider_timeout")
        except ProviderFailure:
            raise
        except (httpx2.ConnectError, httpx2.ConnectTimeout, httpx2.PoolTimeout):
            # The request was not delivered. A new explicit attempt is safe.
            raise ProviderFailure("provider_unavailable") from None
        except (httpx2.TimeoutException, httpx2.TransportError):
            # The provider may have received and billed the request. The outcome is unknown.
            raise ProviderFailure("provider_timeout") from None
        if status == 429:
            raise ProviderFailure("provider_throttled")
        if status >= 500:
            raise ProviderFailure("provider_unavailable")
        if status != 200:
            raise ProviderFailure("provider_rejected")
        return parse_envelope(bytes(raw))


def parse_envelope(raw: bytes) -> ProviderResult:
    try:
        data = json.loads(raw.decode("utf-8"))
        choice = data["choices"][0]
        message = choice["message"]
        content = message["content"]
        finish = choice.get("finish_reason")
        usage = data.get("usage") or {}
    except (ValueError, KeyError, IndexError, TypeError, AttributeError):
        raise ProviderFailure("invalid_output") from None
    if type(data) is not dict or not isinstance(message, dict) or len(data["choices"]) != 1:
        raise ProviderFailure("invalid_output")
    if finish == "length":
        raise ProviderFailure("oversized_output")
    if finish == "content_filter":
        raise ProviderFailure("provider_rejected")
    if finish != "stop" or type(content) is not str or message.get("tool_calls"):
        raise ProviderFailure("invalid_output")
    if not isinstance(usage, dict):
        usage = {}
    return ProviderResult(content, count(usage.get("prompt_tokens")), count(usage.get("completion_tokens")))


def build_refiner(configuration: AiConfiguration) -> ChatCompletionsProvider | None:
    """Production construction. There is no fake or fallback refiner here."""
    if configuration.settings is None:
        return None
    return ChatCompletionsProvider(configuration.settings)
