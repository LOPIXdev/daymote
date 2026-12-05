"""Check merged Android manifests: release builds deny cleartext, debugging and backup; debug builds stay debuggable.

Run after `:mobile:processReleaseMainManifest :wear:processReleaseMainManifest` (and the Debug equivalents).
This reads Gradle intermediates only. It does not build, sign or install anything.
"""

import sys
import xml.etree.ElementTree as ElementTree
from pathlib import Path

ANDROID = "{http://schemas.android.com/apk/res/android}"
ROOT = Path(__file__).resolve().parents[1] / "android"
RELEASE = {"usesCleartextTraffic": "false", "allowBackup": "false"}


def application(module: str, variant: str) -> dict[str, str]:
    path = (ROOT / module / "build/intermediates/merged_manifest" / variant
            / f"process{variant.capitalize()}MainManifest/AndroidManifest.xml")
    if not path.is_file():
        raise SystemExit(f"Missing merged {variant} manifest for {module}. Run the Gradle manifest tasks first.")
    node = ElementTree.parse(path).getroot().find("application")
    return {key.removeprefix(ANDROID): value for key, value in node.attrib.items() if key.startswith(ANDROID)}


def main() -> int:
    failures = []
    for module in ("mobile", "wear"):
        release = application(module, "release")
        for name, expected in RELEASE.items():
            if release.get(name) != expected:
                failures.append(f"{module} release android:{name} is {release.get(name)!r}, expected {expected!r}")
        if release.get("debuggable", "false") != "false" or "networkSecurityConfig" in release:
            failures.append(f"{module} release must not be debuggable or carry a network security override")
        debug = application(module, "debug")
        if debug.get("debuggable") != "true":
            failures.append(f"{module} debug manifest is not marked debuggable")
        print(f"{module}: release cleartext={release.get('usesCleartextTraffic')} backup={release.get('allowBackup')} "
              f"debuggable={release.get('debuggable', 'false')}; debug cleartext={debug.get('usesCleartextTraffic')}")
    for failure in failures:
        print("FAIL " + failure, file=sys.stderr)
    if not failures:
        print("PASS merged release manifests deny cleartext, debugging and backup.")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
