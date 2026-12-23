#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""Find private names before they are public: addresses of private networks,
home directories, e-mail addresses, keys, and agent attribution.

  python3 -I scripts/private-names.py [REV...]
  python3 -I scripts/private-names.py --self-test

It reads each file that git tracks. With REV... it also reads each line that
a commit of `git log REV...` adds, its message, its author and its committer:
a name that a later commit removed is still public. It prints
KIND FILE COMMIT, and no secret. Exit 0: none. Exit 1: some. Exit 2: git
failed.
"""

import re
import subprocess
import sys

# The owner, and GitHub as the committer of an edit on its site.
IDENTITIES = {"ajamx101@gmail.com", "noreply@github.com"}
KINDS = {
    "tailnet-address": r"\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b",
    "private-address": r"\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b",
    "tailnet-name": r"\b[a-z0-9-]+\.ts\.net\b",
    "windows-user-path": r"(?i)\b[a-z]:[\\/]+users[\\/]+\w",
    "home-path": r"(?<![\w.])/home/(?!user\b)[a-z][\w.-]*",
    "e-mail": r"\b[\w.%+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\b",
    "private-key": r"-----BEGIN [A-Z ]*PRIVATE KEY",
    "token": r"\b(?:gh[pousr]_\w{20,}|github_pat_\w{20,}|tskey-\w{8,}|AKIA[0-9A-Z]{16}|xox[abp]-[\w-]{10,}|sk-[\w-]{20,}|npm_\w{30,})",
    "public-ssh-key": r"\bssh-(?:ed25519|rsa) AAAA[\w+/]{20,}",
}
# The addresses of the guest's own network and of the tests, names of units
# with an @, and addresses that nobody can own.
ALLOWED = re.compile(r"10\.0\.2\.\d+|10\.9\.9\.9|10\.1\.1\.1|[\w-]+@[\w.-]*\.(?:service|socket|slice|target)|[\w.%+-]+@(?:[\w-]+\.)*(?:example\.(?:com|org|net)|example|invalid)|.*@localhost")
# Files whose lines carry the names on purpose: this one, and the hashes of
# packages.
SKIP = {"scripts/private-names.py", "Cargo.lock"}
RULES = {k: re.compile(v) for k, v in KINDS.items()}


def hits(text):
    for kind, rule in RULES.items():
        for m in rule.finditer(text[:20000]):
            word = m.group(0)
            if ALLOWED.fullmatch(word) or word.lower() in IDENTITIES:
                continue
            yield kind


def git(*args):
    p = subprocess.run(["git", *args], capture_output=True, check=False)
    if p.returncode:
        print(f"private-names: git {args[0]}: {p.stderr.decode(errors='replace').strip()}", file=sys.stderr)
        sys.exit(2)
    return p.stdout


def tree():
    for name in git("ls-files", "-z").decode().split("\0"):
        if not name or name in SKIP:
            continue
        try:
            with open(name, encoding="utf-8", errors="replace") as f:
                for line in f:
                    for kind in hits(line):
                        yield kind, name, "tree"
        except (IsADirectoryError, FileNotFoundError):
            continue


def history(revs):
    commit = name = "?"
    out = git("log", "-p", "-m", "--no-color", "--no-ext-diff", "--no-textconv", "--format=%x00%H%n%an <%ae>%n%cn <%ce>%n%B", *revs)
    for line in out.decode(errors="replace").split("\n"):
        if line.startswith("\0"):
            commit, name = line[1:13], "(message)"
        elif line.startswith("+++ "):
            name = line[6:] if line[4:6] == "b/" else line[4:]
        elif name == "(message)" or line.startswith(("+", "new file", "rename to")):
            if name not in SKIP:
                for kind in hits(line):
                    yield kind, name, commit


def self_test():
    bad = {
        "tailnet-address": "ssh 100." + "64.1.2", "private-address": "at 192.168." + "7.9", "tailnet-name": "box.tail1a2b." + "ts.net",
        "windows-user-path": "C:\\Us" + "ers\\me\\x", "home-path": "cd /home" + "/someone/x", "e-mail": "a.b@mail" + ".test.dev",
        "private-key": "-----BEGIN OPENSSH PRIV" + "ATE KEY-----", "token": "gh" + "p_" + "a1" * 18, "public-ssh-key": "ssh-ed25519 " + "AAAA" + "C3" * 20,
    }
    good = ["/home/user/file", "10.0.2.15", "100.10.1.1", "user@1000.service", "a@example.invalid", "x@y.example.com", "the 100.63.1.1", "/home and /homes/x", "@xterm/addon-fit"]
    faults = [f"not found: {k}" for k, t in bad.items() if k not in hits(t)] + [f"found in: {t}" for t in good if list(hits(t))]
    for f in faults:
        print(f"private-names: self-test: {f}", file=sys.stderr)
    return 1 if faults or set(bad) != set(KINDS) else 0


def main(args):
    if args == ["--self-test"]:
        return self_test()
    found = sorted(set(tree()) | (set(history(args)) if args else set()))
    for kind, name, commit in found:
        print(f"private-names: {kind} {name} {commit}")
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
