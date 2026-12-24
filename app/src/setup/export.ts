// SPDX-License-Identifier: 0BSD
// Save a recipe from the running machine. A machine created from a disk
// copy may have no recipe. Only include settings the record actually knows.

import { CodedError } from "../../../mem/src/codes.ts";
import type { App } from "../main.ts";
import { SetupOps } from "./guest.ts";
import { hostName } from "./recipe.ts";
import { FILE_BYTES, setupFile } from "./setup-file.ts";

export async function exportSetup(app: App): Promise<void> {
	const { session, claim } = app, machine = session?.machine;
	if (!session || !machine || session.state !== "running" || !claim?.held) throw new CodedError("state", "open this Linux before saving its setup file");
	const ops = new SetupOps(session.system.agent, () => machine);
	const manual = await ops.manual();
	if (app.session !== session || session.machine !== machine || app.claim !== claim || !claim.held) throw new CodedError("state", "the machine moved while reading its packages");
	const r = session.record, features = r.features ?? [];
	const file = r.recipe ? setupFile(r.recipe, features, manual ?? []) : {
		bunix: 1, system: r.system, features,
		settings: { title: r.title, memoryMiB: r.memoryMiB, diskGiB: r.diskGiB },
		packages: manual ?? [], commands: [],
	};
	const encode = (indent?: string) => new Blob([JSON.stringify(file, null, indent), "\n"], { type: "application/json;charset=utf-8" });
	let blob = encode("\t");
	if (blob.size > FILE_BYTES) blob = encode();
	if (blob.size > FILE_BYTES) throw new Error("The setup file exceeds 1 MiB.");
	const url = URL.createObjectURL(blob), a = document.createElement("a");
	try {
		a.href = url;
		a.download = `${hostName(r.title || r.name || r.system)}.bunix.json`;
		a.click();
	} finally {
		// Let the browser take the bytes before releasing the URL.
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	}
}
