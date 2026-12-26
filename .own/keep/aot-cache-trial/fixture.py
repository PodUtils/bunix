# SPDX-License-Identifier: 0BSD
"""Check both file sets before starting a browser."""
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

source = Path(__file__).with_name("guest.py").read_text()
for arm in ("control", "retain"):
    with TemporaryDirectory(dir=".own/tmp/cache-trial") as tmp:
        root = Path(tmp).resolve()
        program = root / "check.py"
        program.write_text(source.replace('Path(pwd.getpwnam("user").pw_dir)', 'Path(' + repr(str(root)) + ')'))
        p = root / ".config/mozilla/firefox/bunix.default-esr"
        p.mkdir(parents=True)
        old = p.with_name(p.name + ".first")
        old.mkdir()
        (old/"places.sqlite").touch()
        (old/"compatibility.ini").write_text("[Compatibility]\n")
        cache = root / ".cache/mozilla/firefox/bunix.default-esr"
        src = cache.with_name(cache.name + ".first") / "startupCache/startupCache.8.little"
        src.parent.mkdir(parents=True)
        src.write_bytes(b"test cache")
        for step in ("prepare","before"):
            subprocess.run([sys.executable, program, step, arm], check=True, stdout=subprocess.DEVNULL)
        target = cache/"startupCache/startupCache.8.little"
        assert target.exists() == (arm == "retain")
        witness = src.parents[1]/"observed-startup-cache"
        assert witness.samefile(target if target.exists() else src)
        assert not (p/"places.sqlite").exists()
print("Both cold profiles contain matching compatibility data. Only the trial has an active cache.")
