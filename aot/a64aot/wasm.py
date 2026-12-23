# SPDX-License-Identifier: 0BSD
"""Edit a linked wasm module: the type of the imported memory and table, and
an element segment that puts the functions of the pack into the table."""


def uleb(v):
    out = bytearray()
    while True:
        b = v & 127
        v >>= 7
        out.append(b | (128 if v else 0))
        if not v:
            return bytes(out)


def sleb(v):
    out = bytearray()
    while True:
        b = v & 127
        v >>= 7
        if (v == 0 and not b & 64) or (v == -1 and b & 64):
            out.append(b)
            return bytes(out)
        out.append(b | 128)


class Reader:
    def __init__(self, d, p=0):
        self.d, self.p = d, p

    def u(self):
        v = s = 0
        while True:
            b = self.d[self.p]
            self.p += 1
            v |= (b & 127) << s
            s += 7
            if not b & 128:
                return v

    def bytes(self, n):
        self.p += n
        return self.d[self.p - n:self.p]


def sections(d):
    r, out = Reader(d, 8), []
    while r.p < len(d):
        i = d[r.p]
        r.p += 1
        out.append((i, r.bytes(r.u())))
    return out


def func_names(secs):
    for i, s in secs:
        if i != 0:
            continue
        r = Reader(s)
        if r.bytes(r.u()) != b"name":
            continue
        while r.p < len(s):
            k = s[r.p]
            r.p += 1
            end = r.u() + r.p
            if k == 1:
                return dict(_names(r))
            r.p = end
    return {}


def _names(r):
    for _ in range(r.u()):
        i = r.u()
        yield r.bytes(r.u()).decode(), i


def imports(sec, shared, max_pages):
    """The import section with its memory and table types set."""
    r, out, n = Reader(sec), bytearray(), 0
    n = r.u()
    out += uleb(n)
    for _ in range(n):
        a = r.p
        r.bytes(r.u())
        r.bytes(r.u())
        kind = r.bytes(1)[0]
        out += sec[a:r.p]
        if kind == 0:
            out += uleb(r.u())
        elif kind == 1:
            out += r.bytes(1)
            limits(r)
            out += b"\0" + uleb(0)
        elif kind == 2:
            limits(r)
            # A shared memory needs a maximum; without one, any memory fits.
            out += b"\3" + uleb(0) + uleb(max_pages) if shared else b"\0" + uleb(0)
        else:
            out += r.bytes(2)
    return bytes(out)


def limits(r):
    f = r.u()
    r.u()
    if f & 1:
        r.u()


def imported(sec):
    """Number of imported functions."""
    r, k = Reader(sec), 0
    for _ in range(r.u()):
        r.bytes(r.u())
        r.bytes(r.u())
        kind = r.bytes(1)[0]
        if kind == 0:
            r.u()
            k += 1
        elif kind == 1:
            r.bytes(1)
            limits(r)
        elif kind == 2:
            limits(r)
        else:
            r.bytes(2)
    return k


def custom(name, data):
    data = uleb(len(name)) + name.encode() + data
    return b"\0" + uleb(len(data)) + data


def finish(d, names, base, shared=False, max_pages=65536, debug=False, hints=None):
    """names: functions for table slots base, base + 1, ...; hints: names of
    the slow helpers for hint.py."""
    secs = sections(d)
    idx = func_names(secs)
    elem = uleb(1) + uleb(0) + b"\x41" + sleb(base) + b"\x0b" + uleb(len(names)) + b"".join(uleb(idx[n]) for n in names)
    out, put, first = bytearray(d[:8]), False, 0
    for i, s in secs:
        if i == 9 or i == 0 and not debug:
            continue
        if i == 11 and len(s) > 1:
            raise ValueError("the pack has a data section")
        if i in (10, 12, 11) and not put:
            out += b"\x09" + uleb(len(elem)) + elem
            put = True
        if i == 10 and hints:
            from . import hint
            out += hint.section(s, first, {idx[n] for n in hints if n in idx})
        if i == 2:
            first = imported(s)
            s = imports(s, shared, max_pages)
        out += bytes((i,)) + uleb(len(s)) + s
    return bytes(out)
