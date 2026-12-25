// SPDX-License-Identifier: 0BSD
// Paste into the real early input buffer as a returned worker starts.
// Check the close decision before the shell can consume the paste.
import { main } from "../case.ts";
import { PROMPT } from "../site.ts";
import { returnedTab } from "./returned-tab.ts";
import { recordCloseResult } from "./close-result.ts";

const init = recordCloseResult + `;(() => {
	const post = Worker.prototype.postMessage;
	Worker.prototype.postMessage = function(msg, ...rest) {
		const result = post.call(this, msg, ...rest);
		if (msg.t !== "boot" || !sessionStorage.getItem("review-paste")) return result;
		sessionStorage.removeItem("review-paste");
		document.activeElement?.blur?.();
		const data = new DataTransfer();
		data.setData("text/plain", "PASTED=new\\n");
		const event = new ClipboardEvent("paste", { clipboardData:data, bubbles:true, cancelable:true });
		document.dispatchEvent(event);
		const s = bunix.session, m = s.machine, queued = bunixKeys.list.map(x=>x.paste ?? x.keys);
		const before = new Event("beforeunload", {cancelable:true});
		window.dispatchEvent(before);
		globalThis.pasteEvidence = {
			accepted:event.defaultPrevented, queued, warned:before.defaultPrevented,
			cell:globalThis.reviewCloseResult, written:m.written, typed:s.typed, unsaved:s.unsaved
		};
		return result;
	};
})();`;

await main({ paste: { async run(x) {
	let t = await x.first(init);
	await t.waitRunning();
	await t.waitText(PROMPT);
	await t.type("PASTED=old; echo baseline-$((7*7))");
	await t.waitText(/\nbaseline-49\n/);
	await t.p.evaluate("bunix.session.sleep()");
	await t.p.evaluate("sessionStorage.setItem('review-paste','1')");
	await t.p.reload();
	await t.waitFor("globalThis.pasteEvidence && [1,2,4].includes(pasteEvidence.cell?.[0])", 15000);
	const observed = await t.p.evaluate(`(() => {
		const {cell,...e} = pasteEvidence;
		return {...e, final:Atomics.load(cell,0)};
	})()`) as { accepted:boolean; queued:string[]; warned:boolean; final:number };
	x.note(JSON.stringify(observed));
	x.eq([observed.accepted, observed.queued], [true, ["PASTED=new\n"]], "the page accepted a real paste event before boot replied");
	x.b.kill("browser");
	await x.b.gone();
	await x.b.close();
	await x.browser();
	t = await returnedTab(x, init);
	const r = await t.waitRunning();
	await t.type("echo survived-$PASTED");
	const text = await t.waitText(/\nsurvived-(new|old)\n/);
	const value = /\nsurvived-(new|old)\n/.exec(text)![1];
	x.note(`return ${r.how}, PASTED=${value}`);
	x.ok(observed.warned || value === "new", "an accepted paste was omitted without a close warning");
} } });
