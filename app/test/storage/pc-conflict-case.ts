// SPDX-License-Identifier: 0BSD
import { PcFolder } from "../../src/pc-fs.ts";

type Mode = "rewrite" | "rename" | "partial";

export async function begin(dir: FileSystemDirectoryHandle, mode: Mode): Promise<() => Promise<string>> {
	const fs = new PcFolder();
	await fs.connect(dir);
	const path = "/report.txt", flags = { read: true, write: false, truncate: false, append: false };
	const bytes = new TextEncoder().encode("Linux version");
	if (mode === "rename") {
		const original = await fs.open(path, flags);
		await original.read(0, 64);
		await original.close!();
		const draft = await fs.create("/draft.txt", 0o600);
		await draft.write!(0, bytes);
		await draft.fsync!();
		await draft.close!();
		return async () => {
			try {
				await fs.rename("/draft.txt", path);
				return "saved";
			} catch (e) {
				return (e as { code: string }).code;
			}
		};
	}
	const f = await fs.open(path, { ...flags, write: true, truncate: mode === "rewrite" });
	await f.write!(0, mode === "rewrite" ? bytes : bytes.subarray(0, 1));
	return async () => {
		let result = "saved";
		try {
			await f.fsync!();
		} catch (e) {
			result = (e as { code: string }).code;
		}
		let close = "saved";
		try {
			await f.close!();
		} catch (e) {
			close = (e as { code: string }).code;
		}
		if (close !== result) throw new Error(`fsync returned ${result} and close returned ${close}`);
		return result;
	};
}
