# SPDX-License-Identifier: 0BSD
"""Check one traced stock visit against an untraced visit of the same release."""
import json
from pathlib import Path
import sys

def read(path):
    return [json.loads(line) for line in Path(path).read_text().splitlines() if line.startswith('{"trial":')]

def only(rows):
    value, = rows
    return value

def identity(rows):
    assert all(r["trial"] == "stock" and r.get("round", 1) == 1 for r in rows)
    host = only(r for r in rows if "host" in r)
    setup = only(r for r in rows if "setupMs" in r)
    assert (setup["build"], setup["release"]) == (host["build"], host["release"])
    assert [r["phase"] for r in rows if "phase" in r] == ["first", "second", "return"]
    assert only(r["resume"] for r in rows if "resume" in r) == "return"
    assert rows[-1]["siteBytesAfterReturn"] >= setup["siteBytesBeforeClick"] > 0
    return host["host"], host["build"], host["release"], host["packs"], setup["guestMiB"], setup["browser"]

on, off = (read(p) for p in sys.argv[1:])
assert identity(on) == identity(off)
assert not any("guestCpu" in r or "focusedPid" in r for r in off)
print("phase point live-tasks parent-ticks lead-ticks waited-child-ticks live-ticks new-preallocated-names")
for launch in (r for r in on if "phase" in r):
    phase = launch["phase"]
    scans = [r for r in on if r.get("guestCpu") == phase]
    points = [r["point"] for r in scans]
    assert points == ["before", *(["probe"] * (len(scans)-3)), "toolbar", "page"]
    assert all(a["to"] <= b["from"] for a,b in zip(scans,scans[1:]))
    assert all(s["from"] <= s["to"] for s in scans)
    assert scans[0]["to"] <= launch["clickAt"]
    key = lambda task: (task["pid"], task["start"])
    times = lambda task: task["user"] + task["system"]
    baseline = {key(t): times(t) for t in scans[0]["tasks"]}
    main = launch["focusedPid"]
    assert main not in [k[0] for k in baseline]
    start = None
    for scan in scans[-2:]:
        point = scan["point"]
        paint = launch["clickAt"] + launch["windowMs" if point == "toolbar" else "ms"]
        assert scan["from"] >= paint - 0.501
        tasks = scan["tasks"]
        assert len(tasks) == len({key(t) for t in tasks})
        parent = only(t for t in tasks if t["pid"] == main)
        assert parent["name"] == "firefox-esr" and start in (None, parent["start"])
        start = parent["start"]
        lead = parent["leadUser"] + parent["leadSystem"]
        assert lead <= times(parent) + 1
        increments = [times(t)-baseline.get(key(t),0) for t in tasks]
        assert min(increments) >= 0
        spare = sum(t["name"].lower().startswith("prealloc") for t in tasks if key(t) not in baseline)
        print(phase,point,len(tasks),times(parent),lead,parent["waitedUser"]+parent["waitedSystem"],sum(increments),spare)
    print("preallocated names in all pre-toolbar scans:",sum(
        t["name"].lower().startswith("prealloc") for s in scans[1:-2] for t in s["tasks"]))
print("Matched stock build, release, packs, browser and guest memory. Off visit has no process samples.")
