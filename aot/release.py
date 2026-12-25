#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""Record or repeat the release pack with verified inputs."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parent.parent
RECORDINGS = ("boot.json", "jobs.json")
TOOLS = ("clang", "llvm-link", "opt", "llc", "wasm-ld")
TABLES = ("packs.json", "abi.txt", "SOURCES.tsv", "files.txt", "omitted.jsonl", "covered.txt")


def digest(path):
    with path.open("rb") as stream:
        h = hashlib.sha256()
        for chunk in iter(lambda: stream.read(1 << 20), b""):
            h.update(chunk)
        return h.hexdigest()


def check(name, got, expected):
    if got != expected:
        raise ValueError(f"{name}: expected {expected}, got {got}")


def tool_files():
    llvm = Path(os.environ["LLVM"]).resolve()
    fsck = shutil.which(os.environ.get("FSCK", "fsck.erofs"))
    if not fsck:
        raise ValueError("missing fsck.erofs")
    return {**{name: llvm / name for name in TOOLS}, "fsck.erofs": Path(fsck).absolute()}


def tool_id(tools):
    # Canonical names keep install paths out of the digest.
    rows = "".join(f"{tools[name]}  {name}\n" for name in sorted(tools))
    return hashlib.sha256(rows.encode()).hexdigest()


def read_origin(directory, pin):
    path = directory / "origin.json"
    data = path.read_bytes()
    check("origin.json", hashlib.sha256(data).hexdigest(), pin)
    origin = json.loads(data)
    check("origin format", origin.get("format"), 1)
    check("recording names", sorted(origin["recordings"]), sorted(RECORDINGS))
    check("pack name", origin["file"], f"web-arm64-base-{origin['sha256'][:12]}.wasm")
    if not re.fullmatch("[0-9a-f]{64}", origin["sha256"]):
        raise ValueError("invalid pack digest")
    check(origin["file"], digest(directory / origin["file"]), origin["sha256"])
    check("table names", sorted(origin["tables"]), sorted(TABLES))
    for name in TABLES:
        check(name, digest(directory / name), origin["tables"][name])
    return origin


def release(args, paths, tools):
    check("tool set", tool_id(tools), args.tools_sha256)
    lock = json.loads((ROOT / "inputs.lock.json").read_text())["release"]
    image, kernel = (args.inputs / lock["site"][key] for key in ("image", "kernel"))
    cmdline = image.with_suffix(".json")
    commit = subprocess.check_output(["git", "-C", ROOT, "rev-parse", "HEAD"], text=True).strip()
    subprocess.run(["git", "-C", ROOT, "diff", "--quiet", "HEAD", "--",
                    "aot", "sdk/patches", "inputs.lock.json"], check=True)
    facts = dict(format=1, commit=commit, image=lock["files"][image.name]["sha256"],
                 kernel=lock["files"][kernel.name]["sha256"], cmdline=lock["files"][cmdline.name]["sha256"],
                 tools=tools)
    out = args.output.resolve()
    previous = None
    records = {}
    if args.replay:
        previous = read_origin(args.replay, args.origin_sha256)
        for name, value in facts.items():
            check(name, value, previous[name])
        records = {name: (args.replay / name, previous["recordings"][name]) for name in RECORDINGS}
    elif args.published:
        pack, = lock["site"]["packs"]
        for name in RECORDINGS:
            asset = Path(pack).with_suffix("." + name).name
            records[name] = (args.published / asset, lock["files"][asset]["sha256"])

    env = dict(os.environ, LLVM=str(paths["clang"].parent), FSCK=str(paths["fsck.erofs"]),
               BOOT="10", LC_ALL="C")
    env.pop("SYSTEM", None)
    # The build consumes the checked copies. Keep these same bytes with its output.
    with tempfile.TemporaryDirectory() as temp:
        inputs = Path(temp)
        # make.sh resolves the image link before it reads the adjacent command line.
        for source in (image, kernel, cmdline):
            copy = inputs / source.name
            shutil.copyfile(source, copy)
            check(source.name, digest(copy), lock["files"][source.name]["sha256"])
        options = ["--name", "web-arm64-base", "--workload", "boot,shell,python",
                   "--kernel", inputs / kernel.name, "--image", inputs / image.name]
        for name, (src, expected) in records.items():
            copy = Path(temp) / name
            shutil.copyfile(src, copy)
            check(name, digest(copy), expected)
            options.extend(["--profile", str(copy) + (":10" if name == "boot.json" else "")])
        subprocess.run(["bash", ROOT / "aot/make.sh", *options, out], env=env, check=True)
        for name in records:
            shutil.copyfile(Path(temp) / name, out / name)
    shutil.rmtree(out / "root")
    pack, = out.glob("web-arm64-base-*.wasm")
    checksum = digest(pack)
    check("pack name", pack.name, f"web-arm64-base-{checksum[:12]}.wasm")
    facts.update(file=pack.name, sha256=checksum, madeBy="aot/release.py",
                 recordings={name: digest(out / name) for name in RECORDINGS},
                 tables={name: digest(out / name) for name in TABLES})
    if previous:
        for name in ("file", "sha256", "recordings", "tables"):
            check(name, facts[name], previous[name])
        # Read the artifact that the workflow will publish again after translation.
        read_origin(args.replay, args.origin_sha256)
        for name in RECORDINGS:
            check(name, digest(args.replay / name), previous["recordings"][name])
    facts.update(llvm=subprocess.check_output([paths["clang"], "--version"], text=True).splitlines()[0],
                 run=os.environ.get("GITHUB_RUN_ID"), machine=os.environ.get("ImageOS", sys.platform),
                 date=datetime.now(timezone.utc).isoformat())
    origin = out / "origin.json"
    origin.write_text(json.dumps(facts, sort_keys=True, indent=2) + "\n")
    print(f"{digest(origin)}  origin.json")
    print(f"{checksum}  {pack.name}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    subs = parser.add_subparsers(dest="command", required=True)
    subs.add_parser("tool-id", help="identify a freshly provisioned tool set")
    build = subs.add_parser("build")
    build.add_argument("inputs", type=Path)
    build.add_argument("output", type=Path)
    build.add_argument("--tools-sha256", required=True)
    mode = build.add_mutually_exclusive_group()
    mode.add_argument("--published", type=Path, help="use the recordings in inputs.lock.json")
    mode.add_argument("--replay", type=Path, help="use the first build's recordings")
    build.add_argument("--origin-sha256", help="digest from the first job")
    args = parser.parse_args()
    if args.command == "build" and bool(args.replay) != bool(args.origin_sha256):
        parser.error("--replay and --origin-sha256 must be supplied together")
    paths = tool_files()
    tools = {name: digest(path) for name, path in paths.items()}
    if args.command == "tool-id":
        print(tool_id(tools))
    else:
        release(args, paths, tools)


if __name__ == "__main__":
    try:
        main()
    except (OSError, KeyError, ValueError, TypeError) as error:
        sys.exit(f"release: {error}")
    except subprocess.CalledProcessError as error:
        sys.exit(error.returncode or 1)
