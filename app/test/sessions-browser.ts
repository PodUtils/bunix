// SPDX-License-Identifier: 0BSD
// The browser for sessions.ts, in one thread with a clock of its own: Web
// Locks, a tab, the storage of a machine.

import { AsyncLocalStorage } from "node:async_hooks";
import { CodedError } from "../../mem/src/codes.ts";
import { Claim } from "../src/claim.ts";
import { lockName, Machines } from "../src/machines.ts";
import { Session } from "../src/session.ts";
import { Guest } from "./sessions-guest.ts";
import { FakeHost, release } from "./unit/fakes.ts";

export type Difference = { where: string; expected: unknown; actual: unknown };
export type Result = { seed: number; steps: string[]; firstDifference: Difference };
export type Job = { at: number; seq: number; run: () => void };
export const plant = Number(process.env.PLANT ?? 0);
export const primary = "1".padStart(32, "0");
export const owner = new AsyncLocalStorage<Tab>();
export const errorText = (e: unknown) => e instanceof Error ? `${e.name}: ${e.message}` : String(e);
export const interrupted = () => new CodedError("guest-ended", "interrupted");
export const missing = (p: string) => new DOMException(p, "NotFoundError");
export class Clock {
	now = 0;
	private serial = 0;
	private jobs = new Map<number, Job>();

	later(ms: number, fn: () => void, tab = owner.getStore()) {
		const seq = ++this.serial;
		const run = () => {
			if (tab?.frozen && !tab.cut) tab.mail.push(() => owner.run(tab, fn));
			else if (tab) owner.run(tab, fn);
			else owner.exit(fn);
		};
		this.jobs.set(seq, { at: this.now + ms, seq, run });
		return seq;
	}
	cancel(id: number) { this.jobs.delete(id); }
	async delay(ms: number) {
		await new Promise<void>(resolve => this.later(ms, resolve));
	}
	one() {
		let first: Job | undefined;
		for (const j of this.jobs.values()) {
			if (!first || j.at < first.at || (j.at === first.at && j.seq < first.seq)) first = j;
		}
		if (!first) return false;
		this.jobs.delete(first.seq);
		this.now = first.at;
		first.run();
		return true;
	}
}

export class Host extends FakeHost {
	timers = new Set<{ period: number; due: number; fn: () => void }>();
	elapsed = 0;
	override every(period: number, fn: () => void) {
		const t = { period, due: this.elapsed + period, fn };
		this.timers.add(t);
		return () => { this.timers.delete(t); };
	}
	tick(ms: number) {
		this.elapsed += ms;
		this.time += ms;
		for (const t of [...this.timers]) if (t.due <= this.elapsed) {
			t.due = this.elapsed + t.period;
			t.fn();
		}
	}
}

export type Request = {
	tab?: Tab;
	callback: (lock: object | null) => unknown;
	resolve: (x: unknown) => void;
	reject: (e: unknown) => void;
	shared: boolean;
};

/** The rules of Web Locks: shared and exclusive, a queue in order, ifAvailable, steal, signal. */
export class Locks {
	all = new Map<string, Request[]>();
	queue = new Map<string, Request[]>();
	doubleGrant = false;
	leak = false;

	/** The exclusive holder of each name, or the first one that shares it. */
	get held() { return new Map([...this.all].filter(([, l]) => l.length).map(([n, l]) => [n, l[0]!] as const)); }
	/** A tab sees itself as "me". */
	query = async () => ({
		held: [...this.all].flatMap(([name, l]) => l.map((r) => ({ name, mode: r.shared ? "shared" : "exclusive", clientId: r.tab === owner.getStore() ? "me" : `tab ${r.tab?.n}` }))),
		pending: [],
	});
	#free(name: string, r: Request) { return (this.all.get(name) ?? []).every((x) => x.shared && r.shared); }

	request = (name: string, options: LockOptions | Request["callback"], cb?: Request["callback"]) => {
		const o = typeof options === "function" ? {} : options;
		const callback = typeof options === "function" ? options : cb!;
		return new Promise<unknown>((resolve, reject) => {
			const r: Request = { tab: owner.getStore(), callback, resolve, reject, shared: o.mode === "shared" };
			const q = this.queue.get(name) ?? [];
			this.queue.set(name, q);
			if (o.signal?.aborted) return reject(o.signal.reason);
			if (o.steal) {
				const old = this.all.get(name) ?? [];
				this.all.set(name, []);
				for (const x of old) x.reject(new DOMException("stolen", "AbortError"));
				q.unshift(r);
				return this.grant(name);
			}
			if (o.ifAvailable && (q.length || !this.#free(name, r))) {
				if (!this.doubleGrant) return resolve(callback(null));
				this.all.set(name, []);
			}
			q.push(r);
			o.signal?.addEventListener("abort", () => {
				const i = q.indexOf(r);
				if (i >= 0) {
					q.splice(i, 1);
					reject(o.signal!.reason);
					this.grant(name);
				}
			}, { once: true });
			this.grant(name);
		});
	};
	grant(name: string) {
		const q = this.queue.get(name) ?? [];
		while (q.length && this.#free(name, q[0]!)) {
			const r = q.shift()!, l = this.all.get(name) ?? [];
			this.all.set(name, [...l, r]);
			const run = async () => {
				try { r.resolve(await r.callback({ name, mode: r.shared ? "shared" : "exclusive" })); }
				catch (e) { r.reject(e); }
				finally {
					const now = this.all.get(name) ?? [];
					if (now.includes(r) && !(this.leak && name === lockName(primary))) {
						this.all.set(name, now.filter((x) => x !== r));
						this.grant(name);
					}
				}
			};
			if (r.tab) owner.run(r.tab, run);
			else owner.exit(run);
		}
	}
}

export type Snapshot = { mem: number; disk: number; kernel: string };
export type Media = { disk: number; snap: Snapshot | null };
export type Book = {
	exists: boolean; erased: boolean; disk: number;
	committed: Snapshot | null; reported: Snapshot | null;
};
export type Tab = {
	n: number; id: string; cut: boolean; ended: boolean; frozen: boolean;
	mail: (() => void)[]; host: Host; claim?: Claim; session?: Session; ending?: Promise<void>; gone?: boolean;
	vm?: Guest; files: Machines; warnings: number; leaving: boolean;
};
export type Data = Awaited<ReturnType<typeof release>>;
