// SPDX-License-Identifier: 0BSD
// Hide a returned page before its first stats sample. The guest writes its
// own log. A process kill gives the page no final event.
import { main, type Bench } from "../case.ts";
import { PROMPT } from "../site.ts";

const init = `(() => {
	globalThis.bunixTest = { session: { times: { quietFirst: 60000, quietHidden: 60000 } } };
	let hidden = false;
	Object.defineProperty(document, "hidden", { get: () => hidden });
	Object.defineProperty(document, "visibilityState", { get: () => hidden ? "hidden" : "visible" });
	const watch = setInterval(() => {
		const s = globalThis.bunix?.session;
		if (!s || !sessionStorage.getItem("hold-visibility")) return;
		clearInterval(watch);
		const ready = () => {
			if (s.state !== "running" || s.how !== "resumed" || globalThis.holdVisit) return;
			const mode = sessionStorage.getItem("hold-visibility");
			sessionStorage.removeItem("hold-visibility");
			globalThis.holdVisit = { stats: !!s.machine.stats, start: performance.now() };
			const hide = () => {
				hidden = true;
				document.dispatchEvent(new Event("visibilitychange"));
			};
			if (mode === "hidden") hide();
			if (mode === "sampled") void s.machine.refresh().then(stats => {
				holdVisit.sampledSaved = stats.saved;
				hide();
			});
		};
		s.addEventListener("state", ready);
		ready();
	}, 5);
})()`;

async function visit(x: Bench, mode: "visible" | "hidden" | "sampled") {
	let t = await x.first(init);
	await t.waitRunning();
	await t.waitText(PROMPT);
	await t.must("systemd-run -q --unit=hold-log /bin/sh -c 'while :; do echo line >>/home/user/hold-log; sync; sleep .15; done'");
	await t.type("KEEP=alreadyhere; echo set-$((4*7))");
	await t.waitText(/\nset-28\n/);
	await t.p.evaluate("bunix.session.sleep()");
	await t.p.evaluate(`sessionStorage.setItem("hold-visibility", "${mode}")`);
	await t.p.reload();
	await t.waitFor("globalThis.holdVisit && performance.now() - holdVisit.start >= 650");
	const sample = await t.p.evaluate(`(async () => {
		const s = bunix.session, saved = (await s.machine.refresh()).saved;
		return { hadStats: holdVisit.stats, saved, typed: s.typed, ms: Math.round(performance.now() - holdVisit.start) };
	})()`) as { hadStats: boolean; saved: boolean; typed: boolean; ms: number };
	x.note(JSON.stringify(sample));
	if (mode === "sampled") x.eq(await t.p.evaluate("holdVisit.sampledSaved && document.hidden"), true, "hid after a fresh matching sample");
	x.eq([sample.hadStats, sample.typed], [false, false], "no prior stats sample or user input");
	x.ok(sample.ms < 5000, "the cut must be before the hold timer");
	x.b.kill("browser");
	await x.b.gone();
	await x.b.close();
	await x.browser();
	t = await x.tab();
	const r = await t.waitRunning();
	x.note(`${r.how} ${r.why?.code ?? ""}`);
	x.eq(r.how, "resumed", "early loss of the returned page");
	await t.type("echo var-$KEEP");
	await t.waitText(/\nvar-alreadyhere\n/);
}

await main({
	visible: { run: x => visit(x, "visible") },
	hidden: { run: x => visit(x, "hidden") },
	sampled: { run: x => visit(x, "sampled") },
});
