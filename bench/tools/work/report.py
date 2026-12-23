# SPDX-License-Identifier: 0BSD
"""Read a CSV file of sales and write a summary: report.py INPUT OUTPUT."""
import csv
import statistics
import sys
from collections import defaultdict

shops = defaultdict(list)
months = defaultdict(float)
products = defaultdict(int)
empty = 0
with open(sys.argv[1], newline="") as f:
    for row in csv.DictReader(f):
        if not row["price"]:
            empty += 1
            continue
        total = int(row["count"]) * float(row["price"])
        shops[row["shop"]].append(total)
        months[row["date"][:7]] += total
        products[row["product"]] += int(row["count"])
with open(sys.argv[2], "w") as out:
    for name in sorted(shops, key=lambda n: int(n.split("-")[1])):
        v = shops[name]
        print(f"{name:8} {len(v):6} {sum(v):14.2f} {statistics.median(v):10.2f} {max(v):10.2f}", file=out)
    for month in sorted(months):
        print(f"{month} {months[month]:14.2f}", file=out)
    for name, n in sorted(products.items(), key=lambda p: (-p[1], p[0]))[:10]:
        print(f"{name} {n}", file=out)
    print(f"no price: {empty}", file=out)
