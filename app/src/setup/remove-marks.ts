// SPDX-License-Identifier: 0BSD
// apt clears automatic marks before dpkg removes the files. Use a private
// list until the removal ends. Then clear only marks for packages that went.

const fields = "${Package}\\t${Architecture}\\t${db:Status-Status}\\n";

/** Under apt's frontend lock, keep concurrent choices and the other fields in its file. */
export const clearRemovedMarks = String.raw`import fcntl
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile

marks, status, brought = map(Path, sys.argv[1:])
with (status.parent / "lock-frontend").open("a+b") as lock:
    fcntl.lockf(lock, fcntl.LOCK_EX)
    if not marks.exists() or not brought.exists():
        sys.exit(0)
    marks = marks.resolve()
    ours = set(brought.read_bytes().split())
    query = ["dpkg-query", "-W", "-f", r"${fields}"]
    present = set()
    for row in subprocess.check_output(query).splitlines():
        name, arch, state = row.split(b"\t")
        if state not in (b"not-installed", b"config-files"):
            present.add((name, arch))
    data = marks.read_bytes()
    def clear_record(row):
        name = re.search(rb"(?im)^Package:[ \t]*([^\s]+)", row)
        arch = re.search(rb"(?im)^Architecture:[ \t]*([^\s]+)", row)
        if not name or not arch or name[1] not in ours:
            return row
        if (name[1], arch[1]) in present or (name[1], b"all") in present:
            return row
        return re.sub(rb"(?im)^(Auto-Installed:[ \t]*)1(?=[ \t]*\r?$)", rb"\g<1>0", row)
    # Leave paragraph separators, unknown fields and other records byte-for-byte intact.
    parts = re.split(rb"(\r?\n[ \t]*\r?\n)", data)
    for i in range(0, len(parts), 2):
        parts[i] = clear_record(parts[i])
    changed = b"".join(parts)
    if changed != data:
        info = marks.stat()
        with tempfile.NamedTemporaryFile(dir=marks.parent, delete=False) as out:
            name = out.name
            try:
                os.fchown(out.fileno(), info.st_uid, info.st_gid)
                os.fchmod(out.fileno(), stat.S_IMODE(info.st_mode))
                out.write(changed)
                out.flush()
                os.fsync(out.fileno())
                os.replace(name, marks)
                directory = os.open(marks.parent, os.O_DIRECTORY)
                try:
                    os.fsync(directory)
                finally:
                    os.close(directory)
            finally:
                Path(name).unlink(missing_ok=True)
`;
