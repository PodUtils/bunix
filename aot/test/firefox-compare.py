#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""Compare Firefox startup choices in alternating pairs on new installations."""

import argparse
from dataclasses import dataclass
import hashlib
import json
import math
import os
from pathlib import Path
import re
from statistics import median
import subprocess


def manifest(site):
    info = json.loads((site / "site.json").read_bytes())
    digest = info["release"]
    if not re.fullmatch(r"[a-f0-9]{64}", digest):
        raise ValueError("invalid release digest")
    raw = (site / "c" / digest / "release.json").read_bytes()
    if hashlib.sha256(raw).hexdigest() != digest:
        raise ValueError("release manifest differs from its digest")
    return json.loads(raw), info["build"]


def check_sites(base, extra):
    old, old_build = manifest(base)
    new, new_build = manifest(extra)
    before = old["systems"][old["system"]]["packs"]
    after = new["systems"][new["system"]]["packs"]
    if not before or len(after) != len(before) + 1 or after[:-1] != before:
        raise ValueError("append one candidate after the base packs")
    digest = after.pop()
    if not re.fullmatch(r"[a-f0-9]{64}", digest) or digest in old["parts"]:
        raise ValueError("candidate already present or has an invalid digest")
    part = new["parts"].pop(digest)
    if part["role"] != "pack" or len(part["files"]) != 1 or not 0 < part["bytes"] <= 40000000:
        raise ValueError("the candidate must be one pack of at most 40 MB")
    name = part["files"][0]
    if not re.fullmatch(r"[a-zA-Z0-9_.-]+\.wasm", name):
        raise ValueError("invalid candidate file name")
    raw = (extra / "c" / digest / name).read_bytes()
    if len(raw) != part["bytes"] or hashlib.sha256(raw).hexdigest() != digest:
        raise ValueError("candidate size or digest differs")
    if old != new or (base / "config.json").read_bytes() != (extra / "config.json").read_bytes():
        raise ValueError("the releases or site settings differ beyond the candidate pack")
    # The page build ID includes the release digest. Compare the served page files.
    def page(site, build):
        if not re.fullmatch(r"[a-f0-9]{12}", build):
            raise ValueError("invalid page build ID")
        root = site / "p" / build
        files = {f.relative_to(root): hashlib.sha256(f.read_bytes()).digest()
                 for f in root.rglob("*") if f.is_file()}
        if Path("app.js") not in files:
            raise ValueError("missing page code")
        files[Path("../index.html")] = (site / "index.html").read_bytes().replace(
            f"p/{build}/".encode(), b"p/BUILD/")
        return files

    if page(base, old_build) != page(extra, new_build):
        raise ValueError("the page files differ")
    return digest


@dataclass
class LaunchSeries:
    identity: tuple
    times: dict
    costs: dict


def positive(row, key, integer=False):
    value = row[key]
    if type(value) not in (int, float) or not math.isfinite(value) or value <= 0:
        raise ValueError(f"invalid {key}")
    if integer and type(value) is not int:
        raise ValueError(f"{key} must be an integer")
    return value


def only(rows, key, value):
    found = [row for row in rows if row.get(key) == value]
    if len(found) != 1:
        raise ValueError(f"expected one row with {key}={value}")
    return found[0]


def measurements(rows, trial, digest=None, selected=False, require_tab_memory=False):
    if any(r.get("trial") != trial or r.get("round", 1) != 1 for r in rows):
        raise ValueError("unexpected trial or round")
    if any("guestCpu" in r for r in rows):
        raise ValueError("use a visit without guest process scans for timed pairs")
    setup = [r for r in rows if "setupMs" in r]
    if len(setup) != 1:
        raise ValueError("expected one setup")
    site = setup[0]
    if not isinstance(site.get("browser"), str) or not site["browser"]:
        raise ValueError("missing host browser version")
    identity = (site["build"], site["release"], site["browser"], positive(site, "guestMiB", True))
    costs = {"Setup (ms)": positive(site, "setupMs", True),
             "Initial desktop open (ms)": positive(site, "initialDesktopMs" if "initialDesktopMs" in site else "desktopMs", True),
             "Renderer before first click (MiB)": positive(site, "rendererMiB")}
    totals = [r for r in rows if "siteBytesAfterReturn" in r]
    if totals or "siteBytesBeforeClick" in site:
        if len(totals) != 1 or "siteBytesBeforeClick" not in site:
            raise ValueError("incomplete site byte counts")
        before = positive(site, "siteBytesBeforeClick", True)
        after = positive(totals[0], "siteBytesAfterReturn", True)
        if after < before:
            raise ValueError("site byte count decreased")
        costs["Site bytes before first click"] = before
        costs["Site bytes through final close"] = after
    if "readyToClickMs" in site:
        costs["Setup start to first click readiness (ms)"] = positive(site, "readyToClickMs", True)
    if trial in ("network-control", "no-network"):
        network = [r for r in rows if "frames" in r]
        if len(network) != 1:
            raise ValueError("expected launch frame counts after the probe")
        response = network[0]
        if positive(response, "restoredAt") < positive(response, "paintAt"):
            raise ValueError("network trial ended before toolbar paint")
        positive(response["probe"], "sent", True)
        for key in ("sent", "received"):
            count = response["frames"][key]
            if type(count) is not int or count < 0:
                raise ValueError("invalid launch frame count")
    cold_profile = trial in ("initialized-profile", "empty-profile-control")
    if cold_profile:
        boot = only(rows, "boot", "booted")
        if boot["initialized"] is not (trial == "initialized-profile"):
            raise ValueError("unexpected profile state after cold boot")
        costs["Cold desktop open (ms)"] = positive(boot, "coldDesktopMs", True)
        costs["Initialize profile and reboot (ms)"] = positive(boot, "profileTrialMs", True)
    if cold_profile or trial == "prepared-profile":
        registrations = [r for r in rows if "profileBytes" in r]
        if len(registrations) != 1:
            raise ValueError("expected one registered profile")
        costs["Register profile (ms)"] = positive(registrations[0], "prepareMs", True)
        costs["Profile registration (bytes)"] = positive(registrations[0], "profileBytes", True)
    if trial in ("saved-window", "saved-desktop"):
        preparation = [r for r in rows if "snapshotBytes" in r]
        if len(preparation) != 1:
            raise ValueError("expected one prepared snapshot")
        saved = preparation[0]
        if bool(saved.get("saved")) != (trial == "saved-window"):
            raise ValueError("unexpected saved Firefox state")
        costs["Initial desktop open (ms)"] = positive(saved, "prepareDesktopMs", True)
        costs["Prepare snapshot (ms)"] = positive(saved, "prepareMs", True)
        costs["Local snapshot (bytes)"] = positive(saved, "snapshotBytes", True)
        costs["Prepared tab to desktop (ms)"] = positive(only(rows, "resume", "prepared"), "tabToDesktopMs", True)

    phases = [r for r in rows if "phase" in r]
    expected = (["prepare"] if trial == "saved-window" or cold_profile else []) + ["first", "second", "return"]
    if [r["phase"] for r in phases] != expected:
        raise ValueError("incomplete or repeated launch")
    times = {}
    for r in phases:
        if r["before"]["diagnostic"] is not None or r["after"]["diagnostic"] is not None:
            raise ValueError("use the ordinary worker or the network control for timed pairs")
        if r["phase"] == "prepare":
            continue
        page = positive(r, "ms", True)
        window = positive(r, "windowMs", True)
        if window > page:
            raise ValueError("Firefox toolbar time exceeds the page time")
        phase = r["phase"]
        times[phase] = {"page": page, "toolbar": window}
        costs[f"Renderer after {phase} paint (MiB)"] = positive(r, "rendererMiB")
    costs["Return tab to desktop (ms)"] = positive(only(rows, "resume", "return"), "tabToDesktopMs", True)
    if require_tab_memory or any("browserMiB" in r or "emptyBrowserMiB" in r for r in rows):
        empty = positive(site, "emptyBrowserMiB")
        for row in [site, *phases, *(r for r in rows if "resume" in r)]:
            if positive(row, "emptyBrowserMiB") != empty:
                raise ValueError("empty browser reference changed during the visit")
            total = positive(row, "browserMiB")
            if total < positive(row, "rendererMiB") or total <= empty:
                raise ValueError("inconsistent browser memory")
            if "resume" in row:
                when = f"after {row['resume']} resume"
            elif "phase" in row:
                when = f"after {row['phase']} paint"
            else:
                when = "before first click"
            costs[f"Tab {when} (MiB above empty)"] = total - empty
    if trial == "click-pack":
        for phase in ("first", "return"):
            sample = only(rows, "clickPackPhase", phase)
            delay = positive(sample, "loadMs")
            if sample["beforeToolbar"] is not True or delay > times[phase]["toolbar"] + 1:
                raise ValueError(f"pack registration missed the {phase} toolbar")
            costs[f"Pack registration on {phase} click (ms)"] = delay
    if digest:
        delivery = only(rows, "pack", digest)
        if delivery["selected"] is not selected:
            raise ValueError("unexpected pack delivery result")
        for key in ("requests", "bytes"):
            value = delivery[key]
            if type(value) is not int or value < 0 or (value > 0) != selected:
                raise ValueError(f"unexpected candidate pack {key}")
            costs[f"Candidate pack {key}"] = value
    return LaunchSeries(identity, times, costs)


def triplet(site, trial, digest, selected, pair):
    print(f"Pair {pair}, {trial} on {site.name}.", flush=True)
    env = dict(os.environ, OUT=str(site), FIREFOX_TAB_MEMORY="1")
    for key in ("COMPARE_PACK", "RENDERER_CPU", "BOX_CPU", "WORKER_SCHED", "WORKER_PROFILE",
                "GUEST_CPU", "SAMPLES", "SAMPLE_UNTIL", "DIAG", "FIRST_ROUND"):
        env.pop("FIREFOX_" + key, None)
    if digest:
        env["FIREFOX_COMPARE_PACK"] = digest
    cmd = ["node", str(Path(__file__).with_name("firefox-start.mjs")), "1", trial]
    records = []
    with subprocess.Popen(cmd, env=env, text=True, stdout=subprocess.PIPE) as run:
        for line in run.stdout:
            print(line, end="", flush=True)
            if line.startswith('{"trial":'):
                records.append(line)
        if run.wait():
            raise ValueError("Firefox launch series failed")
    return measurements([json.loads(line) for line in records], trial, digest, selected, require_tab_memory=True)


def summary(pairs):
    for metric in ("toolbar", "page"):
        print(f"| Firefox {metric} | Pairs | Base median ms | Extra median ms | Paired difference median ms |")
        print("| --- | ---: | ---: | ---: | ---: |")
        for phase in ("first", "second", "return"):
            base = [row[False].times[phase][metric] for row in pairs]
            extra = [row[True].times[phase][metric] for row in pairs]
            print(f"| {phase} | {len(pairs)} | {median(base)} | {median(extra)} | "
                  f"{median(b - a for a, b in zip(base, extra))} |")
    print("| Cost | Control median | Trial median | Median paired change | Maximum paired change |")
    print("| --- | ---: | ---: | ---: | ---: |")
    names = dict.fromkeys(name for pair in pairs for result in pair.values() for name in result.costs)
    for name in names:
        base = [row[False].costs[name] for row in pairs if name in row[False].costs]
        extra = [row[True].costs[name] for row in pairs if name in row[True].costs]
        if len(base) not in (0, len(pairs)) or len(extra) not in (0, len(pairs)):
            raise ValueError(f"missing {name} in part of the series")
        base_value = f"{median(base):.2f}" if base else "n/a"
        extra_value = f"{median(extra):.2f}" if extra else "n/a"
        changes = [100 * (b - a) / a for a, b in zip(base, extra)] if all(base) else []
        change = f"{median(changes):+.2f}% | {max(changes):+.2f}%" if changes else "n/a | n/a"
        print(f"| {name} | {base_value} | {extra_value} | {change} |")


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("base", type=Path)
    p.add_argument("extra", type=Path, nargs="?")
    p.add_argument("--trial", choices=("pack", "click-pack", "prepared-profile", "initialized-profile", "no-network", "saved-window"), default="pack")
    p.add_argument("--click-digest", help="SHA-256 of c/DIGEST/firefox.wasm on the test site")
    p.add_argument("--control", choices=("stock", "saved-desktop"), help="control for the saved-window trial")
    p.add_argument("--pairs", type=int, default=9)
    p.add_argument("--first-pair", type=int, default=1,
                   help="number of the first pair when splitting a measurement across orders")
    args = p.parse_args()
    if args.first_pair < 1:
        p.error("give a positive starting pair number")
    if args.pairs < 1:
        p.error("give a positive pair count")
    if (args.trial == "pack") != (args.extra is not None):
        p.error("supply two sites for a pack comparison and one site for other trials")
    if os.environ.get("FIREFOX_SAMPLES") or os.environ.get("FIREFOX_DIAG") == "1":
        p.error("turn off sampling and window inspection during paired timing")
    if args.control and args.trial != "saved-window":
        p.error("--control applies only to the saved-window trial")
    digest = check_sites(args.base, args.extra) if args.extra else None
    if (args.trial == "click-pack") != (args.click_digest is not None):
        p.error("give --click-digest only with --trial click-pack")
    if args.click_digest:
        digest = args.click_digest
        if not re.fullmatch(r"[a-f0-9]{64}", digest):
            p.error("invalid click pack digest")
        release, _ = manifest(args.base)
        path = args.base / "c" / digest / "firefox.wasm"
        if digest in release["parts"] or not 0 < path.stat().st_size <= 40000000:
            p.error("the click trial needs one extra pack of at most 40 MB outside the stock release")
        if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
            p.error("click pack file differs from the expected digest")
    controls = {"saved-window": "saved-desktop", "no-network": "network-control",
                "initialized-profile": "empty-profile-control"}
    control = args.control or controls.get(args.trial, "stock")
    candidate = "stock" if args.extra else args.trial
    rows = []
    identities = {}
    for pair in range(args.first_pair, args.first_pair + args.pairs):
        results = {}
        for on in ([False, True] if pair % 2 else [True, False]):
            trial = candidate if on else control
            site = args.extra if on and args.extra else args.base
            result = triplet(site, trial, digest, on, pair)
            identity = result.identity
            if identities.setdefault(on, identity) != identity:
                raise ValueError("site, browser or guest RAM changed between pairs")
            results[on] = result
        a, b = results[False].identity, results[True].identity
        if a[2:] != b[2:] or (not args.extra and a != b):
            raise ValueError("mismatched site, browser or guest RAM in pair")
        rows.append(results)
    for setting in (False, True):
        build, release, browser, guest_mib = identities[setting]
        print("Pair identity " + json.dumps({"setting": "trial" if setting else "control",
              "build": build, "release": release, "browser": browser, "guestMiB": guest_mib,
              "candidate": digest}))
    summary(rows)
    # The main runner retains the final tables after it removes the detailed browser log.
    print("| Pair | First setting | Launch | Control toolbar ms | Trial toolbar ms |")
    print("| ---: | --- | --- | ---: | ---: |")
    for number, pair in enumerate(rows, start=args.first_pair):
        first = "trial" if next(iter(pair)) else "control"
        for phase in ("first", "second", "return"):
            control = pair[False].times[phase]["toolbar"]
            trial_ms = pair[True].times[phase]["toolbar"]
            print(f"| {number} | {first} | {phase} | {control} | {trial_ms} |")


if __name__ == "__main__":
    main()
