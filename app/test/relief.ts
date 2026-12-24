// SPDX-License-Identifier: 0BSD
// PICTURES selects the directory for photographs of a real installation.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { main, type Bench } from "./case.ts";
import { PROMPT, sleep, type Tab } from "./site.ts";

async function open(x: Bench) {
	const quota = process.env.RELIEF_QUOTA;
	if (quota) {
		const blank = x.b.ctx.pages()[0] ?? await x.b.ctx.newPage();
		const cdp = await x.b.ctx.newCDPSession(blank);
		await cdp.send("Storage.overrideQuotaForOrigin", { origin: new URL(x.s.url).origin, quotaSize: Number(quota) });
	}
	return x.tab();
}

interface Facts { page: string; done: string[]; faces: string[] }

/** Through each page with these choices, as a person does it. */
type Pick = Record<string, string>;
const DESKTOP: Pick = { use: "input[name=use][value=desktop]", features: "#feature-browser" };

/** The scene files of this page. Each one must be in the cache of the service worker, also when it does not control the page yet. */
async function kept(t: Tab): Promise<string[]> {
	for (const end = Date.now() + 10_000; ; await sleep(50)) {
		const [asked, missing] = await t.p.evaluate(async () => {
			await navigator.serviceWorker.ready;
			const all = [...new Set(performance.getEntriesByType("resource").map(e => e.name).filter(n => n.includes("/scene/")))];
			const hits = await Promise.all(all.map(u => caches.match(u)));
			return [all, all.filter((_, i) => !hits[i])];
		}) as [string[], string[]];
		if (!missing.length) return asked;
		if (Date.now() > end) throw new Error(`Not in the cache: ${missing.join(" ")}`);
	}
}

export async function install(x: Bench, pick?: Pick): Promise<void> {
	const t = await open(x);
	const media = await x.b.ctx.newCDPSession(t.p);
	await t.p.setViewportSize({ width: 1366, height: 768 });
	try {
		await t.waitView("setup", 180_000);
	} catch (e) {
		x.note(`Startup requests: ${x.s.asked.join(" ")}`);
		x.note(`Browser: ${x.b.console.join("\n")}`);
		throw e;
	}
	const dir = process.env.PICTURES ?? join(x.dir, "..", "relief-pictures");
	mkdirSync(dir, { recursive: true });
	const seen = new Set<string>();
	const records: { name: string; theme: string; facts: Facts }[] = [];
	const shot = async (name: string) => {
		if (seen.has(name)) return;
		seen.add(name);
		for (const theme of ["light", "dark"]) {
			await media.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
			if (name !== "linux") await t.waitFor(`document.querySelector('.rr-loaded')
				&& [...document.querySelectorAll('.rr-face')].every(f => f.dataset.path.includes('/${theme}/'))
				&& !document.querySelector('.rr-desk').getAnimations({ subtree: true }).length`);
			await t.p.evaluate(async () => {
				await document.fonts.ready;
				await new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r())));
			});
			const read = () => t.p.evaluate(`({ page: document.querySelector('#setup').dataset.page,
				step: document.body.dataset.sceneStep, life: document.body.dataset.sceneLife,
				done: Object.keys(bunix.record?.setup?.done ?? {}), bytes: bunix.record?.setup?.loaded,
				faces: [...document.querySelectorAll('.rr-face')].map(n => n.dataset.path) })`) as Promise<Facts>;
			// Firefox is a relief until it is installed, and has its colour from then on. The change may take a moment.
			const right = (f: Facts) => !pick || f.page !== "progress" || f.faces.some((n) => n.includes("/firefox.") && /\.r2?\.webp$/.test(n) !== f.done.includes("browser"));
			let facts = await read();
			for (const end = Date.now() + 5000; !right(facts) && Date.now() < end; facts = await read()) await sleep(50);
			x.ok(right(facts), `${name}: installed ${facts.done}, shown ${facts.faces}`);
			records.push({ name, theme, facts });
			await t.p.screenshot({ path: join(dir, `${name}-${theme}.png`) });
		}
		writeFileSync(join(dir, "facts.json"), JSON.stringify(records, null, 2) + "\n", "utf8");
	};
	await t.waitFor("document.querySelector('.rr-loaded')");
	await shot("welcome");
	if (pick) {
		const page = () => t.p.evaluate("document.querySelector('#setup').dataset.page") as Promise<string>;
		await t.p.click("#setup button:has-text('Choose my own setup')");
		await t.waitFor("document.querySelector('#setup').dataset.page !== 'welcome'");
		for (let at = await page(); at !== "progress"; at = await page()) {
			const choice = pick[at];
			if (choice && !await t.p.evaluate(`document.querySelector(${JSON.stringify(choice)}).checked`)) await t.p.click(`label:has(${choice})`);
			await shot(at);
			await t.p.click("#setup button.main");
			await t.waitFor(`document.querySelector('#setup').dataset.page !== '${at}'`);
		}
	} else await t.p.click("#setup button.main");
	for (const end = Date.now() + 9 * 60_000; ;) {
		const state = await t.p.evaluate(`({ page: document.querySelector('#setup').dataset.page,
			step: document.body.dataset.sceneStep, view: document.body.dataset.view,
			trouble: document.querySelector('.trouble:not([hidden])')?.innerText })`) as {
			page: string; step?: string; view: string; trouble?: string;
		};
		if (state.view === "problem" || state.trouble || Date.now() >= end)
			throw new Error(`Installation stopped: ${JSON.stringify(state)}`);
		if (state.page === "ready") break;
		if (state.page === "progress" && state.step) await shot(state.step);
		await sleep(80);
	}
	await shot("ready");
	const asked = await kept(t);
	x.ok(asked.length >= 3, "both themes and the stage were requested");
	x.note(`${asked.length} selected scene files are kept for a visit without a line`);
	// The user presses Enter and types at once. Not one key is lost, and the movement ends for them.
	await t.p.evaluate("document.querySelector('#setup button.main').focus()");
	await t.p.keyboard.press("Enter");
	await t.p.keyboard.type("echo relief-$((4");
	await t.waitRunning();
	await t.p.keyboard.type("0 + 2))");
	await t.p.keyboard.press("Enter");
	await t.waitText(/\nrelief-42\r?\n/);
	await t.waitText(PROMPT);
	for (const width of [390, 1366]) {
		await t.p.setViewportSize({ width, height: 768 });
		x.eq(await t.p.evaluate("getComputedStyle(document.querySelector('#sheet')).display"), "none", `nothing of the scene over Linux at ${width} px`);
	}
	x.eq(await t.p.evaluate("document.querySelectorAll('.rr-desk').length"), 0, "scenes after handoff");
	await shot("linux");
	if (process.env.TERMINAL_PHOTOS) {
		const { recordTerminal } = await import("../../design/scene/terminal.ts");
		await recordTerminal(t, process.env.TERMINAL_PHOTOS);
	}
	if (pick) x.ok([true, false].every((has) => records.some(({ facts }) => facts.page === "progress" && facts.done.includes("browser") === has)), "pictures before and after Firefox is installed");
	x.ok(seen.size >= 4, "photographs include installation progress");
	x.note(`${records.length} pictures in ${dir}`);
}

let releaseIcon: () => void;
const icon = new Promise<void>(r => { releaseIcon = r; });

if (import.meta.main) await main({
	relief: { run: (x) => install(x) },
	desktop: { async run(x) {
		if (!x.s.main.features?.desktop || !x.s.main.features.browser) return x.note("this site has no desktop");
		await install(x, DESKTOP);
	} },
	"late-worker": {
		options: { first(_q, r, path) {
			if (path !== "/icon-512.png") return false;
			void icon.then(() => r.writeHead(200, { "content-type": "image/png" }).end(readFileSync(join(process.env.OUT!, "icon-512.png"))));
			return true;
		} },
		async run(x) {
			try {
				const t = await open(x);
				await t.waitFor("document.querySelector('.rr-loaded')", 180_000);
				x.eq(await t.p.evaluate("!!navigator.serviceWorker.controller"), false, "stage loaded before activation");
				const asked = await t.p.evaluate(() => performance.getEntriesByType("resource").map(e => e.name).filter(url => url.includes("/scene/")));
				x.ok(asked.length >= 2, "early scene code and colour");
				releaseIcon();
				await kept(t);
				// The worker takes the page over at a navigation.
				await t.p.reload();
				await t.waitFor("navigator.serviceWorker.controller");
				await x.b.ctx.setOffline(true);
				x.ok(await t.p.evaluate(async urls => (await Promise.all(urls.map(u => fetch(u, { cache: "reload" })))).every(r => r.ok), asked), "early files work offline");
			} finally { releaseIcon(); }
		}
	}
});
