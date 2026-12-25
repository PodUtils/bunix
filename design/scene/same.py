# SPDX-License-Identifier: 0BSD
"""same.py [LOCK]: are the pictures beside setup those of the layers that a user gets?

design/scene/photos/made.json names the image and the layers in the
photographs by their SHA-256 (desktop/feature/look/test/layers.sh writes it).
inputs.lock.json names those of the release. Exit codes: 0 the same, or the
release has no desktop; 1 not the same."""
import json
import sys
from pathlib import Path

here = Path(__file__).parent
lock = json.loads(Path(sys.argv[1] if len(sys.argv) > 1 else here/"../../inputs.lock.json").read_text(encoding="utf-8"))["release"]["files"]
if "debian-desktop.erofs" not in lock:
    print("scene: this release has no desktop")
    sys.exit(0)
made = here/"photos/made.json"
record = json.loads(made.read_text(encoding="utf-8")) if made.exists() else {}
files = {} if record.get("trial") else record.get("files", {})
bad = [name for name in ("web-arm64.kwroot.erofs", "debian-desktop.erofs", "debian-firefox.erofs", "debian-office.erofs", "debian-desktop_firefox_office.select.erofs")
       if files.get(name) != lock.get(name, {}).get("sha256")]
for name in bad:
    print(f"scene: the photographs beside setup were not made from this {name}. Take them from the job photos of features.yml.")
print("scene: the photographs show the layers of this release" if not bad else f"scene: {len(bad)} of 5 are other files")
sys.exit(bool(bad))
