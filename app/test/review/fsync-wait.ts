// SPDX-License-Identifier: 0BSD
// What does the wait of the first writes (disk/src/hold.ts) cost somebody who comes back? A save with fsync after the return:
//   typed    the user types the command: a key ends the wait
//   runs     a program that the user started before goes on by itself and saves (an editor that saves alone, a build, sqlite), and nobody types
//   ROUNDS=20 node test/review/fsync-wait.ts typed runs
import { main, type Bench } from "../case.ts";
import { PROMPT, sleep, type Tab } from "../site.ts";
const V = process.env.VERSION ?? "?", ROUNDS = Number(process.env.ROUNDS ?? 20);
// One save as an editor and sqlite do it: write a new file, fsync, rename, fsync of the folder. It prints the time of each with the moment, in ms of Linux's own clock.
const SAVE = `import os,time,sys
def save(n):
    a=time.monotonic(); f=os.open('/home/user/doc.new',os.O_CREAT|os.O_WRONLY|os.O_TRUNC,0o644); os.write(f,b'x'*4000+str(n).encode()); os.fsync(f); os.close(f)
    os.rename('/home/user/doc.new','/home/user/doc'); d=os.open('/home/user',os.O_RDONLY); os.fsync(d); os.close(d); return (time.monotonic()-a)*1000
`;
const stat = (x: number[]) => { const s = [...x].sort((a, b) => a - b), q = (p: number) => s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]!; return `median ${q(0.5).toFixed(0)}, 9th tenth ${q(0.9).toFixed(0)}, most ${s.at(-1)!.toFixed(0)} ms, of ${s.length}`; };
async function first(x: Bench): Promise<Tab> {
	const t = await x.first(); await t.waitRunning(); await t.waitText(PROMPT); await t.waitFor("bunix.session.machine.stats?.offline", 180_000);
	await t.must(`cat >/home/user/save.py <<'P'\n${SAVE}if sys.argv[1]=='once':\n    print('took-'+sys.argv[2]+'-%d-' % save(0), flush=True)\nelse:\n    n=0\n    while True:\n        n+=1; t0=time.time(); ms=save(n); print('auto-%d-%d-%d-' % (n, t0*1000, ms), flush=True); time.sleep(0.4)\nP\nchown user /home/user/save.py; python3 -c 'import os,time' ; sync`, "root");
	return t;
}
async function back(x: Bench, t: Tab): Promise<Tab> { await t.p.evaluate("bunix.session.sleep()"); await t.p.close(); const n = await x.tab(); const r = await n.mayStartAnew("counted"); if (r.how !== "resumed") throw new Error(`the return was no return: ${r.how} ${r.why?.code}`); return n; }
await main({
	typed: { async run(x) {
		let t = await first(x); const ms: number[] = [], whole: number[] = [];
		for (let i = 0; i < ROUNDS; i++) {
			t = await back(x, t); await sleep([0, 300, 800, 1500][i % 4]!); const t0 = Date.now();
			await t.type(`python3 save.py once ${i}`); const m = new RegExp(`\\ntook-${i}-(\\d+)-\\n`).exec(await t.waitText(new RegExp(`\\ntook-${i}-\\d+-\\n`), 30_000))!; whole.push(Date.now() - t0); ms.push(Number(m[1]));
		}
		console.log(`FSYNC ${V} typed: the save took ${stat(ms)}; from the key to the answer ${stat(whole)}`);
	} },
	runs: { async run(x) {
		let t = await first(x); const longest: number[] = [], firstNew: number[] = [];
		await t.type("python3 save.py loop"); await t.waitText(/\nauto-3-/);
		// As a person sees it: how long does the program, which says something every 0.4 s, say nothing new? A gap of about 450 ms is its usual step.
		const newest = async () => Number([...(await t.text()).matchAll(/\nauto-(\d+)-\d+-\d+-/g)].at(-1)?.[1] ?? 0);
		for (let i = 0; i < ROUNDS; i++) {
			t = await back(x, t); const t0 = Date.now(); let n = await newest(), at = t0, gap = 0, one = 0;
			while (Date.now() - t0 < 6000) { const now = await newest(), d = Date.now(); if (now > n) { if (!one) one = d - t0; gap = Math.max(gap, d - at); n = now; at = d; } await sleep(20); }
			longest.push(Math.max(gap, Date.now() - at)); firstNew.push(one || 6000);
		}
		console.log(`FSYNC ${V} runs: from the return to the first new line ${stat(firstNew)}; the longest silence in 6 s ${stat(longest)}`);
	} },
});
