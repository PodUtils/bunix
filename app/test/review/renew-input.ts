// SPDX-License-Identifier: 0BSD
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { main } from "../case.ts";
import { PROMPT } from "../site.ts";

const path = "/review-hold-worker.js";
const { buildSync } = createRequire(import.meta.url)(join(process.env.NODE_PATH_DIR!, "esbuild")) as typeof import("esbuild");
const js = buildSync({
	entryPoints: [join(import.meta.dirname, "observe-worker.ts")], bundle: true, write: false,
	format: "esm", platform: "browser", target: "chrome137", external: ["node:*"],
	alias: { "unkernel-sdk": resolve(process.env.WORK!, "sdk/js") },
}).outputFiles[0]!.contents;
const init = `globalThis.bunixTest = {
	machine: { vmWorker: new URL("${path}", location.href).href },
	session: { times: { quietFirst: 60000, quietHidden: 60000, quietVisible: 60000 } }
};
globalThis.renewMessages = [];
const original = Worker.prototype.postMessage;
Worker.prototype.postMessage = function(m, ...rest) {
	const result = original.call(this, m, ...rest);
	if (["boot", "use", "write"].includes(m?.t)) renewMessages.push(m.t);
	if (m?.t === "boot" && globalThis.atRenewBoot) atRenewBoot();
	return result;
};`;

await main({
	input: {
		options: { first: (_req, res, file) => {
			if (file !== path) return false;
			res.writeHead(200, {
				"content-type": "text/javascript", "cross-origin-resource-policy": "same-origin",
				"cross-origin-embedder-policy": "require-corp", "cross-origin-opener-policy": "same-origin",
			}).end(js);
			return true;
		} },
		async run(x) {
			const t = await x.first(init);
			try {
				await t.waitRunning();
			} catch (e) {
				const served = await t.p.evaluate(`fetch("${path}").then(async r => ({ status: r.status, headers: Object.fromEntries(r.headers), bytes: (await r.arrayBuffer()).byteLength }))`).catch(String);
				x.note(`observer script response ${JSON.stringify(served)}, server requests ${x.s.asked.filter(p => p === path).length}`);
				throw e;
			}
			await t.waitText(PROMPT);
			const mismatches: string[] = [];
			for (const [i, mode] of ["none", "running-use", "suspended-key", "starting-key", "boot-key", "running-key", "starting-use", "boot-use", "boot-use-again"].entries()) {
				const result = await t.p.evaluate(`(async () => {
					const s = bunix.session, m = s.machine;
					const mode = ${JSON.stringify(mode)}, observed = Promise.withResolvers();
					const key = mode.endsWith("-key"), stage = mode.split("-")[0];
					let sent = 0;
					renewMessages.length = 0;
					const inject = () => {
						sent++;
						if (key) s.write("echo received-$((100+${i}))" + String.fromCharCode(13));
						else s.touched();
					};
					const watch = () => {
						if (m.state === stage) inject();
						if (m.state === "running") {
							if (mode === "boot-use-again") inject();
							// Machine sends queued console bytes just after the state event.
							queueMicrotask(() => m.ask("review-hold").then(observed.resolve, observed.reject));
						}
					};
					globalThis.atRenewBoot = stage === "boot" ? inject : null;
					m.addEventListener("state", watch);
					try {
						const c = await m.compact();
						return { held: await observed.promise, sent, how: c.boot.how, messages: renewMessages.slice() };
					} finally {
						m.removeEventListener("state", watch);
						globalThis.atRenewBoot = null;
					}
				})()`) as { held: boolean; sent: number; how: string; messages: string[] };
				x.note(`${mode}: ${JSON.stringify(result)}`);
				x.eq(result.how, "resumed", mode);
				x.eq(result.sent, mode === "none" ? 0 : mode.endsWith("-again") ? 2 : 1, "test input count");
				if (mode.endsWith("-key")) await t.waitText(new RegExp(`\\nreceived-${100 + i}\\n`));
				if (result.held !== (mode === "none")) mismatches.push(mode);
			}
			x.eq(mismatches, [], "each user action must release the replacement worker's hold");
		},
	},
});
