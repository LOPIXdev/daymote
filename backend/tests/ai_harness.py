"""Test-only ASGI entry point: the production app with a scripted, in-process provider transport.

Used by the disposable web browser gate (`web/tests/browser.mjs`) and the Kotlin live loopback driver
(`tools/kotlin_live_loopback.py`). `backend.main` never imports this module and production construction has
no fake or fallback refiner. The real `ChatCompletionsProvider` adapter, editor instruction, envelope parser,
candidate checks, storage and routes run unchanged. Only the HTTP transport is replaced, so nothing leaves the
process. The control routes live outside `/api/v1`, are not proxied to the browser origin and exist only here.

Run: `python -m uvicorn backend.tests.ai_harness:app --host 127.0.0.1 --port <port>` with the usual
disposable `DAYMOTE_*` variables. Do not set `DAYMOTE_AI_*`. The harness supplies a synthetic key.
"""

import json
import threading
from collections import deque
from contextlib import asynccontextmanager

import httpx2
from fastapi import HTTPException, Request

from backend.ai_provider import PROVIDERS, AiSettings, ChatCompletionsProvider
from backend.main import app, lifespan
from backend.refinement_storage import RefinementStore

KEY = "sk-harness-" + "Q7" * 20  # Synthetic. Only the adapter's Authorization header may carry it.
SETTINGS = AiSettings("deepseek", "harness-editor", PROVIDERS["deepseek"][0], 20.0, KEY)
ACTIONS = {"edit", "unchanged", "risky", "invalid", "status"}
HOLD_SECONDS = 30


def safe_edit(source: str) -> str:
    """Keeps digits, negations and words: trim, capitalize and end with a period."""
    text = source.strip()
    return text[:1].upper() + text[1:] + ("" if text.endswith(".") else ".")


class ScriptedTransport(httpx2.BaseTransport):
    """Answers like a Chat Completions endpoint from a queue of scripted actions and records each request."""

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.script: deque[dict] = deque()
        self.requests: list[dict] = []
        self.gates: dict[str, threading.Event] = {}
        self.held: set[str] = set()

    def reset(self) -> None:
        with self.lock:
            for gate in self.gates.values():
                gate.set()
            self.script.clear()
            self.requests.clear()
            self.gates.clear()
            self.held.clear()

    def handle_request(self, request: httpx2.Request) -> httpx2.Response:
        body = json.loads(request.read())
        source = json.loads(body["messages"][1]["content"])["text"]
        with self.lock:
            self.requests.append({
                "url": str(request.url), "source": source, "keys": sorted(body),
                "message_roles": [message["role"] for message in body["messages"]],
                "user_content": body["messages"][1]["content"],
                "authorized": request.headers.get("authorization") == "Bearer " + KEY,
            })
            action = self.script.popleft() if self.script else {"kind": "edit"}
            hold = action.get("hold")
            gate = self.gates.setdefault(hold, threading.Event()) if hold else None
            if hold:
                self.held.add(hold)
        if gate is not None:
            gate.wait(HOLD_SECONDS)
            with self.lock:
                self.held.discard(hold)
        kind = action["kind"]
        if kind == "status":
            return httpx2.Response(action["status"], json={"error": {"message": "scripted"}})
        content = {
            "edit": lambda: json.dumps({"candidate": safe_edit(source)}, ensure_ascii=False),
            "unchanged": lambda: json.dumps({"candidate": source}, ensure_ascii=False),
            "risky": lambda: json.dumps({"candidate": source.strip() + " 4242"}, ensure_ascii=False),
            "invalid": lambda: "not a JSON object",
        }[kind]()
        return httpx2.Response(200, json={
            "choices": [{"index": 0, "message": {"role": "assistant", "content": content}, "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 64, "completion_tokens": 16},
        })


transport = ScriptedTransport()
provider = ChatCompletionsProvider(SETTINGS, transport=transport)


@asynccontextmanager
async def harness_lifespan(application):
    async with lifespan(application):
        application.state.refinements = RefinementStore(application.state.storage, SETTINGS.timeout_seconds)
        application.state.refiner = provider
        application.state.ai_reason = "configured"
        yield
    transport.reset()


app.router.lifespan_context = harness_lifespan


@app.post("/test-harness/ai/script")
async def script(request: Request) -> dict:
    actions = (await request.json())["actions"]
    if not all(isinstance(item, dict) and item.get("kind") in ACTIONS for item in actions):
        raise HTTPException(422, "invalid_script")
    with transport.lock:
        transport.script = deque(actions)
    return {"queued": len(actions)}


@app.post("/test-harness/ai/release")
async def release(request: Request) -> dict:
    name = (await request.json())["name"]
    with transport.lock:
        transport.gates.setdefault(name, threading.Event()).set()
    return {"released": name}


@app.post("/test-harness/ai/enabled")
async def enabled(request: Request) -> dict:
    on = (await request.json())["enabled"] is True
    app.state.refiner = provider if on else None
    app.state.ai_reason = "configured" if on else "not_configured"
    return {"enabled": on}


@app.post("/test-harness/ai/reset")
async def reset() -> dict:
    transport.reset()
    app.state.refiner = provider
    app.state.ai_reason = "configured"
    return {"reset": True}


@app.get("/test-harness/ai/requests")
async def requests() -> dict:
    with transport.lock:
        return {"requests": list(transport.requests), "held": sorted(transport.held), "queued": len(transport.script)}
