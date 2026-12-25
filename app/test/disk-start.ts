// SPDX-License-Identifier: 0BSD
import { randomUUID } from "node:crypto";
import { main } from "./case.ts";
import { PROMPT } from "./site.ts";

await main({
	disk: { async run(x) {
		const tab = await x.first();
		await tab.waitRunning();
		await tab.waitText(PROMPT);
		const marker = randomUUID();
		await tab.must(`printf '%s\\n' '${marker}' > /home/user/disk-marker && sync`);
		await tab.p.click("#m-off");
		await tab.p.click("#ask-yes");
		await tab.waitView("off", 60_000);
		// Use the actual click. Exclude the time that the driver waits for the button.
		await tab.p.evaluate(`document.querySelector("#on").addEventListener("click", event => {
			performance.mark("disk-start", {startTime: event.timeStamp});
		}, {once: true, capture: true})`);
		await tab.p.click("#on");
		const started = await tab.mayStartAnew("the user turned Linux off");
		x.eq([started.how, started.why?.code], ["booted", "snapshot-none"], "start from disk");
		await tab.waitText(PROMPT);
		await tab.type("cat /home/user/disk-marker");
		await tab.waitText(new RegExp(`\\n${marker}(?:\\n|$)`));
		const ms = await tab.p.evaluate<number, undefined>('performance.measure("disk-answer", "disk-start").duration');
		x.note(`build ${x.s.site.build} disk start to file answer ${Math.round(ms)} ms (booted snapshot-none)`);
	} },
});
