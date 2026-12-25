// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";

export const units = ["dpkg-db-backup.service", "systemd-tmpfiles-clean.service"];

// Each setup session gets its own copy of the release. Keep the published files and the guest disk intact.
export function maskMaintenance(names) {
	const app = window.bunix, begin = app.begin.bind(app);
	app.begin = (record, release, ...rest) => {
		const copy = structuredClone(release), system = copy.systems[record.system];
		system.cmdline += " " + names.map(name => "systemd.mask=" + name).join(" ");
		return begin(record, copy, ...rest);
	};
}

export async function maintenanceLog(page, maskedUnits, answerSeconds) {
	const result = await page.evaluate(async names => {
		const machine = window.bunix.session.machine;
		async function run(file, args) {
			const r = await machine.exec({ file, args, user: "root", timeout: 60000 });
			if (r.exitCode !== 0) throw Error(file + " failed: " + r.stderr);
			return r.stdout;
		}
		const cmdline = await run("/bin/cat", ["/proc/cmdline"]);
		const states = [];
		for (const name of names) states.push(await run("/bin/systemctl", ["show", "--property=LoadState", "--value", name]));
		const journal = await run("/bin/journalctl", ["-b", "--no-pager", "--quiet", "--output=json",
			"--output-fields=MESSAGE,UNIT,_SYSTEMD_UNIT", ...names.flatMap(name => ["-u", name])]);
		return { cmdline, states, journal };
	}, units);
	for (const [i, name] of units.entries()) {
		const masked = maskedUnits.includes(name);
		assert.equal(result.cmdline.trim().split(/\s+/).includes("systemd.mask=" + name), masked, name + " boot option");
		assert.equal(result.states[i].trim(), masked ? "masked" : "loaded", name + " load state");
	}
	// /proc/uptime has two decimals. Leave the last fraction out of the journal.
	const beforeAnswer = result.journal.trim().split("\n").filter(Boolean).map(line => JSON.parse(line))
		.filter(row => Number(row.__MONOTONIC_TIMESTAMP) <= answerSeconds * 1e6)
		.map(row => ({ unit: row.UNIT ?? row._SYSTEMD_UNIT, us: Number(row.__MONOTONIC_TIMESTAMP), message: row.MESSAGE }));
	return { maskedUnits, answerSeconds, beforeAnswer };
}
