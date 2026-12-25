// SPDX-License-Identifier: 0BSD
// Record request offsets and sizes on the returning test guest.
import { SegDevice } from "../../../disk/src/device.ts";
import { sizeOf } from "../../../disk/src/views.ts";
import { Vm } from "../../src/vm.ts";

export function traceReturnWrites() {
	const device = SegDevice.prototype;
	const counts = { beforeRunning: 0, first200ms: 0, later: 0 };
	const flushes = { submitted: 0, completed: 0, submittedDuringResume: 0, completedDuringResume: 0 };
	const calls = { resume: 0, checkpoint: 0, freeze: 0, snapshot: 0 };
	const completed = { beforeFreeze: 0, preparing: 0, afterSnapshotRequest: 0 };
	const rows: { at: number; op: string; off: number; bytes: number; held: boolean; resumeHook: boolean; doneAt?: number }[] = [];
	let runningAt: number | undefined, duringResume = 0;
	const record = (d: SegDevice, op: string, off: number, bytes: number, submit: () => void | Promise<void>) => {
		const at = performance.now();
		if (runningAt === undefined) counts.beforeRunning++;
		else if (at - runningAt < 200) counts.first200ms++;
		else counts.later++;
		const flush = op === "flush";
		if (flush) {
			flushes.submitted++;
			if (duringResume) flushes.submittedDuringResume++;
		}
		// Bound the detail in the HTTP header. Count every flush, including later ones.
		const detail = rows.length < 24;
		if (!detail && !flush) return submit();
		const row: (typeof rows)[number] = { at, op, off, bytes, held: d.hold.on, resumeHook: duringResume > 0 };
		if (detail) rows.push(row);
		const result = submit();
		const done = () => {
			row.doneAt = performance.now();
			if (flush) {
				flushes.completed++;
				if (calls.snapshot) completed.afterSnapshotRequest++;
				else if (calls.freeze) completed.preparing++;
				else completed.beforeFreeze++;
				if (duringResume) flushes.completedDuringResume++;
			}
		};
		if (result) void result.then(done, () => {});
		else done();
		return result;
	};
	const { write, flush, discard, writeZeroes } = device;
	device.write = function (off, views) {
		return record(this, "write", off, sizeOf(views), () => write.call(this, off, views));
	};
	device.flush = function () {
		return record(this, "flush", 0, 0, () => flush.call(this));
	};
	device.discard = function (off, len) {
		return record(this, "discard", off, len, () => discard.call(this, off, len));
	};
	device.writeZeroes = function (off, len) {
		return record(this, "zero", off, len, () => writeZeroes.call(this, off, len));
	};
	const start = Vm.start;
	Vm.start = async (...args) => {
		const vm = await start.apply(Vm, args);
		runningAt = performance.now();
		vm.freeze = new Proxy(vm.freeze, {
			apply(fn, self, args) {
				calls.freeze++;
				return Reflect.apply(fn, self, args);
			},
		});
		vm.kernel.snapshot = new Proxy(vm.kernel.snapshot, {
			apply(fn, self, args) {
				calls.snapshot++;
				return Reflect.apply(fn, self, args);
			},
		});
		vm.kernel.exec = new Proxy(vm.kernel.exec, {
			apply(fn, self, params) {
				const op = params[1]?.at(-1);
				if (op === "checkpoint") calls.checkpoint++;
				if (op !== "resume") return Reflect.apply(fn, self, params);
				calls.resume++;
				duringResume++;
				try {
					return Promise.resolve(Reflect.apply(fn, self, params)).finally(() => duringResume--);
				} catch (error) {
					duringResume--;
					throw error;
				}
			},
		});
		return vm;
	};
	return () => ({
		windowMs: runningAt === undefined ? null : Math.round(performance.now() - runningAt),
		counts, calls, flushes, completed, firstRequests: rows.map(({ at, doneAt, ...r }) => ({
			msFromRunning: runningAt === undefined ? null : Math.round(at - runningAt),
			completedAfterMs: doneAt === undefined ? null : Math.round(doneAt - at), ...r,
		})),
	});
}
