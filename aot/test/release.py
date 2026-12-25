# SPDX-License-Identifier: 0BSD
"""Run the release driver against a small pack builder with known inputs."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


class ReleaseTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        aot = self.root / "aot"
        aot.mkdir()
        self.driver = aot / "release.py"
        shutil.copyfile(Path(__file__).resolve().parents[1] / "release.py", self.driver)
        # The two profiles are distinct. The pack depends on their order and weight.
        (aot / "make.sh").write_text("""
set -eu
out=${!#}
mkdir "$out" "$out/root"
profiles=()
while [ $# -gt 1 ]; do
    if [ "$1" = --profile ]; then profiles+=("$2"); fi
    if [ "$1" = --image ]; then image=$(realpath "$2"); fi
    shift 2
done
if [ ${#profiles[@]} = 0 ]; then
    echo boot > "$out/boot.json"
    echo jobs > "$out/jobs.json"
    profiles=("$out/boot.json:10" "$out/jobs.json")
fi
test ${#profiles[@]} = 2
test "${profiles[0]##*:}" = 10
cat "${profiles[0]%:10}" "${profiles[1]}" "${image%.erofs}.json" > "$out/module"
sum=$(sha256sum "$out/module")
mv "$out/module" "$out/web-arm64-base-${sum:0:12}.wasm"
for file in packs.json abi.txt SOURCES.tsv files.txt omitted.jsonl covered.txt; do echo data > "$out/$file"; done
""")
        tools = self.root / "bin"
        tools.mkdir()
        for name in ("clang", "opt", "llc", "llvm-link", "wasm-ld", "fsck.erofs"):
            tool = tools / name
            tool.write_text("#!/bin/sh\necho 'test tool'\n")
            tool.chmod(0o755)
        self.env = dict(os.environ, LLVM=str(tools), FSCK=str(tools / "fsck.erofs"),
                        TMPDIR=temp.name)
        files = {}
        for name in ("kernel", "disk.erofs", "disk.json"):
            path = self.root / name
            path.write_text(name)
            files[name] = {"sha256": sha(path)}
        for name, data in (("base.boot.json", "boot\n"), ("base.jobs.json", "jobs\n")):
            path = self.root / name
            path.write_text(data)
            files[name] = {"sha256": sha(path)}
        lock = {"release": {"site": {"image": "disk.erofs", "kernel": "kernel", "packs": ["base.wasm"]},
                            "files": files}}
        (self.root / "inputs.lock.json").write_text(json.dumps(lock))
        for cmd in (["init", "-q"], ["add", "aot", "inputs.lock.json"],
                    ["-c", "user.name=test", "-c", "user.email=test@example.invalid",
                     "-c", "commit.gpgsign=false", "commit", "-qm", "Fixture"]):
            subprocess.run(["git", *cmd], cwd=self.root, check=True)
        self.tools = self.call("tool-id").strip()
        self.build("first")
        self.first = self.root / "first"
        self.pin = sha(self.first / "origin.json")

    def call(self, *args, error=None):
        r = subprocess.run([sys.executable, self.driver, *args], cwd=self.root,
                           env=self.env, capture_output=True, text=True, timeout=20)
        if error is None:
            self.assertEqual(r.returncode, 0, r.stderr)
        else:
            self.assertNotEqual(r.returncode, 0)
            self.assertIn(error, r.stderr)
        return r.stdout

    def build(self, dst, *args, error=None):
        self.call("build", self.root, dst, "--tools-sha256", self.tools, *args, error=error)

    def replay(self, error=None):
        self.build("again", "--replay", self.first, "--origin-sha256", self.pin, error=error)
        if error:
            self.assertFalse((self.root / "again").exists(), "builder ran after a refused input")

    def test_same_bytes(self):
        self.replay()
        name = json.loads((self.first / "origin.json").read_text())["file"]
        self.assertEqual((self.first / name).read_bytes(), (self.root / "again" / name).read_bytes())

    def test_changed_and_missing_files(self):
        origin = json.loads((self.first / "origin.json").read_text())
        for directory, name, error in (
                (self.first, "boot.json", "boot.json"), (self.first, "jobs.json", "jobs.json"),
                (self.first, origin["file"], origin["file"]), (self.first, "SOURCES.tsv", "SOURCES.tsv"),
                (self.first, "covered.txt", "covered.txt"),
                (self.root, "disk.erofs", "disk.erofs"), (self.root, "kernel", "kernel"),
                (self.root, "disk.json", "disk.json")):
            with self.subTest(file=name):
                path = directory / name
                original = path.read_bytes()
                path.write_bytes(original + b" ")
                self.replay(error)
                path.unlink()
                self.replay(error)
                path.write_bytes(original)

    def test_image_link_uses_locked_command_line(self):
        store = self.root / "store"
        store.mkdir()
        image = self.root / "disk.erofs"
        image.rename(store / image.name)
        image.symlink_to(store / image.name)
        (store / "disk.json").write_text("different command line")
        self.replay()

    def test_tool_with_same_version(self):
        for tool in (self.root / "bin").iterdir():
            with self.subTest(tool=tool.name):
                original = tool.read_bytes()
                tool.write_bytes(original + b"# changed\n")
                self.replay("tool set")
                tool.write_bytes(original)

    def test_replaced_origin(self):
        path = self.first / "boot.json"
        path.write_text("new profile")
        origin = self.first / "origin.json"
        data = json.loads(origin.read_text())
        data["recordings"][path.name] = sha(path)
        origin.write_text(json.dumps(data))
        self.replay("origin.json")

    def test_published_recordings(self):
        self.build("published", "--published", self.root)
        path = self.root / "base.jobs.json"
        path.write_text("other jobs")
        self.build("changed", "--published", self.root, error="jobs.json")
        path.unlink()
        self.build("missing", "--published", self.root, error=path.name)


if __name__ == "__main__":
    unittest.main(verbosity=2)
