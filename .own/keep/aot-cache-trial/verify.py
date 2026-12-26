# SPDX-License-Identifier: 0BSD
"""Check cold boots and compare byte counters on two disposable installations."""
import json
from pathlib import Path
import sys

def single(rows):
    row, = rows
    return row

def check(path, arm):
    text = path.read_text()
    assert text.count("Cold Firefox visit completed.") == 1
    rows = [json.loads(line) for line in text.splitlines() if line.startswith("{")]
    host = single(r for r in rows if "host" in r)
    setup = single(r for r in rows if "setupMs" in r)
    assert host["build"] == setup["build"] and host["release"] == setup["release"]
    assert setup["guestMiB"] == 1024
    assert single(r for r in rows if "boot" in r)["boot"] == "booted"
    assert single(r for r in rows if "profileBytes" in r)["profileBytes"] == 234
    assert [r["phase"] for r in rows if "phase" in r] == ["prepare", "first"]
    diag = [r for r in rows if "arm" in r]
    assert all(r["arm"] == arm for r in diag)
    assert [r["step"] for r in diag] == ["prepare", "before", "toolbar", "toolbar", "page", "page"]
    prep, before, toolbar, tmaps, page, pmaps = diag
    assert before["bytes"] == prep["bytes"] > 0
    assert all(r["digest"] == prep["digest"] for r in (before, toolbar, page))
    assert all(r["kept"] == r["matches"] == (arm == "retain") for r in (prep, before))
    for record in (tmaps, pmaps):
        assert 0 <= record["originalMapped"] <= record["mapped"] <= record["processes"]
        if arm == "control": assert record["mapped"] == 0
    launch = single(r for r in rows if r.get("phase") == "first")
    assert 0 < launch["windowMs"] <= launch["ms"]
    def delta(key):
        return launch["after"][key] - launch["before"][key]
    print(arm, before["bytes"], before["kept"], tmaps["originalMapped"], pmaps["originalMapped"],
          delta("imageDiskBytes"), delta("imageNetBytes"), delta("jitBytes"))
    return (host["build"], host["release"], host["packs"], setup["browser"], setup["guestMiB"]), prep["digest"]

print("arm donor-bytes cache-before-launch original-maps-toolbar original-maps-page disk-image-bytes fetched-image-bytes jit-byte-change")
control, retained = [check(Path(p), a) for p,a in zip(sys.argv[1:], ("control","retain"), strict=True)]
assert control[0] == retained[0]
print("Matched build, release, base pack, browser and guest memory.")
print("Same donor SHA-256 across independent registrations:", control[1] == retained[1])
