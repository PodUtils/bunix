// SPDX-License-Identifier: 0BSD
// Stop one storage operation of the first save in this worker.
import { SnapFile } from "../../src/snapfile.ts";
import { DATA } from "../../src/snaphead.ts";
import "../../../app/src/vm-worker.ts";

const phase = new URL(location.href).searchParams.get("phase");
let first = true, saving = false, reached = false;
function stop(step: string) {
	if (!saving || reached || step !== phase) return;
	reached = true;
	const request = new XMLHttpRequest();
	request.open("GET", "/tools/pair-stop/" + step, false);
	request.send();
}

const open = SnapFile.open;
SnapFile.open = (dir, codec, wait) => open.call(SnapFile, {
	...dir,
	async open(...args) {
		const f = await dir.open(...args);
		let last: "head" | "body" | undefined;
		return {
			read: f.read.bind(f), close: f.close.bind(f),
			getSize: f.getSize.bind(f), truncate: f.truncate.bind(f),
			write(bytes, opts) {
				// A cleared slot has zero magic. It does not publish a pair.
				last = opts.at >= DATA ? "body" : bytes[0] === 0x42 ? "head" : undefined;
				if (last) stop(last + "-write");
				return f.write(bytes, opts);
			},
			flush() {
				if (last) stop(last + "-flush");
				f.flush();
				if (last === "head") stop("published");
				last = undefined;
			},
		};
	},
}, codec, wait);

const save = SnapFile.prototype.save;
SnapFile.prototype.save = async function (...args) {
	saving = first;
	first = false;
	try {
		stop("sealed");
		return await save.apply(this, args);
	} finally {
		saving = false;
	}
};
