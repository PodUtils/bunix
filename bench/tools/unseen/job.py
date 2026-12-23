# SPDX-License-Identifier: 0BSD
"""A job of the set "unseen": no pack is made from it. The answer is known."""
import bisect
import collections
import dataclasses
import decimal
import hashlib
import heapq
import itertools
import string
import sys
import textwrap


@dataclasses.dataclass(order=True)
class Stop:
    cost: int
    x: int
    y: int


def cheapest(size):
    """Dijkstra on a grid whose costs come from a small generator."""
    seed, field = 12345, []
    for _ in range(size):
        line = []
        for _ in range(size):
            seed = (seed * 1103515245 + 12345) & 0x7FFFFFFF
            line.append(1 + (seed >> 16) % 9)
        field.append(line)
    best, queue = {(0, 0): 0}, [Stop(0, 0, 0)]
    while queue:
        at = heapq.heappop(queue)
        if (at.x, at.y) == (size - 1, size - 1):
            return at.cost
        if at.cost > best[at.x, at.y]:
            continue
        for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            x, y = at.x + dx, at.y + dy
            if 0 <= x < size and 0 <= y < size:
                cost = at.cost + field[y][x]
                if cost < best.get((x, y), 1 << 60):
                    best[x, y] = cost
                    heapq.heappush(queue, Stop(cost, x, y))


def words(path):
    """The most frequent words, and the text in lines of 60 characters."""
    with open(path, encoding="latin-1") as f:
        text = f.read()
    plain = text.translate(str.maketrans(string.punctuation, " " * len(string.punctuation))).lower().split()
    top = sorted(collections.Counter(plain).items(), key=lambda p: (-p[1], p[0]))[:20]
    lines = list(itertools.chain.from_iterable(textwrap.wrap(p, 60) for p in text.split("\n\n")))
    lengths = sorted(map(len, lines))
    return top, len(lines), bisect.bisect_left(lengths, 50)


def pi(digits):
    decimal.getcontext().prec = digits + 10
    d = decimal.Decimal
    a, b, t, p = d(1), 1 / d(2).sqrt(), d("0.25"), d(1)
    for _ in range(digits.bit_length()):
        a, b, t, p = (a + b) / 2, (a * b).sqrt(), t - p * ((a - b) / 2) ** 2, 2 * p
    return str((a + b) ** 2 / (4 * t))[: digits + 2]


result = [cheapest(200), words(sys.argv[1]), hashlib.blake2b(pi(3000).encode()).hexdigest()[:16]]
print(hashlib.sha256(repr(result).encode()).hexdigest()[:16], result[0], result[1][1])
