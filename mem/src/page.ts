// SPDX-License-Identifier: 0BSD
// The test page: the machine's options come from the address, and the test
// program drives window.machine.

import { Machine, type MachineOptions } from "./machine.ts";
import { SavePlan } from "./plan.ts";

const q = new URLSearchParams(location.search);
const num = (k: string, d: number) => Number(q.get(k) ?? d);
const el = (id: string) => document.getElementById(id)!;
const w = window as unknown as { machine?: Machine; text: string; events: unknown[]; failed?: string; start: (o?: Partial<MachineOptions>) => Promise<Machine> };
w.text = "";
w.events = [];
const dec = new TextDecoder();

const options = (): MachineOptions => ({
	kernelId: q.get("kernel") ?? "test",
	abi: q.get("abi") ?? "test",
	agent: { file: "/usr/lib/podos/guest", args: ["serve"] },
	dir: "bunix/machine",
	image: { url: image, sha256: image, size, dir: "bunix/image", ramMiB: num("ram", 16) },
	data: { name: "bunix-data", sizeMiB: num("disk", 2048) },
	boot: {
		memoryMiB: num("mem", 512), cpus: num("cpus", 1), codeCacheMiB: num("code", 9),
		...(q.has("zram") ? { zram: q.get("zram") === "1" ? true : num("zram", 0) || false } : {}),
		...(q.has("zswap") ? { zswap: q.get("zswap") === "1" ? true : num("zswap", 0) || false } : {}),
	},
	wisp: q.get("wisp") ?? undefined,
	netWorker: q.get("net") ?? undefined,
	guestCacheMiB: num("gcache", 0),
	policy: q.has("policy") ? { whenHidden: q.get("policy") as "compact" } : false,
});

// The first events come before open() resolves, so the page listens on the class.
const send = Machine.prototype.dispatchEvent;
Machine.prototype.dispatchEvent = function (this: Machine, e: Event): boolean {
	const d = (e as CustomEvent).detail;
	w.machine ??= this;
	if (e.type === "output") {
		w.text = (w.text + dec.decode(d as Uint8Array, { stream: true })).slice(-200_000);
		el("out").textContent = w.text.slice(-8000);
	} else if (e.type === "stats") el("stats").textContent = JSON.stringify(d, null, 1);
	else {
		w.events.push([e.type, Math.round(performance.now()), d]);
		el("state").textContent = `${e.type}: ${JSON.stringify(d)}`;
	}
	return send.call(this, e);
};
el("in").addEventListener("keydown", (e) => {
	if (e.key !== "Enter") return;
	const i = e.target as HTMLInputElement;
	w.machine?.write(`${i.value}\n`);
	i.value = "";
});
/** This page has no list of releases: the address is the name of the image, and the server says its size. */
const image = new URL(q.get("image") ?? "img/web-arm64.erofs", location.href).href;
let size = Number(localStorage.getItem(image));
/** Save the machine as a product does: the plan says when. `nojobs`: for an image that cannot name its jobs. */
async function follow(m: Machine): Promise<void> {
	const plan = new SavePlan(), noJobs = q.has("nojobs");
	for (; ; await new Promise((r) => setTimeout(r, 250))) {
		if (m.state !== "running") continue;
		const step = plan.next({ now: Date.now(), hiddenSince: 0, typedAt: 0, stats: { ...await m.refresh(), ...(noJobs ? { jobs: [] } : {}) } });
		if (!step || m.state !== "running") continue;
		const act = {
			renew: () => m.compact().then((c) => c.freeze), sleep: () => m.suspend(), park: () => m.park({ noJobs }),
			keep: () => m.freeze().then(async (r) => (await m.resume(), r)),
		};
		await act[step]()
			.then((r) => plan.wrote(r?.bytes ?? 0), (e: Error) => (plan.wrote(null), w.events.push(["plan", Math.round(performance.now()), `${step}: ${e.message}`])));
	}
}
w.start = async (o = {}) => {
	size ||= Number((await fetch(image, { method: "HEAD" })).headers.get("content-length"));
	localStorage.setItem(image, String(size));
	const m = w.machine = await Machine.open({ ...options(), ...o });
	if (q.has("background")) {
		// Filling the image cache does not require the guest helper.
		void m.ready.catch(() => {}).then(() => m.fetchRest()).catch((e) => (w.failed = String(e)));
	}
	return m;
};
if (!q.has("manual")) w.start().then((m) => { if (q.has("plan")) void follow(m); }).catch((e) => (w.failed = String(e)));
