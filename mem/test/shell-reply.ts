// SPDX-License-Identifier: 0BSD
import type { Tab } from "../../app/test/site.ts";

/** Wait for output from the interactive shell independently of terminal repaint. */
export async function shellReply(tab: Tab, command: string, reply: string): Promise<void> {
	if (command.includes(reply)) throw new Error("the command could echo the expected reply");
	await tab.p.evaluate(`(() => {
		const machine = bunix.session.machine, decoder = new TextDecoder();
		globalThis.shellReplyText = "";
		const output = e => {
			shellReplyText = (shellReplyText + decoder.decode(e.detail, { stream: true })).slice(-16384);
		};
		machine.addEventListener("output", output);
		globalThis.endShellReply = () => machine.removeEventListener("output", output);
	})()`);
	try {
		await tab.type(command);
		await tab.waitFor(`shellReplyText.replaceAll("\\r", "").includes(${JSON.stringify(reply + "\n")})`);
	} catch (error) {
		const tail = await tab.p.evaluate<string, void>("shellReplyText.slice(-512)");
		throw new Error("missing shell reply in " + JSON.stringify(tail), { cause: error });
	} finally {
		await tab.p.evaluate("endShellReply(); delete globalThis.endShellReply; delete globalThis.shellReplyText");
	}
}
