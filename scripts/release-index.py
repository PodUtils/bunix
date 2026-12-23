#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""Write and check `release-index.json`, the release index of bunix, in
the form of `pod_release::index::Index` v1 (`PodUtils/podcrates` at
v0.95.0: `crates/pod-release/src/index.rs`,
`schemas/release-index.v1.schema.json`). The form of the output follows
`scripts/release-index.py` of podcrates at that tag. bunix signs on a
branch, so the identity is release.yml at `refs/heads/main`, and the
index names the full commit of the tag (`Index::of_commit`).

    python3 -I scripts/release-index.py DIR TAG --commit SHA [--date EPOCH]
    python3 -I scripts/release-index.py --verify DIR [--commit SHA]

The write form indexes each file of DIR but SHA256SUMS, its bundle, the
index and RELEASE-NOTES.md (the notes are not in SHA256SUMS), and writes
DIR/release-index.json. Write the index before SHA256SUMS and put its line
in SHA256SUMS: the signature of SHA256SUMS then signs the index too.

--verify reads DIR/release-index.json and DIR/SHA256SUMS and applies the
rules of pod-release: the fields (no unknown field), the forms, the line
of the index in SHA256SUMS, the same SHA-256 for each file, each name of
SHA256SUMS in the index, the signer, and the commit of the tag. --commit
is the start of the commit of the tag (7 to 40 hex digits); with no
--commit the check takes the SHORT of the version.

Exit codes: 0 written or the index holds, 1 the index does not hold,
2 usage or a file that cannot be read.
"""

import datetime
import hashlib
import json
import os
import re
import sys

FILE = "release-index.json"
SUMS = "SHA256SUMS"
BUNDLE = "SHA256SUMS.sigstore.json"
OWN = (SUMS, BUNDLE, FILE)
SKIP = OWN + ("RELEASE-NOTES.md",)
PROJECT = "PodUtils/bunix"
ISSUER = "https://token.actions.githubusercontent.com"
IDENTITY = f"https://github.com/{PROJECT}/.github/workflows/release.yml@refs/heads/main"
VERSION = re.compile(r"bunix-[0-9]{8}-([0-9a-f]{7,40})")
# The target triple at the end of a file name (podcrates release-index.py).
TARGET = re.compile(r"-([a-z0-9_]+-(?:unknown|apple|pc)-[a-z0-9_]+(?:-[a-z0-9_]+)?)(?:\.exe)?$")
HEX64 = re.compile(r"[0-9a-f]{64}")
HEX40 = re.compile(r"[0-9a-f]{40}")
TOP = {"schema", "project", "version", "date", "commit", "signature", "files", "sbom", "acceptance"}
TOP_NEED = {"schema", "project", "version", "date", "signature", "files"}
SIG = {"sums", "bundle", "identity", "issuer"}
ENTRY = {"name", "sha256", "size", "target"}


class Fault(Exception):
    pass


def plain(name):
    return (isinstance(name, str) and name not in ("", ".", "..") and "/" not in name and "\\" not in name
            and not any(ord(c) < 32 or ord(c) == 127 for c in name))


def valid_tag(tag):
    """`valid_tag` of pod_release::version: vVERSION, VERSION or NAME-VERSION."""
    if not (1 <= len(tag) <= 64) or ".." in tag or not re.fullmatch(r"[0-9A-Za-z.+-]+", tag):
        return False
    if tag[0] == "v" or tag[0].isdigit():
        return True
    m = re.search(r"-[0-9]", tag)
    return bool(m) and re.fullmatch(r"[a-z][a-z0-9-]*", tag[:m.start()]) is not None


def utc_date(text):
    try:
        return datetime.datetime.strptime(text, "%Y-%m-%dT%H:%M:%SZ").strftime("%Y-%m-%dT%H:%M:%SZ") == text
    except ValueError:
        return False


def entry(name, sha256, size):
    out = {"name": name, "sha256": sha256, "size": size}
    m = TARGET.search(name)
    if m:
        out["target"] = m.group(1)
    return out


def build(entries, tag, commit, epoch):
    """The index of `entries` ((name, sha256, size)) of the release `tag`."""
    m = VERSION.fullmatch(tag)
    if not m:
        raise Fault(f"the tag {tag!r} is not bunix-YYYYMMDD-SHORT")
    if not HEX40.fullmatch(commit or ""):
        raise Fault(f"--commit {commit!r}: give the 40 lowercase hex digits of the commit of the tag")
    if not commit.startswith(m.group(1)):
        raise Fault(f"the commit {commit} does not start with {m.group(1)} of the tag")
    files = []
    for name, sha, size in sorted(entries):
        if not plain(name) or name in OWN:
            raise Fault(f"{name!r} is not a plain file name of the release")
        files.append(entry(name, sha, size))
    if not files:
        raise Fault("the release has no file")
    date = datetime.datetime.fromtimestamp(int(epoch), datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    return {
        "schema": 1,
        "project": PROJECT,
        "version": tag,
        "date": date,
        "commit": commit,
        "signature": {"sums": SUMS, "bundle": BUNDLE, "identity": IDENTITY, "issuer": ISSUER},
        "files": files,
    }


def text(doc):
    return json.dumps(doc, indent=2, ensure_ascii=False) + "\n"


def files_of(d):
    out = []
    for name in sorted(os.listdir(d)):
        path = os.path.join(d, name)
        if name in SKIP or not os.path.isfile(path):
            continue
        h = hashlib.sha256()
        with open(path, "rb") as f:
            for block in iter(lambda: f.read(1 << 20), b""):
                h.update(block)
        out.append((name, h.hexdigest(), os.path.getsize(path)))
    return out


def parse_sums(body):
    """Each (name, sha256) line of SHA256SUMS, as pod_release::Sums reads it."""
    lines = []
    for line in body.decode("utf-8").splitlines():
        line = line.removesuffix("\r")
        for sep in ("  ", " *"):
            if sep in line:
                sha, name = line.split(sep, 1)
                lines.append((name, sha.lower() if HEX64.fullmatch(sha.lower()) else None))
                break
    return lines


def check(doc):
    """The rules of Index::check and of the types (deny_unknown_fields)."""
    if not isinstance(doc, dict) or set(doc) - TOP or TOP_NEED - set(doc):
        raise Fault(f"the fields of the index are not those of schema 1: {sorted(doc) if isinstance(doc, dict) else doc}")
    if doc["schema"] != 1 or isinstance(doc["schema"], bool):
        raise Fault(f"the index has the schema {doc['schema']!r}, not 1")
    if not isinstance(doc["project"], str) or not re.fullmatch(r"[A-Za-z0-9._-]+/[A-Za-z0-9._-]+", doc["project"]):
        raise Fault(f"the project {doc['project']!r} is not OWNER/REPO")
    if not isinstance(doc["version"], str) or not valid_tag(doc["version"]):
        raise Fault(f"the version {doc['version']!r} is not a tag")
    if not isinstance(doc["date"], str) or not utc_date(doc["date"]):
        raise Fault(f"the date {doc['date']!r} is not YYYY-MM-DDTHH:MM:SSZ")
    commit = doc.get("commit")
    if commit is not None and not (isinstance(commit, str) and HEX40.fullmatch(commit)):
        raise Fault(f"the commit {commit!r} is not 40 lowercase hex digits")
    sig = doc["signature"]
    if not isinstance(sig, dict) or set(sig) != SIG or not all(isinstance(v, str) for v in sig.values()):
        raise Fault("the signature does not have exactly sums, bundle, identity and issuer")
    if not isinstance(doc["files"], list):
        raise Fault("files is not a list")
    seen = []
    for f in doc["files"]:
        if not isinstance(f, dict) or set(f) - ENTRY or {"name", "sha256", "size"} - set(f):
            raise Fault(f"a file entry has the fields {sorted(f) if isinstance(f, dict) else f}")
        name = f["name"]
        if not plain(name) or name in OWN or name in seen:
            raise Fault(f"the file name {name!r} is not a plain name, or comes twice")
        if not isinstance(f["sha256"], str) or not HEX64.fullmatch(f["sha256"]):
            raise Fault(f"the SHA-256 of {name} is not 64 lowercase hex digits")
        if not isinstance(f["size"], int) or isinstance(f["size"], bool) or not 0 <= f["size"] < 1 << 64:
            raise Fault(f"the size of {name} is not an unsigned integer")
        if f.get("target") is not None and not isinstance(f["target"], str):
            raise Fault(f"the target of {name} is not text")
        seen.append(name)
    if seen != sorted(seen):
        raise Fault("the files are not sorted by name")
    for what in ("sbom", "acceptance"):
        v = doc.get(what)
        if v is not None and (not isinstance(v, str) or (v not in seen and not v.startswith("https://"))):
            raise Fault(f"the {what} {v!r} is no file of the release and no https:// URL")


def agrees(doc, body, sums):
    """Index::agrees, and the line of the index in SHA256SUMS."""
    named = {}
    for name, sha in sums:
        if name in named:
            raise Fault(f"SHA256SUMS names {name} more than once")
        named[name] = sha
    if named.get(FILE) != hashlib.sha256(body).hexdigest():
        raise Fault(f"SHA256SUMS has no line of {FILE}, or another SHA-256")
    files = {f["name"]: f["sha256"] for f in doc["files"]}
    for name, sha in files.items():
        if named.get(name) != sha:
            raise Fault(f"the index and SHA256SUMS give {name} two SHA-256 sums")
    for name in named:
        if name != FILE and name not in files:
            raise Fault(f"SHA256SUMS names {name!r}, which the index does not")


def signed_as(doc, prefix, tag=None):
    """Index::signed_as for release.yml of bunix at refs/heads/main."""
    s = doc["signature"]
    if (s["sums"], s["bundle"]) != (SUMS, BUNDLE):
        raise Fault(f"the index names the signature {s['sums']!r} and {s['bundle']!r}")
    if (s["identity"], s["issuer"]) != (IDENTITY, ISSUER):
        raise Fault(f"the index names the signer {s['identity']!r} of {s['issuer']!r}, not {IDENTITY}")
    if tag and doc["version"] != tag:
        raise Fault(f"the index is of {doc['version']}, not {tag}")
    if doc["project"] != PROJECT:
        raise Fault(f"the index is of {doc['project']}, not {PROJECT}")
    short = doc["version"].rsplit("-", 1)[-1]
    prefix = prefix or short
    commit = doc.get("commit")
    if commit is None:
        raise Fault(f"the index of {doc['version']} names no commit")
    if not commit.startswith(prefix):
        raise Fault(f"the index names the commit {commit}, not one that starts with {prefix}")
    if not re.fullmatch(r"[0-9a-f]{7,40}", short) or not prefix.startswith(short):
        raise Fault(f"the version {doc['version']} does not end with the start of the commit {prefix}")


def verify(d, prefix, tag=None):
    try:
        with open(os.path.join(d, FILE), "rb") as f:
            body = f.read()
        with open(os.path.join(d, SUMS), "rb") as f:
            sums = parse_sums(f.read())
    except OSError as e:
        raise OSError(f"{e.filename}: {e.strerror}") from None
    try:
        doc = json.loads(body)
    except (ValueError, UnicodeDecodeError) as e:
        raise Fault(f"{FILE} is not JSON: {e}") from None
    check(doc)
    agrees(doc, body, sums)
    signed_as(doc, prefix, tag)
    return doc


def main(argv):
    usage = "usage: release-index.py DIR TAG --commit SHA [--date EPOCH] | --verify DIR [--commit SHA]"
    opts = {"--commit": None, "--date": None, "--tag": None}
    pos, mode = [], "write"
    it = iter(argv)
    for a in it:
        if a == "--verify":
            mode = "verify"
        elif a in opts:
            opts[a] = next(it, None)
        elif a.startswith("-"):
            print(usage, file=sys.stderr)
            return 2
        else:
            pos.append(a)
    try:
        if mode == "verify":
            if len(pos) != 1 or (opts["--commit"] and not re.fullmatch(r"[0-9a-f]{7,40}", opts["--commit"])):
                print(usage, file=sys.stderr)
                return 2
            doc = verify(pos[0], opts["--commit"], opts["--tag"])
            print(f"release-index: {doc['version']} commit {doc['commit']}: {len(doc['files'])} files agree with SHA256SUMS")
            return 0
        if len(pos) != 2:
            print(usage, file=sys.stderr)
            return 2
        epoch = opts["--date"] or os.environ.get("SOURCE_DATE_EPOCH", "0")
        if not epoch.isdigit():
            raise Fault(f"--date {epoch!r}: give seconds since the epoch")
        doc = build(files_of(pos[0]), pos[1], opts["--commit"], epoch)
        with open(os.path.join(pos[0], FILE), "w", encoding="utf-8") as f:
            f.write(text(doc))
        print(f"release-index: {pos[1]}: {len(doc['files'])} files")
        return 0
    except Fault as e:
        print(f"release-index: {e}", file=sys.stderr)
        return 1 if mode == "verify" else 2
    except OSError as e:
        print(f"release-index: {e}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
