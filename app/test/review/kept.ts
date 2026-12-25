// SPDX-License-Identifier: 0BSD
// The next visit with the kept profile of a browser that ended.   KEPT=<folder> PORT=<n> node test/review/kept.ts next
import { cpSync, rmSync } from "node:fs";
import { main } from "../case.ts";
import { PROMPT, sleep } from "../site.ts";
await main({ next: { async run(x) {
	await x.b.close(); await x.s.stop();
	rmSync(x.dir, { recursive: true, force: true }); cpSync(process.env.KEPT!, x.dir, { recursive: true });
	await x.s.start(Number(process.env.PORT)); await x.browser();
	const t = await x.tab(), r = await t.mayStartAnew("this is only a look"); await sleep(1500);
	console.log(`KEPT ${r.how} ${r.why?.code ?? ""} ${r.why?.detail ?? ""}\nKEPT screen ${JSON.stringify((await t.text()).slice(-900))}`);
	await t.waitText(PROMPT); await t.type("echo z$Z q$Q; tail -2 /var/log/syslog 2>/dev/null; journalctl -n 3 --no-pager -o short-iso 2>/dev/null; date; echo seen"); await t.waitText(/\nseen\n/, 30_000);
	console.log(`KEPT after ${JSON.stringify((await t.text()).slice(-900))}\nKEPT log ${JSON.stringify((await t.report()).log.slice(0, 14))}`);
} } });
