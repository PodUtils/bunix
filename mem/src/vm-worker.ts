// SPDX-License-Identifier: 0BSD
// The kernel's worker: a Vm behind messages. The page ends it to give the
// guest's memory back.

import { ResumeError, Vm, type VmConfig } from "./vm.ts";

export type ToVm =
	| { t: "boot"; cfg: VmConfig; port: MessagePort | null }
	| { t: "write"; data: Uint8Array }
	| { t: "resize"; cols: number; rows: number }
	| { t: "call"; id: number; op: "freeze" | "thaw" | "release" | "stats" | "sync" | "exec"; arg?: unknown }
	| { t: "cancel" };

export type FromVm =
	| { t: "out"; data: Uint8Array }
	| { t: "log"; msg: string }
	| { t: "boot"; ok: true; report: Vm["report"] }
	| { t: "boot"; ok: false; resume: boolean; error: string }
	| { t: "user" }
	| { t: "exit"; code: number; reason: string; kind: string }
	| { t: "reply"; id: number; value?: unknown; error?: string };

const scope = globalThis as unknown as {
	postMessage(m: FromVm, transfer?: Transferable[]): void;
	onmessage: ((e: MessageEvent<ToVm>) => void) | null;
};
const post = (m: FromVm, transfer: Transferable[] = []) => scope.postMessage(m, transfer);
const text = (e: unknown) => (e instanceof Error ? e.message : String(e));

let vm: Vm | null = null;
let cancel = new AbortController();

async function boot(cfg: VmConfig, port: MessagePort | null): Promise<void> {
	try {
		vm = await Vm.start(cfg, port, (msg) => post({ t: "log", msg }), (b) => {
			const data = b.slice();
			post({ t: "out", data }, [data.buffer]);
		});
	} catch (e) {
		return post({ t: "boot", ok: false, resume: e instanceof ResumeError, error: text(e) });
	}
	post({ t: "boot", ok: true, report: vm.report });
	void vm.kernel.exited.then((x) => {
		if (x.reason !== "stopped after a snapshot") vm!.close();
		post({ t: "exit", code: x.code, reason: x.reason, kind: x.kind });
	});
	await vm.startAgent().then(() => post({ t: "user" }), (e) => post({ t: "log", msg: `guest agent: ${text(e)}` }));
}

async function call(op: string, arg: unknown): Promise<unknown> {
	if (!vm) throw new Error("the machine did not start");
	switch (op) {
		case "stats": return vm.stats();
		case "freeze":
			cancel = new AbortController();
			return vm.freeze(cancel.signal);
		case "thaw": return vm.thaw();
		case "release": return vm.release();
		case "sync": return vm.kernel.sync();
		case "exec": {
			vm.sessions++;
			try {
				return await vm.kernel.exec("/bin/sh", ["-c", String(arg)], { user: "root" });
			} finally {
				vm.sessions--;
			}
		}
	}
	throw new Error(`unknown call ${op}`);
}

scope.onmessage = ({ data: m }) => {
	switch (m.t) {
		case "boot": return void boot(m.cfg, m.port);
		case "write": return vm?.kernel.write(m.data);
		case "resize": return vm?.kernel.resize(m.cols, m.rows);
		case "cancel": return cancel.abort(new Error("the freeze was cancelled"));
		case "call":
			call(m.op, m.arg).then((value) => post({ t: "reply", id: m.id, value }), (e) => post({ t: "reply", id: m.id, error: text(e) }));
	}
};
