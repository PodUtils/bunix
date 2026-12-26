# SPDX-License-Identifier: 0BSD
"""Copy a file over bunix-share. Run with get SOURCE DEST, put SOURCE DEST, or resume DIRECTORY."""

import getpass
import hashlib
import json
import os
from pathlib import Path
import posixpath
import re
import stat
from shlex import quote
import subprocess
import sys
import tempfile
import uuid
import warnings


def fail(message):
	raise ValueError(message)


def digest(path, count=None):
	h = hashlib.sha256()
	with open(path, "rb") as f:
		while count is None or count > 0:
			data = f.read(262144 if count is None else min(262144, count))
			if not data:
				break
			h.update(data)
			if count is not None:
				count -= len(data)
	return h.hexdigest()


def login(code, command=None, batch=None):
	base = Path(__file__).resolve().parent
	env = os.environ.copy()
	for key in ("BUNIX_RUN", "BUNIX_SFTP", "BUNIX_SFTP_BATCH", "BUNIX_DEBUG"):
		env.pop(key, None)
	env.update(BUNIX_CODE=code, BUNIX_STDIN="1")
	if os.name == "nt":
		env["BUNIX_CLIENT"] = str(base / "ssh.ps1")
		if batch is None:
			env["BUNIX_RUN"] = command
		else:
			env.update(BUNIX_SFTP="1", BUNIX_SFTP_BATCH=str(batch))
		args = ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
			"$ErrorActionPreference='Stop'; & $env:BUNIX_CLIENT; exit $global:LASTEXITCODE"]
	else:
		args = ["sh", str(base / "ssh.sh")]
		args += [command] if batch is None else ["--sftp", str(batch)]
	result = subprocess.run(args, env=env, stdin=subprocess.DEVNULL,
		stdout=subprocess.PIPE if batch is None else None)
	if result.returncode:
		fail("The shared connection or file operation failed.")
	return (result.stdout or b"").decode("ascii").strip()


def remote_sum(code, name, count=None):
	path = quote(name)
	read = f"sha256sum < {path}" if count is None else f"head -c {count} < {path} | sha256sum"
	answer = login(code, f"test -f {path} && {read}")
	if not re.fullmatch(r"[0-9a-f]{64}\s+-", answer):
		fail("The guest did not return a SHA-256 sum.")
	return answer[:64]


def sftp_name(name):
	if any(c in name for c in "\r\n\0"):
		fail("SFTP batch commands need file names without line breaks.")
	return '"' + name.replace("\\", "\\\\").replace('"', '\\"') + '"'


def sync_directory(path):
	if os.name == "posix":
		fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
		try:
			os.fsync(fd)
		finally:
			os.close(fd)


def save_record(work, record):
	temp = work / "state.new"
	with temp.open("w", encoding="utf-8") as f:
		json.dump(record, f)
		f.flush()
		os.fsync(f.fileno())
	os.replace(temp, work / "state.json")
	sync_directory(work)


def start(code, kind, source, target):
	get = kind == "get"
	parent, name = os.path.split(target if get else source)
	if name in ("", ".", ".."):
		fail("Give a file name on the PC.")
	if not os.path.isdir(parent or "."):
		fail("The local parent directory does not exist or is not a directory.")
	# Follow links in the parent before interpreting .. and keep the final name for publication.
	local = Path(parent or ".").resolve(strict=True) / name
	remote = source if get else target
	if not remote or remote.endswith("/"):
		fail("Give a file name on the guest.")
	if not remote.startswith("/"):
		remote = "./" + remote
	sftp_name(remote)
	sftp_name(local.as_posix())
	if get:
		if os.path.lexists(local):
			fail("The destination already exists.")
		check = remote_sum(code, remote)
	else:
		if not local.is_file():
			fail("The source must be a regular file.")
		dst = quote(remote)
		login(code, f"test ! -e {dst} && test ! -L {dst}")
		check = digest(local)
	# Each attempt owns its files. Two hosts uploading to the same name never share a partial.
	work = Path(tempfile.mkdtemp(prefix=".bunix-copy-", dir=local.parent if get else Path.cwd()))
	record = dict(version=1, kind=kind, local=str(local), remote=remote, sha256=check, id=uuid.uuid4().hex)
	(work / "lock").write_bytes(b"1")
	save_record(work, record)
	sync_directory(work.parent)
	return work


def copy(code, work, record, retry):
	if record["version"] != 1 or record["kind"] not in ("get", "put"):
		fail("Unknown copy format.")
	check, remote = record["sha256"], record["remote"]
	if not re.fullmatch("[0-9a-f]{64}", check) or not re.fullmatch("[0-9a-f]{32}", record["id"]):
		fail("Invalid copy state.")
	local = Path(record["local"])
	part = work / "part"
	get = record["kind"] == "get"
	box = posixpath.join(posixpath.dirname(remote), ".bunix-copy-" + record["id"])
	temp = posixpath.join(box, "part")
	d, p, dst = map(quote, (box, temp, remote))
	parent = quote(posixpath.dirname(remote) or ".")
	if get:
		if os.path.lexists(local):
			info = local.lstat()
			if stat.S_ISREG(info.st_mode):
				ours = (os.path.samestat(part.lstat(), info) if os.path.lexists(part)
					else record.get("published") == [info.st_dev, info.st_ino])
				if ours and digest(local) == check:
					return
			fail("The destination already exists.")
		info = part.lstat() if os.path.lexists(part) else None
		if info and (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1):
			fail("The partial file is no longer private to this copy.")
		n = info.st_size if info else 0
		staged = digest(part) if info else None
		complete = staged == check
		if retry and not complete and remote_sum(code, remote) != check:
			fail("The source changed. Start a new copy to use the new file.")
		resume = not complete and n > 0 and staged == remote_sum(code, remote, n)
		op, src, out = ("reget" if resume else "get"), remote, part.as_posix()
	else:
		# Either publication or cleanup can succeed just before its reply is lost.
		status = login(code, f"if test -e {dst} || test -L {dst}; then "
			f"test -f {dst} && test ! -L {dst} || exit 1; "
			f"if test {dst} -ef {p}; then echo linked; "
			f"elif test ! -e {p} && test ! -L {p}; then echo finished; else exit 1; fi; "
			"else echo free; fi")
		if status in ("linked", "finished"):
			if remote_sum(code, remote) != check:
				fail("The destination has a different SHA-256 sum.")
			# The link can exist even if the previous flush failed.
			login(code, f"sync -- {dst} {parent}")
			if status == "linked":
				login(code, f"rm -- {p} && rmdir -- {d} && sync -- {parent}")
			else:
				login(code, f"test ! -d {d} || (rmdir -- {d} && sync -- {parent})")
			return
		if status != "free":
			fail("The destination already exists.")
		size = login(code, f"umask 077; (mkdir -- {d} 2>/dev/null || "
			f"(test -d {d} && test ! -L {d})) && test ! -L {p} && "
			f"(test -f {p} || (set -C; : > {p})) && "
			f'test "$(stat -c %h -- {p})" = 1 && wc -c < {p}')
		n = int(size)
		staged = remote_sum(code, temp) if n else hashlib.sha256(b"").hexdigest()
		complete = staged == check
		if retry and not complete and digest(local) != check:
			fail("The source changed. Start a new copy to use the new file.")
		resume = not complete and 0 < n <= local.stat().st_size and digest(local, n) == staged
		op, src, out = ("reput" if resume else "put"), local.as_posix(), temp
	if not complete:
		batch = work / "batch"
		batch.write_bytes((f"{op} {sftp_name(src)} {sftp_name(out)}\n").encode("utf-8"))
		login(code, batch=batch)
		received = digest(part) if get else remote_sum(code, temp)
		if received != check:
			fail("The copied file has a different SHA-256 sum.")
	if get:
		with part.open("rb+") as f:
			os.fsync(f.fileno())
			info = os.fstat(f.fileno())
		# Keep the file's identity after cleanup removes its staging link.
		record["published"] = [info.st_dev, info.st_ino]
		save_record(work, record)
		# Hard links publish a complete file and fail if another writer got there first.
		os.link(part, local)
	else:
		# A matching digest can still be in the guest's page cache.
		login(code, f"sync -- {p} && ln -T -- {p} {dst} && sync -- {parent}")
		login(code, f"rm -- {p} && rmdir -- {d} && sync -- {parent}")


def retire(work):
	# Remove the advertised name while its lock and record are still together.
	parent = Path(tempfile.mkdtemp(prefix=".bunix-finished-", dir=work.parent))
	receipt = parent / "receipt"
	try:
		work.rename(receipt)
	except OSError:
		parent.rmdir()
		raise
	sync_directory(parent)
	sync_directory(work.parent)
	(receipt / "state.json").unlink()
	(receipt / "lock").unlink()
	receipt.rmdir()
	parent.rmdir()


def main(args):
	if not (len(args) == 3 and args[0] in ("get", "put") or len(args) == 2 and args[0] == "resume"):
		fail(__doc__)
	code = os.environ.pop("BUNIX_CODE", "")
	if not code:
		# getpass can fall back to echoed input when it cannot control the terminal.
		with warnings.catch_warnings():
			warnings.simplefilter("error", getpass.GetPassWarning)
			try:
				code = getpass.getpass("Share code: ")
			except (getpass.GetPassWarning, EOFError):
				fail("Open a terminal with hidden input to enter the share code.")
		if not code:
			fail("Enter a share code.")
	work = Path(args[1]).absolute() if args[0] == "resume" else start(code, *args)
	if work.is_symlink() or not work.name.startswith(".bunix-copy-"):
		fail("Give the private transfer directory printed by the copy.")
	if os.name != "nt" and (work.stat().st_uid != os.getuid() or work.stat().st_mode & 0o077):
		fail("The transfer directory must be private to this user.")
	print(f"To continue after a cut, use resume with this directory:\n{work}", file=sys.stderr, flush=True)
	with (work / "lock").open("rb+") as lock:
		if os.name == "nt":
			import msvcrt
			msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
		else:
			import fcntl
			fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
		record = json.loads((work / "state.json").read_text(encoding="utf-8"))
		copy(code, work, record, args[0] == "resume")
		if record["kind"] == "get":
			# Keep the staging link until the destination name is durable, also on retry.
			sync_directory(Path(record["local"]).parent)
		for name in ("part", "batch"):
			(work / name).unlink(missing_ok=True)
		print(f"Verified SHA-256 {record['sha256']}", flush=True)
	# Windows needs the lock handle closed before the directory can move.
	retire(work)


if __name__ == "__main__":
	try:
		main(sys.argv[1:])
	except (OSError, ValueError, KeyError) as error:
		print(f"bunix copy: {error}", file=sys.stderr)
		sys.exit(1)
