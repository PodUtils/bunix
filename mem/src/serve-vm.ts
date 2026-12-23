// SPDX-License-Identifier: 0BSD
// The kernel's worker: a Vm behind messages. The page ends it to give the
// guest's memory back. vm-worker.ts is the entry with the parts of this
// directory; another entry calls serveVm() with its own parts.

import { CodedError, faultOf, SDK_STOPPED, type Fault } from "./codes.ts";
import { PROTOCOL } from "./protocol.ts";
import { ResumeError, Vm, type VmConfig, type VmHooks } from "./vm.ts";

/** A program of the guest, as the SDK's exec() takes it. */
export interface Program {
	file: string;
	args?: string[];
	user?: string;
	/** ms */
	timeout?: number;
}

export interface WorkerHooks extends VmHooks {
	/** An operation that this file does not know (Machine.ask). */
	call?(vm: Vm, op: string, arg: unknown): Promise<unknown>;
}

export type ToVm =
	| { t: "boot"; protocol: number; cfg: VmConfig; port: MessagePort | null }
	| { t: "write"; data: Uint8Array }
	| { t: "resize"; cols: number; rows: number }
	| { t: "call"; id: number; op: string; arg?: unknown }
	| { t: "cancel" };

export type FromVm =
	| { t: "out"; data: Uint8Array }
	| { t: "log"; msg: string }
	| { t: "boot"; ok: true; report: Vm["report"] }
	| { t: "boot"; ok: false; resume: boolean; error: Fault }
	| { t: "user" }
	/** From a hook, for the page's own code. */
	| { t: "note"; note: unknown }
	/** `saved`: the end that release() asked for. */
	| { t: "exit"; code: number; reason: string; kind: string; saved: boolean }
	| { t: "reply"; id: number; value?: unknown; error?: Fault };

const scope = globalThis as unknown as {
	postMessage(m: FromVm, transfer?: Transferable[]): void;
	onmessage: ((e: MessageEvent<ToVm>) => void) | null;
};
const post = (m: FromVm, transfer: Transferable[] = []) => scope.postMessage(m, transfer);

/** Tell the page something that is not in FromVm. */
export const note = (n: unknown): void => post({ t: "note", note: n });

/** Take the orders of the page. A worker calls it once. */
export function serveVm(hooks: WorkerHooks = {}): void {
	let vm: Vm | null = null;
	let cancel = new AbortController();

	async function boot(cfg: VmConfig, port: MessagePort | null): Promise<void> {
		try {
			vm = await Vm.start(cfg, port, (msg) => post({ t: "log", msg }), (b) => {
				const data = b.slice();
				post({ t: "out", data }, [data.buffer]);
			}, hooks);
		} catch (e) {
			return post({ t: "boot", ok: false, resume: e instanceof ResumeError, error: faultOf(e) });
		}
		post({ t: "boot", ok: true, report: vm.report });
		void vm.kernel.exited.then((x) => {
			const saved = x.reason === SDK_STOPPED;
			if (!saved) vm!.close();
			post({ t: "exit", code: x.code, reason: x.reason, kind: x.kind, saved });
		});
		await vm.startAgent().then(() => post({ t: "user" }), (e) => post({ t: "log", msg: `guest agent: ${faultOf(e).detail}` }));
	}

	async function call(op: string, arg: unknown): Promise<unknown> {
		if (!vm) throw new CodedError("state", "the machine did not start");
		switch (op) {
			case "stats": return vm.stats();
			case "freeze":
				cancel = new AbortController();
				return vm.freeze(cancel.signal, (arg as { keepCaches?: boolean } | undefined)?.keepCaches);
			case "thaw": return vm.thaw();
			case "release": return vm.release();
			case "sync": return vm.kernel.sync();
			case "fetch-rest": return vm.fetchRest();
			case "trace": return vm.image?.trace;
			case "packs": return vm.kernel.addPacks(arg as WebAssembly.Module[]);
			case "exec": {
				const { kernel } = vm, p: Program = typeof arg === "string" ? { file: "/bin/sh", args: ["-c", arg] } : arg as Program;
				return vm.session(() => kernel.exec(p.file, p.args ?? [], { user: p.user ?? "root", timeout: p.timeout }));
			}
		}
		if (hooks.call) return hooks.call(vm, op, arg);
		throw new CodedError("protocol", `unknown call ${op}`);
	}

	scope.onmessage = ({ data: m }) => {
		switch (m.t) {
			case "boot":
				if (m.protocol !== PROTOCOL) return post({ t: "boot", ok: false, resume: false, error: { code: "protocol", detail: `the page speaks ${m.protocol}, this release ${PROTOCOL}` } });
				return void boot(m.cfg, m.port);
			case "write": return vm?.kernel.write(m.data);
			case "resize": return vm?.kernel.resize(m.cols, m.rows);
			case "cancel": return cancel.abort(new CodedError("save-cancelled", "the page asked for the machine"));
			case "call":
				call(m.op, m.arg).then((value) => post({ t: "reply", id: m.id, value }), (e) => post({ t: "reply", id: m.id, error: faultOf(e) }));
		}
	};
}
