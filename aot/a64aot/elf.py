# SPDX-License-Identifier: 0BSD
"""The parts of an aarch64 ELF file that the compiler needs."""

import struct


class Elf:
    def __init__(self, path):
        self.path = path
        with open(path, "rb") as stream:
            d = self.d = stream.read()
        if d[:4] != b"\x7fELF" or d[4] != 2 or struct.unpack_from("<H", d, 18)[0] != 183:
            raise ValueError(f"{path}: not an aarch64 ELF file")
        self.entry, phoff, shoff = struct.unpack_from("<QQQ", d, 24)
        phsz, phn, shsz, shn, shstr = struct.unpack_from("<HHHHH", d, 54)
        self.load, self.exec_, self.dyn, eh = [], [], None, None
        for i in range(phn):
            t, fl, off, va, _, fsz, msz, _ = struct.unpack_from("<IIQQQQQQ", d, phoff + i * phsz)
            if t == 1:
                self.load.append((va, off, fsz, msz, fl))
                if fl & 1:
                    self.exec_.append((va, va + fsz))
            elif t == 2:
                self.dyn = (off, fsz)
            elif t == 0x6474e550:
                eh = va
        self.sections = {}
        secs = [struct.unpack_from("<IIQQQQIIQQ", d, shoff + i * shsz) for i in range(shn)] if shoff else []
        for s in secs:
            n = secs[shstr][4] + s[0]
            self.sections[d[n:d.index(b"\0", n)].decode()] = s
        self.syms = {}
        for name in (".dynsym", ".symtab"):
            s = self.sections.get(name)
            if s and s[1] != 8:
                self._symbols(s, secs[s[6]])
        code = [(s[3], s[3] + s[5]) for s in secs if s[2] & 6 == 6 and s[1] == 1]
        if code:
            self.exec_ = sorted(code)       # not the constants beside the code
        frames = self.sections.get(".eh_frame")
        if frames:
            self.fdes = list(self._frames(frames[4], frames[5], frames[3] - frames[4]))
        else:
            self.fdes = self._fdes(eh) if eh is not None else []

    def _symbols(self, s, strs):
        for off in range(s[4], s[4] + s[5], 24):
            n, info, _, shndx, val, size = struct.unpack_from("<IBBHQQ", self.d, off)
            if info & 15 in (2, 10) and shndx and val & 3 == 0:
                a = strs[4] + n
                name = self.d[a:self.d.index(b"\0", a)].decode("latin1")
                old = self.syms.get(val)
                if not old or old[0] < size:
                    self.syms[val] = (size, name)

    def off(self, va):
        for v, off, fsz, _, _ in self.load:
            if v <= va < v + fsz:
                return off + va - v
        return None

    def u32(self, va):
        o = self.off(va)
        return None if o is None or o + 4 > len(self.d) else struct.unpack_from("<I", self.d, o)[0]

    def read(self, va, n):
        o = self.off(va)
        return None if o is None else self.d[o:o + n]

    def is_exec(self, va):
        return any(a <= va < b for a, b in self.exec_)

    def writable(self, va):
        return any(v <= va < v + m and fl & 2 for v, _, _, m, fl in self.load)

    def _frames(self, o, n, bias):
        """(start, size) of each FDE in the .eh_frame section at offset o."""
        end = o + n
        while o + 8 <= end:
            ln, cie = struct.unpack_from("<II", self.d, o)
            if ln == 0 or ln == 0xffffffff:
                o += 4
                continue
            if cie:
                enc = self._fde_enc(o + 4 - cie)
                wide = enc & 15 in (0, 4, 12)
                a, size = struct.unpack_from("<qq" if wide else "<ii", self.d, o + 8)
                yield (a + o + 8 + bias if enc & 0x70 == 0x10 else a), size
            o += 4 + ln

    def pointers(self):
        """Words of the data segments that point into code."""
        for v, off, fsz, _, fl in self.load:
            if fl & 2:
                for k in range(off + (-off & 7), off + fsz - 7, 8):
                    a, = struct.unpack_from("<Q", self.d, k)
                    if a & 3 == 0 and self.is_exec(a):
                        yield a
        for name in (".rela.dyn", ".rela.plt"):
            s = self.sections.get(name)
            for k in range(s[4], s[4] + s[5], 24) if s else ():
                _, info, a = struct.unpack_from("<QQQ", self.d, k)
                if info in (1027, 1032) and a & 3 == 0 and self.is_exec(a):
                    yield a

    def _fdes(self, hdr):
        """(start, size) of each FDE, from the search table of .eh_frame_hdr."""
        o = self.off(hdr)
        ver, _, cnt, tab = self.d[o:o + 4]
        if ver != 1 or cnt != 3 or tab != 0x3b:
            return []
        n = struct.unpack_from("<I", self.d, o + 8)[0]
        out = []
        for i in range(n):
            loc, fde = struct.unpack_from("<ii", self.d, o + 12 + 8 * i)
            fo = self.off(hdr + fde)
            if fo is None:
                continue
            back = struct.unpack_from("<I", self.d, fo + 4)[0]
            enc = self._fde_enc(fo + 4 - back)
            if enc & 15 in (0, 4, 12):
                size = struct.unpack_from("<Q", self.d, fo + 16)[0]
            else:
                size = struct.unpack_from("<I", self.d, fo + 12)[0]
            out.append((hdr + loc, size))
        return out

    def _fde_enc(self, o):
        """The pointer encoding of a CIE's FDEs."""
        d, p = self.d, o + 9
        e = d.index(b"\0", p)
        aug, p = d[p:e].decode("latin1"), e + 1
        for _ in range(2):                      # code and data alignment
            while d[p] & 0x80:
                p += 1
            p += 1
        while d[p] & 0x80:                      # return register
            p += 1
        p += 1
        if not aug.startswith("z"):
            return 0
        while d[p] & 0x80:
            p += 1
        p += 1
        for c in aug[1:]:
            if c == "R":
                return d[p]
            if c == "L":
                p += 1
            elif c == "P":
                p += {0: 9, 4: 9, 12: 9}.get(d[p] & 15, 5)
        return 0
