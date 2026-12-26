#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""Count Firefox instruction samples at source words in a selected pack."""

import argparse
from collections import Counter
from contextlib import nullcontext
import hashlib
import json
from pathlib import Path
from shutil import copyfileobj
from tempfile import TemporaryFile

from firefox_pack import choose, executable_pc, functions, match_first, pack_functions, training_weights, weight
from a64aot.module import Module, Options


def selected_words(image, rows):
    funcs = pack_functions(image, rows)
    unit = Module([(image, funcs)], Options()).units[0]
    unit.prepare()
    # Inner loop regions can repeat words from the main region.
    return {i.pc: i.op for region in unit.regions for block in region.order for i in block.ins}


def classify(image, selected, trained, words, off):
    pc = executable_pc(image.elf, off)
    if pc is None:
        return "outside executable segments"
    fn = image.owner(pc)
    if not fn or not image.elf.is_exec(pc):
        return "no function"
    if fn.start not in selected:
        return "outside budget" if fn.start in trained else "unsampled in training"
    if image.hot is not None and pc not in image.hot:
        return "outside selected ranges"
    op = words.get(pc)
    if op is None:
        return "outside blocks"
    if op == "bad":
        return "interpreter exit"
    if op in ("gen", "genv"):
        return "general helper"
    return "other pack word"


def analyze(root, selection, profiles, omissions=None, independent=None, extra=None):
    first, _, _ = profiles
    if any(report["phase"] != phase or report["trial"] != "stock" or report["endpoint"] != "toolbar"
           for report, phase in zip(profiles, ("first", "second", "return"))):
        raise ValueError("expected first, second and return stock toolbar profiles in order")
    for key in ("release", "build", "round", "period"):
        if any(report[key] != first[key] for report in profiles):
            raise ValueError(f"profile {key} changed")
    if selection["release"] != first["release"] or selection["endpoint"] != first["endpoint"]:
        raise ValueError("selection differs from the training profile")
    if independent is not None:
        match_first(first, independent)
        if extra is not None:
            match_first(extra, independent)
        profiles = [*profiles, independent]
    weights = [weight(report) for report in profiles]
    if (extra is not None) != ("additionalSampleSha256" in selection):
        raise ValueError("supply the same training profiles as the selection")
    counts = weights[0] if extra is None else training_weights(first, extra)
    images, hashes, ranked = functions(root.resolve(), selection["elfs"], counts)
    if hashes != selection["elfs"]:
        raise ValueError("an ELF differs from the selected input")
    training = {(name, pc): count for name, pc, _, count in ranked}
    chosen = selection["functions"]
    if choose(images, ranked, selection["sourceWords"], selection.get("radius")) != chosen:
        raise ValueError("selected functions differ from training")
    total = first["samples"] + (extra["samples"] if extra is not None else 0)
    if (sum(r["samples"] for r in chosen) != selection["selectedSamples"]
            or total != selection["totalSamples"]
            or sum(r["words"] for r in chosen) != selection["sourceWords"]):
        raise ValueError("selected totals differ from training")

    totals = [Counter() for _ in profiles]
    for name, image in images.items():
        rows = [r for r in chosen if r["file"] == name]
        selected = {r["pc"] for r in rows}
        trained = {pc for file, pc in training if file == name}
        words = selected_words(image, rows) if rows else {}
        if omissions is not None:
            for pc in image.keys:
                if pc not in selected:
                    reason = "outside budget" if pc in trained else "unsampled in training"
                    row = dict(file=name, pc=hex(pc), function=image.funcs[pc].name,
                               samples=training.get((name, pc), 0), reason=reason)
                    print(json.dumps(row), file=omissions)
        for counts, sample in zip(totals, weights):
            for offset, n in sample.get(name, {}).items():
                counts[classify(image, selected, trained, words, offset)] += n
    for counts, sample in zip(totals, profiles):
        counts["other files or anonymous"] = sample["samples"] - counts.total()
    return totals


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path, help="root with the original guest ELF files")
    parser.add_argument("selection", type=Path)
    parser.add_argument("profiles", type=Path, nargs=3, metavar="PROFILE")
    parser.add_argument("--train-with", type=Path, help="the additional first launch used by the builder")
    parser.add_argument("--omissions", type=Path, help="new JSON lines file for omitted functions")
    parser.add_argument("--independent-first", type=Path,
                        help="also score a first-toolbar profile from a separate fresh installation")
    args = parser.parse_args()
    selection = json.loads(args.selection.read_bytes())
    raw = [path.read_bytes() for path in args.profiles]
    if hashlib.sha256(raw[0]).hexdigest() != selection["sampleSha256"]:
        parser.error("the first profile differs from the selection")
    extra_raw = args.train_with.read_bytes() if args.train_with else None
    digest = hashlib.sha256(extra_raw).hexdigest() if extra_raw is not None else None
    if digest != selection.get("additionalSampleSha256"):
        parser.error("the additional training input differs from the selection")
    extra = json.loads(extra_raw) if extra_raw is not None else None
    profiles = [json.loads(data) for data in raw]
    output = TemporaryFile(mode="w+", encoding="utf-8", dir=args.omissions.parent) if args.omissions else nullcontext()
    with output as tmp:
        independent = json.loads(args.independent_first.read_bytes()) if args.independent_first else None
        totals = analyze(args.root, selection, profiles, tmp, independent, extra)
        if args.omissions:
            tmp.seek(0)
            with args.omissions.open("x", encoding="utf-8") as out:
                copyfileobj(tmp, out)
    labels = ["First", "Second", "Return"]
    if args.independent_first:
        labels.append("Independent first")
    print("| Sample at source word | " + " | ".join(labels) + " |")
    print("| --- |" + " ---: |" * len(labels))
    for key in sorted(set().union(*totals)):
        print(f"| {key} | " + " | ".join(str(counts[key]) for counts in totals) + " |")
    print("| Total | " + " | ".join(str(counts.total()) for counts in totals) + " |")


if __name__ == "__main__":
    main()
