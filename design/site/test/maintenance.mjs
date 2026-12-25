// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { sleep, type } from "../../../scripts/site-user.mjs";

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

async function guest(page, file, args) {
	return page.evaluate(async ({ file, args }) => {
		const r = await window.bunix.session.machine.exec({ file, args, user: "root", timeout: 30000 });
		if (r.exitCode !== 0) throw Error(file + " failed: " + r.stderr);
		return r.stdout.trim();
	}, { file, args });
}

export async function maintenanceLog(page, maskedUnits, answerSeconds, wallSeconds) {
	const cmdline = await guest(page, "/bin/cat", ["/proc/cmdline"]);
	for (const name of units) {
		const masked = maskedUnits.includes(name);
		assert.equal(cmdline.split(/\s+/).includes("systemd.mask=" + name), masked, name + " boot option");
		const state = await guest(page, "/bin/systemctl", ["show", "--property=LoadState", "--value", name]);
		assert.equal(state, masked ? "masked" : "loaded", name + " load state");
	}
	const journal = await guest(page, "/bin/journalctl", ["-b", "--no-pager", "--quiet", "--output=json",
		"--output-fields=MESSAGE,UNIT,_SYSTEMD_UNIT", ...units.flatMap(name => ["-u", name])]);
	const beforeAnswer = journal.split("\n").filter(Boolean).map(line => JSON.parse(line))
		.filter(row => Number(row.__REALTIME_TIMESTAMP) <= wallSeconds * 1e6)
		.map(row => ({ unit: row.UNIT ?? row._SYSTEMD_UNIT, us: Number(row.__MONOTONIC_TIMESTAMP), message: row.MESSAGE }));
	return { maskedUnits, answerSeconds, beforeAnswer };
}

// Install the test delay in the disposable guest before setup saves it for the first reopen.
export function delayMaintenance() {
	const app = window.bunix, begin = app.begin.bind(app);
	app.begin = (...options) => {
		const session = begin(...options), sleep = session.sleep.bind(session);
		session.sleep = async (...args) => {
			session.sleep = sleep;
			const dir = "/run/systemd/system/guest-maintenance.service.d";
			const script = `mkdir -p "${dir}"
printf '[Service]\\nExecStartPre=/bin/sleep 8\\n' >"${dir}/test-delay.conf"
systemctl daemon-reload`;
			const r = await session.machine.exec({ file: "/bin/sh", args: ["-ec", script], user: "root", timeout: 30000 });
			if (r.exitCode !== 0) throw Error("Could not set the guest delay: " + r.stderr);
			return sleep(...args);
		};
		return session;
	};
}

export async function verifyLater(page, activity, wallSeconds) {
	assert.equal(activity.beforeAnswer.length, 0, "daily jobs ran before the first answer");
	const paths = await guest(page, "/bin/systemctl", ["show", "--property=DropInPaths", "--value", "guest-maintenance.service"]);
	assert.ok(paths.split(/\s+/).includes("/run/systemd/system/guest-maintenance.service.d/test-delay.conf"), "missing guest delay");
	// The systemd manager records UNIT_STARTED when a oneshot service finishes successfully.
	const args = ["-b", "--quiet", "--no-pager", "-o", "json", "--output-fields=UNIT,MESSAGE_ID",
		"MESSAGE_ID=39f53479d3a045ac8e11786248231fbf", ...units.map(name => "UNIT=" + name)];
	for (let i = 1; i <= 20; i++) {
		const journal = await guest(page, "/bin/journalctl", args);
		const rows = journal.split("\n").filter(Boolean).map(line => JSON.parse(line))
			.filter(row => Number(row.__REALTIME_TIMESTAMP) > wallSeconds * 1e6)
			.map(row => ({ unit: row.UNIT, us: Number(row.__MONOTONIC_TIMESTAMP) }));
		if (units.every(name => rows.some(r => r.unit === name))) return rows;
		// A person continues to use Linux. Let the guest schedule its own maintenance.
		await sleep(2000);
		await type(page, `echo Live$((7*${i}))x`, `/Live${7 * i}x/`);
	}
	throw Error("The guest did not finish both daily jobs after the answer");
}
