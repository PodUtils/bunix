// SPDX-License-Identifier: 0BSD
// Sample known guest files after the shell answers. Do not read their contents.
const sample = `import ctypes, json, os
from mmap import MAP_PRIVATE, PROT_READ
from ctypes import c_int, c_long, c_size_t, c_ubyte, c_void_p
lib = ctypes.CDLL(None, use_errno=True)
lib.mmap.argtypes = [c_void_p, c_size_t, c_int, c_int, c_int, c_long]
lib.mmap.restype = c_void_p
lib.mincore.argtypes = [c_void_p, c_size_t, ctypes.POINTER(c_ubyte)]
lib.munmap.argtypes = [c_void_p, c_size_t]
unit = os.sysconf("SC_PAGE_SIZE")
result = {}
for name in ["bash", "uname", "tar", "gzip", "dpkg", "dpkg-query"]:
    path = "/usr/bin/" + name
    with open(path, "rb") as file:
        size = os.fstat(file.fileno()).st_size
        address = lib.mmap(None, size, PROT_READ, MAP_PRIVATE, file.fileno(), 0)
        if address == c_void_p(-1).value:
            raise OSError(ctypes.get_errno(), path)
        try:
            pages = (c_ubyte * ((size + unit - 1) // unit))()
            if lib.mincore(address, size, pages) != 0:
                raise OSError(ctypes.get_errno(), path)
            result[path] = {"resident": sum(x & 1 for x in pages), "pages": len(pages)}
        finally:
            if lib.munmap(address, size) != 0:
                raise OSError(ctypes.get_errno(), path)
print(json.dumps({"pageBytes": unit, "files": result}))`;

export async function backupPages(page) {
	const reply = await page.evaluate(code => window.bunix.session.machine.exec({
		file: "/usr/bin/python3", args: ["-I", "-c", code], user: "root", timeout: 45000
	}), sample);
	if (reply.exitCode !== 0) throw Error("Could not sample the guest page cache: " + reply.stderr);
	return JSON.parse(reply.stdout.trim());
}
