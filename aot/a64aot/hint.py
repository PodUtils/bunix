# SPDX-License-Identifier: 0BSD
"""Write the section metadata.code.branch_hint of a linked pack.

LLVM 22 does not write it. V8 needs the hints: without them it takes the slow
ways of the checks for as likely as the fast ways, and keeps the values that
live over their calls on the stack in the fast way too.
A way is unlikely if it comes to a call of a slow helper, or to an exit
(`return 1`), before it joins or leaves the usual way.
"""

from .wasm import Reader, uleb

BLOCK, LOOP, IF, ELSE, END, BR, BR_IF, BR_TABLE, RETURN, CALL, CALL_IND = 2, 3, 4, 5, 11, 12, 13, 14, 15, 16, 17
COLD = ("pk_poll", "pk_win", "pk_ld", "pk_st", "pk_st32", "pk_flags")
LIMIT = 24          # instructions to look at


def skip(d, p):
    while d[p] & 128:
        p += 1
    return p + 1


def decode(d, p, end):
    """[(op, position, value)] of the instructions at d[p:end]."""
    out, u = [], Reader(d)
    while p < end:
        at, op, v = p, d[p], 0
        p += 1
        if 0x20 <= op <= 0x24 or op in (BR, BR_IF, CALL, 0x12):
            u.p = p
            v = u.u()
            p = u.p
        elif op in (0x41, 0x42):
            v = d[p] if d[p] < 128 else -1
            p = skip(d, p)
        elif 0x28 <= op <= 0x3e:
            p = skip(d, skip(d, p))
        elif op in (BLOCK, LOOP, IF, 0x3f, 0x40, 0x25, 0x26, 0xd2, 0xd0):
            p = skip(d, p)
        elif op in (CALL_IND, 0x13):
            p = skip(d, skip(d, p))
        elif op == BR_TABLE:
            u.p = p
            for _ in range(u.u() + 1):
                u.u()
            p = u.p
        elif op == 0x43:
            p += 4
        elif op == 0x44:
            p += 8
        elif op == 0x1c:
            u.p = p
            for _ in range(u.u()):
                u.u()
            p = u.p
        elif op == 0xfc:
            u.p = p
            k = u.u()
            p = u.p
            for _ in range({8: 2, 9: 1, 10: 2, 11: 1, 12: 2, 13: 1, 14: 2, 15: 1, 16: 1, 17: 1}.get(k, 0)):
                p = skip(d, p)
        elif op == 0xfd:
            u.p = p
            k = u.u()
            p = u.p
            if k <= 11 or 84 <= k <= 93:
                p = skip(d, skip(d, p)) + (84 <= k <= 91)
            elif k in (12, 13):
                p += 16
            elif 21 <= k <= 34:
                p += 1
        elif op == 0xfe:
            u.p = p
            k = u.u()
            if k == 3 and d[u.p] == 0:  # atomic.fence
                p = u.p + 1
            elif 0x10 <= k <= 0x1d:   # Atomic loads and stores have a memarg.
                p = skip(d, skip(d, u.p))
            else:
                raise ValueError(f"unsupported atomic instruction {k}")
        out.append((op, at, v))
    return out


def targets(ins):
    """{index of br, br_if or if: index of the instruction it goes to}."""
    out, stack = {}, []
    for n, (op, _, v) in enumerate(ins):
        if op in (BLOCK, LOOP, IF):
            stack.append([op, n, []])
            if op == IF:
                stack[-1][2].append(n)
        elif op == ELSE:
            out[n] = None
            s = stack[-1]
            s[2].remove(s[1])
            out[s[1]] = n + 1
            s[2].append(n)
        elif op == END and stack:
            k, start, users = stack.pop()
            for q in users:
                out[q] = n + 1
        elif op in (BR, BR_IF) and v < len(stack):
            k, start, users = stack[-1 - v]
            if k == LOOP:
                out[n] = None
            else:
                users.append(n)
    return out


def cold(ins, to, n, slow):
    for _ in range(LIMIT):
        if n is None or n >= len(ins):
            return False
        op, _, v = ins[n]
        if op == CALL:
            return v in slow
        if op == 0x42 and v == 1 and n + 1 < len(ins) and ins[n + 1][0] in (RETURN, END):
            return ins[n + 1][0] == RETURN or n + 2 == len(ins)
        if op in (BR, ELSE):
            n = to.get(n)
            continue
        if op in (LOOP, IF, BR_IF, BR_TABLE, RETURN, CALL_IND, 0, 0x12, 0x13):
            return False
        n += 1
    return False


class NeedsStack(ValueError):
    """LLVM made code that needs memory for a stack, which a pack has not.
    args[0]: the indexes, later the names, of these functions."""


def function(body, slow):
    r = Reader(body)
    for _ in range(r.u()):
        r.u()
        r.u()
    ins = decode(body, r.p, len(body))
    # A leaf can read the stack pointer without writing it back.
    if any(op == 0x24 or op == 0x23 and v == 0 for op, _, v in ins):
        return None
    if slow is None:
        return []
    to = targets(ins)
    out = []
    for n, (op, at, _) in enumerate(ins):
        if op in (BR_IF, IF):
            a, b = cold(ins, to, n + 1, slow), cold(ins, to, to.get(n), slow)
            if a != b:
                out.append((at, int(a if op == BR_IF else b)))
    return out


def section(code, first, slow):
    """The custom section for the code section `code`; `first`: index of its
    first function; `slow`: indexes of the slow helpers."""
    r, funcs, bad = Reader(code), [], []
    for n in range(r.u()):
        h = function(r.bytes(r.u()), slow)
        if h is None:
            bad.append(first + n)
        elif h:
            funcs.append(uleb(first + n) + uleb(len(h)) + b"".join(uleb(at) + b"\1" + bytes((v,)) for at, v in h))
    if bad:
        raise NeedsStack(bad)
    if slow is None:
        return b""
    name = b"metadata.code.branch_hint"
    s = uleb(len(name)) + name + uleb(len(funcs)) + b"".join(funcs)
    return b"\0" + uleb(len(s)) + s
