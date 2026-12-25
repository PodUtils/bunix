// SPDX-License-Identifier: 0BSD
// Real keys on a test machine with Windows (keys.ps1): they go through
// Windows and the window of the browser, as those of a person do.

import { spawn } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";

export class RealKeys {
	readonly #p = spawn("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(import.meta.dirname, "keys.ps1")], { stdio: ["pipe", "pipe", "inherit"] });
	readonly #lines = createInterface({ input: this.#p.stdout })[Symbol.asyncIterator]();

	async #say(command: string): Promise<string> {
		this.#p.stdin.write(`${command}\n`);
		let late: ReturnType<typeof setTimeout>;
		const r = await Promise.race([this.#lines.next(), new Promise<null>((ok) => { late = setTimeout(ok, 30_000, null); })]);
		clearTimeout(late!);
		if (!r || r.done) throw new Error(`keys.ps1 does not answer: ${command}`);
		if (r.value.startsWith("FAILED")) throw new Error(`keys.ps1: ${command}: ${r.value}`);
		return r.value;
	}

	/** Put the window whose title begins so in front. Answers the title of the one that is. */
	front(title: string): Promise<string> {
		return this.#say(`front ${title}`);
	}

	/** Press "Ctrl+W". Answers the title of the window that is in front after it. */
	press(keys: string, holdMs = 60): Promise<string> {
		return this.#say(`press ${keys} ${holdMs}`);
	}

	/** End what a key can have opened: Task Manager, the search, the screenshot tool. */
	end(): Promise<string> {
		return this.#say("end");
	}

	/** A picture of the whole screen, with the questions of the browser. */
	picture(file: string): Promise<string> {
		return this.#say(`shot ${file}`);
	}

	close(): void {
		this.#p.stdin.end();
	}
}
