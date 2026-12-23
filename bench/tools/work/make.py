# SPDX-License-Identifier: 0BSD
"""Make the inputs of the set "work": make.py DIRECTORY. The same on each host."""
import os
import random
import sys

out = sys.argv[1]
r = random.Random(42)

# 100,000 sales, with a header, quotes and some empty fields.
with open(f"{out}/sales.csv", "w", newline="\n") as f:
    f.write("date,shop,product,count,price,note\n")
    for i in range(100_000):
        date = f"2026-{r.randint(1, 12):02}-{r.randint(1, 28):02}"
        note = '"late, but paid"' if i % 97 == 0 else ""
        price = "" if i % 1009 == 0 else f"{r.randint(99, 99999) / 100:.2f}"
        f.write(f"{date},shop-{r.randint(1, 40)},product {r.randint(1, 500)},{r.randint(1, 20)},{price},{note}\n")

# A C file of 5000 lines for the editor.
with open(f"{out}/table.c", "w", newline="\n") as f:
    f.write("/* A table, made by a program. */\n#include <stddef.h>\n\nstatic const struct { const char *name; int value; } rows[] = {\n")
    for i in range(4995):
        f.write(f'\t{{ "row {i}", {r.randint(0, 9999)} }}, /* {r.choice(["old", "new", "todo"])} */\n')
    f.write("};\n")

# 100 MB in 2,000 text files of 10 to 90 KB. Text of random words compresses to
# about a third, as source code does.
words = ["".join(r.choice("etaoinshrdlucmfw") for _ in range(r.randint(2, 11))) for _ in range(8000)]
for i in range(2000):
    d = f"{out}/tree/part{i % 50:02}"
    os.makedirs(d, exist_ok=True)
    size = 10_000 + (i * 7919) % 80_000 + 440
    lines = []
    while size > 0:
        line = " ".join(r.choices(words, k=12)) + "\n"
        lines.append(line)
        size -= len(line)
    with open(f"{d}/file{i:04}.txt", "w", newline="\n") as f:
        f.writelines(lines)
