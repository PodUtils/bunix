python3 -I - <<'E'
import ctypes, mmap, os
libc = ctypes.CDLL(None, use_errno=True)
libc.mincore.argtypes = [ctypes.c_void_p, ctypes.c_size_t, ctypes.c_char_p]
libc.mmap.restype = ctypes.c_void_p
libc.mmap.argtypes = [ctypes.c_void_p, ctypes.c_size_t, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_long]
libc.munmap.argtypes = [ctypes.c_void_p, ctypes.c_size_t]
for top in ("/etc", "/usr/bin", "/usr/sbin", "/usr/lib", "/usr/share/terminfo", "/usr/share/bash-completion", "/usr/share/dbus-1", "/usr/share/zoneinfo"):
    for d, dirs, files in os.walk(top):
        if "python" in d: dirs[:] = []; continue
        for f in files:
            p = os.path.join(d, f)
            if "python" in f or "libffi" in f or os.path.islink(p) or not os.path.isfile(p) or any(c in p for c in " '\n"): continue
            n = (os.path.getsize(p) + 4095) // 4096
            if not n: continue
            fd = os.open(p, os.O_RDONLY)
            a = libc.mmap(None, n * 4096, 1, 1, fd, 0)
            v = ctypes.create_string_buffer(n)
            if a != ctypes.c_void_p(-1).value and libc.mincore(a, n * 4096, v) == 0:
                r = [x & 1 for x in v.raw[:n]] + [0]; s = None
                for i, x in enumerate(r):
                    if x and s is None: s = i
                    if not x and s is not None: print(p, s, i - s); s = None
            libc.munmap(a, n * 4096); os.close(fd)
E
