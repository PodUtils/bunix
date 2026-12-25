// SPDX-License-Identifier: 0BSD
import { Chrome, sleep, Tab } from "./site.ts";

/** End the browser 1.5 seconds after work from the host. The RAM file identifies this wake. */
export async function killAfterWake(b: Chrome, t: Tab, round: number): Promise<boolean> {
	await t.parked();
	const pid = b.processes().find((p) => p.type === "")?.pid;
	if (!pid) throw new Error("the test browser has no process");
	const elapsed = await t.p.evaluate(async (i) => {
		const m = (globalThis as unknown as { bunix: { session: { machine: EventTarget & {
			state: string;
			exec(script: string): Promise<{ exitCode: number }>;
		} } } }).bunix.session.machine;
		if (m.state !== "parked") throw new Error("the machine woke before the test");
		let parkedAt: number | undefined;
		const changed = () => { if (m.state === "parked") parkedAt = performance.now(); };
		m.addEventListener("state", changed);
		try {
			const r = await m.exec(`echo ${i} >/run/wake && echo ${i} >/home/user/wake && sync`);
			if (r.exitCode !== 0) throw new Error("the wake command failed");
			const end = performance.now();
			await new Promise((done) => setTimeout(done, 1000));
			return { park: parkedAt === undefined ? null : Math.max(0, parkedAt - end), at: performance.timeOrigin + end };
		} finally {
			m.removeEventListener("state", changed);
		}
	}, round);
	await sleep(Math.max(0, elapsed.at + 1500 - Date.now()));
	const delay = Date.now() - elapsed.at;
	process.kill(pid, "SIGKILL");
	console.log(`wake ${round}: park ${elapsed.park === null ? "pending" : Math.round(elapsed.park) + " ms"}, kill ${Math.round(delay)} ms after the command`);
	return elapsed.park !== null && elapsed.park <= 1000 && delay < 1600;
}
