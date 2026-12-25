// SPDX-License-Identifier: 0BSD
import type { App } from "./main.ts";
import { pickSaved } from "./user-files.ts";

export async function again(app: App): Promise<void> {
	const { claim } = app;
	if (!claim || app.record?.state !== "ready") return location.assign(app.page);
	if (app.storage.waiting.length) await app.storage.allow();
	if (app.claim === claim) await app.start();
}

export async function newPlace(app: App): Promise<void> {
	const { record, claim } = app;
	if (!record || !claim) return;
	const file = await pickSaved();
	if (!file || !("getFile" in file) || app.claim !== claim || app.record?.id !== record.id) return;
	await app.storage.setBase(record, file);
	if (app.claim === claim) await app.start();
}
