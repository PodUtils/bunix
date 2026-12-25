// SPDX-License-Identifier: 0BSD
// The kernel's worker: a Vm behind messages. The page ends it to give the
// guest's memory back. vm-worker.ts is the entry with the parts of this
// directory; another entry calls serveVm() with its own parts.

import { CodedError, faultOf, SDK_STOPPED, type Fault } from "./codes.ts";
import { FAILED, OLDER, PROTOCOL, SAVED, WRITTEN } from "./protocol.ts";
import { b64, ResumeError, Vm, type FreezeOptions, type VmConfig, type VmHooks, type WakeReason } from "./vm.ts";

/** A program of the guest, as the SDK's exec() takes it. */
export interface Program {
	file: string;
	args?: string[];
	user?: string;
	/** ms */
	timeout?: number;
	/** The page itself asks how the guest is. It is no use of the machine (Vm.use), and its result is worth no save. */
	look?: boolean;
}

export interface WorkerHooks extends VmHooks {
	/** An operation that this file does not know (Machine.ask). */
	call?(vm: Vm, op: string, arg: unknown): Promise<unknown>;
	/** Those of them that only look. */
	looks?: readonly string[];
	/** Those of them that change a disk beside the guest. A save before their end would not fit that disk. */
	changes?: readonly string[];
}

export type ToVm =
	/** `renews`: the page is in use, and only its worker is a new one. `closing`: 1 while the page ends, also when its thread stands still. */
	| { t: "boot"; protocol: number; cfg: VmConfig; port: MessagePort | null; renews?: boolean; closing?: Int32Array | null }
	| { t: "write"; data: Uint8Array }
	| { t: "resize"; cols: number; rows: number }
	| { t: "call"; id: number; op: string; arg?: unknown }
	| { t: "cancel" }
	/** Input waits on the page for a guest that is about to leave the memory. */
	| { t: "need" }
	/** The page ends: save now, and put an End in `done`. No other answer comes, and the guest stands still. */
	/** `asks`: the browser can ask the user if the page can go. It does so only for somebody who has clicked or typed. */
	| { t: "save-now"; done: Int32Array; page: PageNote; asks?: boolean }
	/** The page did not end: the guest goes on. */
	| { t: "go-on" }
	/** The user uses the machine now (Vm.use). */
	| { t: "use" };

/** What a save keeps for the page: its text, and how many bytes of the console it had then. */
export interface PageNote {
	text: string;
	seen: number;
}

export type FromVm =
	| { t: "out"; data: Uint8Array }
	| { t: "log"; msg: string }
	| { t: "boot"; ok: true; report: Vm["report"] }
	| { t: "boot"; ok: false; resume: boolean; error: Fault }
	/** A parked guest goes on by itself. */
	| { t: "woke"; why: WakeReason }
	/** The program of the guest answers, or it does not start. */
	| { t: "user"; error?: Fault }
	/** From a hook, for the page's own code. */
	| { t: "note"; note: unknown }
	/** `saved`: the end that release() asked for. */
	| { t: "exit"; code: number; reason: string; kind: string; saved: boolean }
	| { t: "reply"; id: number; value?: unknown; error?: Fault };

const scope = globalThis as unknown as {
	postMessage(m: FromVm, transfer?: Transferable[]): void;
	onmessage: ((e: MessageEvent<ToVm>) => void) | null;
};
/** Bytes of the console that a save can have after the text of the page. */
const TAIL = 65536;
/** A guest that read from the network in this time still loads (ms). */
const LOADS_MS = 30_000;
/**
 * Whether the first writes of a guest that came back wait (disk/src/hold.ts). Off: a program that somebody left running, and that flushes what it
 * writes, stood still for 2.5 s after each return. On, a page that ends in that time loses nothing. A new worker of a page that ends now always waits:
 * nobody is there to feel it.
 */
export const RETURN_WAITS = false;
/** They wait at most so long (ms). The first save after a return comes before that, if nobody types. */
const HOLD_MS = 3000;
/** A PC that needed longer than this for the start (ms) also needs too long for a whole save while the page ends. */
const QUICK_MS = 1000;
/** These change nothing in the guest. */
const LOOKS = ["stats", "fetch-rest", "retry", "trace", "packs"];
const post = (m: FromVm, transfer: Transferable[] = []) => scope.postMessage(m, transfer);

/** Tell the page something that is not in FromVm. */
export const note = (n: unknown): void => post({ t: "note", note: n });

/** Take the orders of the page. A worker calls it once. */
export function serveVm(hooks: WorkerHooks = {}): void {
	let vm: Vm | null = null;
	let cancel = new AbortController();
	/** The newest output of the console, and the count of all bytes. The page can be some lines behind when it is saved. */
	let tail = new Uint8Array(0), sent = 0;
	const keepTail = (b: Uint8Array) => {
		const all = new Uint8Array(tail.length + b.length);
		all.set(tail);
		all.set(b, tail.length);
		tail = all.subarray(Math.max(0, all.length - TAIL));
		sent += b.length;
	};
	const pageState = (n?: PageNote) => (n ? () => ({ text: n.text, tail: b64(tail.subarray(Math.max(0, tail.length - Math.max(0, sent - n.seen)))) }) : undefined);
	/** The page ends, and it has the answer that the machine is saved: the guest stands still until "go-on". */
	let ending = false;
	/** The guest stood not still before that. */
	let forEnd = false;
	/** The page goes on, but its save still runs. `late`: input came after that, so the save does not have it. */
	let staying = false, late = false;
	/** Identity of the current close or cancellation. */
	let endWanted = {};
	/** The check of the file and the end of the guest, when a release is on its way. */
	let releasing: Promise<unknown> | null = null;
	/** Orders that change a disk now (WorkerHooks.changes). */
	const changing = new Set<Promise<unknown>>();
	/** Somebody used the machine before it was there. */
	let used = false;
	/** The page was in use before this worker. */
	let renewed = false;
	/** Orders wait here while the page ends: what they did would be in no save. */
	let going: PromiseWithResolvers<void> | null = null;
	/** The save of the guest that stands still did not pass its check. */
	let refused = false;
	/** The save that runs now, or the start: a page can end in that moment too. */
	let saving: Promise<unknown> = Promise.resolve();
	const freeze = ({ page, ...o }: Omit<FreezeOptions, "page"> & { page?: PageNote } = {}) => {
		cancel = new AbortController();
		const p = vm!.freeze(cancel.signal, { ...o, page: pageState(page) });
		saving = p.catch(() => {});
		return p;
	};

	async function boot({ cfg, port, renews = false, closing }: ToVm & { t: "boot" }): Promise<void> {
		renewed = renews;
		const started = Promise.withResolvers<void>();
		saving = started.promise;
		try {
			vm = await Vm.start(cfg, port, (msg) => post({ t: "log", msg }), (b) => {
				const data = b.slice();
				keepTail(data);
				post({ t: "out", data }, [data.buffer]);
			// After a return, what the guest writes by itself waits for its first use.
			}, { holds: () => RETURN_WAITS || renews, ...hooks });
			// A page that only renews its worker has users who wait for their programs. So there it goes on waiting only when the page ends in this
			// moment. The order for that can still be on its way, because the thread that sends it stands still.
			if (used || renews && !(closing && Atomics.load(closing, 0) === 1)) vm.use();
		} catch (e) {
			return post({ t: "boot", ok: false, resume: e instanceof ResumeError, error: faultOf(e) });
		} finally {
			started.resolve();
		}
		vm.onWake = (why) => post({ t: "woke", why });
		post({ t: "boot", ok: true, report: vm.report });
		setTimeout(() => vm?.use(), HOLD_MS);
		void vm.kernel.exited.then((x) => {
			const saved = x.reason === SDK_STOPPED;
			if (!saved) vm!.close();
			post({ t: "exit", code: x.code, reason: x.reason, kind: x.kind, saved });
		});
		for (;;) try {
			await vm.startAgent();
			return post({ t: "user" });
		} catch (e) {
			// A guest that still loads its programs from the network is late, and not broken.
			const { image } = vm;
			if (!image || image.closed || (!image.waiting && performance.now() - image.lastMiss > LOADS_MS)) return post({ t: "user", error: faultOf(e) });
			await image.pause(1000);
			if (image.closed) return;
		}
	}

	async function call(op: string, arg: unknown): Promise<unknown> {
		if (!vm) throw new CodedError("state", "the machine did not start");
		if (going && !["freeze", "thaw", "release", ...LOOKS, ...hooks.looks ?? []].includes(op)) await going.promise;
		switch (op) {
			case "stats": return vm.stats();
			case "freeze":
				if (ending) throw new CodedError("state", "the page ends");
				return freeze(arg as Parameters<typeof freeze>[0]);
			case "thaw":
				if (ending) throw new CodedError("state", "the page ends");
				return vm.thaw();
			case "release":
				if (ending) throw new CodedError("state", "the page ends");
				return releasing = vm.release().catch((e) => {
					refused = vm!.frozen;
					throw e;
				}).finally(() => (releasing = null));
			case "sync":
				vm.use();
				return vm.kernel.sync();
			case "fetch-rest": return vm.fetchRest();
			case "retry": return vm.images.forEach((im) => im.retry());
			case "trace": return vm.image?.trace;
			case "packs": return vm.kernel.addPacks(arg as WebAssembly.Module[]);
			case "exec": {
				const { kernel } = vm, p: Program = typeof arg === "string" ? { file: "/bin/sh", args: ["-c", arg] } : arg as Program;
				if (!p.look) vm.use();
				return vm.session(() => kernel.exec(p.file, p.args ?? [], { user: p.user ?? "root", timeout: p.timeout }));
			}
		}
		if (hooks.call) {
			if (!hooks.looks?.includes(op)) vm.use();
			const work = hooks.call(vm, op, arg);
			if (hooks.changes?.includes(op)) {
				const all = work.catch(() => {}).finally(() => changing.delete(all));
				changing.add(all);
			}
			return work;
		}
		throw new CodedError("protocol", `unknown call ${op}`);
	}

	scope.onmessage = ({ data: m }) => {
		switch (m.t) {
			case "boot":
				if (m.protocol !== PROTOCOL) return post({ t: "boot", ok: false, resume: false, error: { code: "protocol", detail: `the page speaks ${m.protocol}, this release ${PROTOCOL}` } });
				return void boot(m);
			case "write":
				vm?.use();
				late ||= staying;
				return vm?.kernel.write(m.data);
			case "use":
				used = true;
				return vm?.use();
			case "resize": return vm?.kernel.resize(m.cols, m.rows);
			case "need": return vm?.need();
			case "cancel": return cancel.abort(new CodedError("save-cancelled", "the page asked for the machine"));
			case "save-now": {
				const end = (n: number) => {
					Atomics.store(m.done, 0, n);
					Atomics.notify(m.done, 0);
				};
				const mine = endWanted = {};
				// From here on no new order begins, also while this waits for a save or for an order that runs.
				going ??= Promise.withResolvers<void>();
				const stop = () => (ending = vm!.ending = true);
				return void saving.then(async () => {
					if (!vm || mine !== endWanted) return end(FAILED);
					// The guest ends, and its save is good. Or the save is damaged: then the page must not hear that it is there.
					if (releasing) return await releasing.then(() => end(SAVED), () => end(FAILED));
					await Promise.all(changing);
					if (mine !== endWanted) return end(FAILED);
					if (late && forEnd && vm.frozen) vm.thaw();
					late = false;
					// The guest came back a moment ago, and nobody has used it. Its changes go on waiting, so the save that it came from stays good
					// whatever happens to the new one: a page that ends in the middle of this loses only what programs did by themselves since then.
					// On a quick PC a whole save is there before the browser would ask, so then nothing waits and nobody is asked.
					const old = !vm.frozen && vm.untouched && !(m.asks && vm.report.ms < QUICK_MS);
					if (old) stop();
					// Always a new save, and the guest stands still after it: what it did after an older one would be lost.
					if (!vm.frozen) {
						refused = false;
						try {
							await freeze({ page: m.page, quick: true, held: old });
						} catch (e) {
							// One of its changes waits, so it cannot stand still.
							if (old) return end(await vm.fromGood() && mine === endWanted ? OLDER : FAILED);
							throw e;
						}
						forEnd = true;
						// It is in the file, and the next visit checks it. What follows is the proof.
						if (mine === endWanted) Atomics.store(m.done, 0, WRITTEN);
					} else if (refused) return end(FAILED);
					if (mine !== endWanted) return end(FAILED);
					// A parked guest does not wake while the page ends.
					stop();
					await vm.prove();
					end(mine === endWanted && vm.frozen ? SAVED : FAILED);
				}).catch(() => end(FAILED));
			}
			// Only the stop for the end of the page: sleep and a hand-over have their own.
			case "go-on": {
				const mine = endWanted = {};
				ending = false; staying = true;
				// The save of this close can wait for a program that waits for the disk. So the changes stop waiting now, and not after the save.
				if (vm && !vm.frozen) {
					vm.ending = false;
					if (going) vm.use();
				}
				return void saving.then(() => {
					staying = false;
					// The page ends again, and the guest stands still for that.
					if (mine !== endWanted) return;
					ending = false;
					if (vm) vm.ending = false;
					if (forEnd && vm?.frozen) vm.thaw();
					forEnd = false;
					if (renewed) vm?.use();
					going?.resolve();
					going = null;
				});
			}
			case "call":
				call(m.op, m.arg).then((value) => post({ t: "reply", id: m.id, value }), (e) => post({ t: "reply", id: m.id, error: faultOf(e) }));
		}
	};
}
