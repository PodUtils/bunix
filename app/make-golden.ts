// SPDX-License-Identifier: 0BSD
// Make the golden machine: start the machine of the site once in a real
// browser, remove its identity (web/image, `web-snapshot golden`), save it,
// and put its memory and its disk into one file. build.sh calls this.
//
// It does this two times. The first golden machine starts as a user starts
// it, and the guest then says which pages of which files that needed. The
// second one has these pages in its memory. So a first visit gets them in the
// one download, compressed, and not in many reads of the image, which bring
// four times as much.

import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { constants, gzipSync } from "node:zlib";
import type { GoldenHead } from "./src/golden.ts";
import type { Site } from "./src/site.ts";
import { Chrome, need, sleep } from "./test/chrome.ts";
import { PROMPT, Tab, TestSite } from "./test/site.ts";

const work = need("WORK"), dir = join(work, "golden");
process.env.TEST_WORK ??= work;

/** Prints "FILE FIRST COUNT" for each run of pages in the page cache, for the files that a start can need. */
const CACHED = `import ctypes, mmap, os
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
            if "python" in f or "libffi" in f or os.path.islink(p) or not os.path.isfile(p) or any(c in p for c in " '\\n"): continue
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
`;

class Maker {
	readonly s = new TestSite({
		first: (req, res, path) => {
			if (path === "/tools/golden-worker.js") {
				res.writeHead(200, { "content-type": "text/javascript", "cross-origin-embedder-policy": "require-corp", "cross-origin-resource-policy": "same-origin" });
				return !!res.end(readFileSync(join(work, "tools/golden-worker.js")));
			}
			const m = /^\/put\/(disk|memory|head)$/.exec(path);
			if (!m || req.method !== "POST") return false;
			const parts: Buffer[] = [];
			req.on("data", (b: Buffer) => parts.push(b)).on("end", () => {
				appendFileSync(join(dir, m[1]!), Buffer.concat(parts));
				res.writeHead(200).end();
			});
			return true;
		},
	});

	/** Start the machine in a new browser, and do something with it. */
	async #with<T>(hooks: object, fn: (t: Tab) => Promise<T>): Promise<T> {
		const profile = join(work, "golden-profile");
		rmSync(profile, { recursive: true, force: true });
		await this.s.start();
		const b = await Chrome.launch(profile);
		try {
			const t = await Tab.open(b, this.s, `globalThis.bunixTest = ${JSON.stringify(hooks)}`);
			await t.waitView("front");
			await t.p.click("#start");
			await t.waitRunning(300_000);
			await t.waitText(PROMPT, 300_000);
			return await fn(t);
		} catch (e) {
			console.error(b.console.slice(-20).join("\n"));
			throw e;
		} finally {
			await b.close();
			await this.s.stop();
		}
	}

	/** The pages that a first visit reads from its click to the prompt, and the bytes of the image that they cost. */
	trial(): Promise<{ list: string[]; bytes: number }> {
		this.s.forget();
		return this.#with({ session: { background: false }, machine: { policy: false } }, async (t) => {
			// The network and the services that a login starts.
			await sleep(4000);
			const bytes = [...this.s.sent].filter(([p]) => p.startsWith("/i/")).reduce((n, [, b]) => n + b, 0);
			const list = (await t.must(`python3 -I - <<'E'\n${CACHED}E`, "root", 600_000)).split("\n").filter(Boolean);
			return { list, bytes };
		});
	}

	/** Make golden.bin. `warm` are the pages to have in memory. */
	async make(warm: string[]): Promise<void> {
		rmSync(dir, { recursive: true, force: true });
		mkdirSync(dir, { recursive: true });
		await this.#with({ session: { cold: true, background: false }, machine: { policy: false } }, async (t) => {
			const state = await t.must("systemctl is-system-running --wait || systemctl --failed --no-legend");
			if (state !== "running") throw new Error(`the system is not running: ${state}`);
			// A start that ends before the copy has its new identity is a cold boot from this disk. The unit web-identity must then name it.
			await t.must("sync; fstrim /data || true; /usr/lib/podos/web-snapshot golden && rm -f /var/lib/podos/named && sync");
			// The shell of the base initramfs: it is in RAM, so it adds nothing to the page cache.
			const reads = warm.map((l) => l.split(" ")).map(([f, s, n]) => `dd if=${f} of=/dev/null bs=4096 skip=${s} count=${n} 2>/dev/null`).join("\n");
			await t.must(`ra=/sys/block/wda/queue/read_ahead_kb; old=$(cat $ra); echo 0 >$ra; sync; echo 3 >/proc/sys/vm/drop_caches
				/run/kw-lower/bin/busybox sh <<'E'\n${reads}\nE\necho $old >$ra`, "root", 600_000);
			await t.p.evaluate("bunix.session.machine.freeze({ keepCaches: true }).then(() => bunix.session.machine.release()).then(() => bunix.session.end())");
			const ok = await t.p.evaluate(async (base) => {
				const codec = await (await fetch(new URL("codec.wasm", base))).arrayBuffer(), w = new Worker("/tools/golden-worker.js", { type: "module" });
				return new Promise<string>((resolve) => {
					w.onmessage = (e) => resolve(e.data as string);
					w.onerror = (e) => resolve(e.message);
					w.postMessage({ codec, to: `${location.origin}/put` });
				});
			}, `${this.s.url}p/${this.site.build}/`);
			if (ok !== "ok") throw new Error(ok);
		});
		this.#join();
	}

	get site(): Site {
		return JSON.parse(readFileSync(join(need("OUT"), "site.json"), "utf8")) as Site;
	}

	#join(): void {
		const head = JSON.parse(readFileSync(join(dir, "head"), "utf8")) as GoldenHead, { site } = this;
		if (statSync(join(dir, "disk")).size !== head.disk.bytes) throw new Error("the disk is not complete");
		const raw = readFileSync(join(dir, "memory")), packed = gzipSync(raw, { level: constants.Z_BEST_COMPRESSION });
		const json = Buffer.from(JSON.stringify(head)), first = Buffer.alloc(12);
		first.write("BXGOLD2\n", "latin1");
		first.writeUInt32LE(json.length, 8);
		writeFileSync(join(dir, "golden.bin"), Buffer.concat([first, json, readFileSync(join(dir, "disk")), packed]));
		writeFileSync(join(dir, "golden.json"), JSON.stringify({ kernelId: head.meta.kernelId, image: site.image.sha256, memoryMiB: site.memoryMiB, disk: head.disk.bytes }));
		for (const f of ["disk", "memory", "head"]) rmSync(join(dir, f));
		const mb = (n: number) => `${(n / 1e6).toFixed(1)} MB`;
		console.log(`make-golden: memory ${mb(raw.length)}, packed ${mb(packed.length)}, disk ${mb(head.disk.bytes)}`);
	}
}

const m = new Maker(), site = () => execFileSync(process.execPath, [join(import.meta.dirname, "pack.ts")], { stdio: "inherit" });
await m.make([]);
site();
const { list, bytes } = await m.trial();
console.log(`make-golden: a start reads ${(bytes / 1e6).toFixed(1)} MB of the image for ${list.reduce((n, l) => n + Number(l.split(" ")[2]), 0) * 4096 / 1e6} MB in ${new Set(list.map((l) => l.split(" ")[0])).size} files`);
await m.make(list);
site();
const after = await m.trial();
const j = join(dir, "golden.json");
writeFileSync(j, JSON.stringify({ ...JSON.parse(readFileSync(j, "utf8")), needs: after.bytes }));
console.log(`make-golden: now it reads ${(after.bytes / 1e6).toFixed(1)} MB of the image`);
