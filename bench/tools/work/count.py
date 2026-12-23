# SPDX-License-Identifier: 0BSD
"""Count the files that the job "search" finds, with other code."""
import os
import stat

hits = large = python = 0
for top in ("/usr/share", "/usr/lib"):
    for d, _, names in os.walk(top):
        for n in names:
            p = os.path.join(d, n)
            if stat.S_ISREG(os.lstat(p).st_mode):
                with open(p, "rb") as f:
                    hits += b"Copyright" in f.read()
for d, dirs, names in os.walk("/usr"):
    for n in names:
        s = os.lstat(os.path.join(d, n))
        # find -size +100k rounds up to blocks of 1 KiB.
        large += stat.S_ISREG(s.st_mode) and -(-s.st_size // 1024) > 100
    python += sum(n.endswith(".py") for n in names + dirs)
print(hits, large, python, sep="\n")
