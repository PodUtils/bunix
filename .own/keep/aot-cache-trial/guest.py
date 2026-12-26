# SPDX-License-Identifier: 0BSD
"""Test the code cache from a fresh, closed Firefox profile in the same guest."""
from hashlib import file_digest
import json
import os
from pathlib import Path
import pwd
from shutil import copyfile, copystat
import sys

step, arm = sys.argv[1:]
assert arm in ("control", "retain")
home = Path(pwd.getpwnam("user").pw_dir)
profile = home / ".config/mozilla/firefox/bunix.default-esr"
cache = home / ".cache/mozilla/firefox/bunix.default-esr"
prior = lambda p: p.with_name(p.name + ".first")
part = Path("startupCache/startupCache.8.little")
found = [base for base in (profile, cache) if (prior(base) / part).is_file()]
assert len(found) == 1, "Expected one generated ESR startup cache"
base = found[0]
donor, active = prior(base) / part, base / part
assert donor.resolve() == donor and active.resolve() == active
assert (prior(profile) / "places.sqlite").is_file()
compat = profile / "compatibility.ini"
witness = prior(base) / "observed-startup-cache"
if step == "prepare":
    assert not compat.exists() and not active.exists()
    copyfile(prior(profile) / compat.name, compat)
    if arm == "retain":
        active.parent.mkdir(parents=True, exist_ok=True)
        copyfile(donor, active)
        copystat(donor, active)
    os.link(active if arm == "retain" else donor, witness)
if step in ("prepare", "before"):
    assert not (profile / "places.sqlite").exists()
    assert active.exists() == (arm == "retain")
    assert compat.read_bytes() == (prior(profile) / compat.name).read_bytes()
with donor.open("rb") as src:
    expected = file_digest(src, "sha256").hexdigest()
same = False
if active.is_file():
    with active.open("rb") as src:
        same = file_digest(src, "sha256").hexdigest() == expected
if step in ("prepare", "before"):
    assert same == (arm == "retain")
print(json.dumps(dict(step=step, arm=arm, bytes=donor.stat().st_size,
                      kept=active.is_file(), matches=same, digest=expected)))
if step in ("toolbar", "page"):
    # Check live mappings by file identity. A replacement at the same path is distinct.
    with witness.open("rb") as src:
        original = file_digest(src, "sha256").hexdigest() == expected
    st = witness.stat()
    hits = 0
    processes = 0
    for path in Path("/proc").glob("[0-9]*"):
        try:
            if (path / "exe").readlink() != Path("/usr/lib/firefox-esr/firefox-esr"):
                continue
            lines = (path / "maps").read_text().splitlines()
        except (FileNotFoundError, ProcessLookupError):
            continue
        processes += 1
        for line in lines:
            fields = line.split(None, 5)
            if len(fields) != 6:
                continue
            major, minor = [int(v, 16) for v in fields[3].split(":")]
            if (os.makedev(major, minor), int(fields[4])) == (st.st_dev, st.st_ino):
                hits += 1
                break
    assert processes, "Expected a live Firefox process"
    print(json.dumps(dict(step=step, arm=arm, mapped=hits, processes=processes,
                          originalMapped=hits if original else 0)))
