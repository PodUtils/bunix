// SPDX-License-Identifier: 0BSD
// Run on Linux with node --test app/test/repair-scope.ts.
// Use a private dpkg database. Never run package scripts from the system.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Machine } from "../../mem/src/machine.ts";
import { FINISH, unfinished, type Finish } from "../src/setup/left.ts";

function guest(t: TestContext, states: Record<string, string>) {
	const root = mkdtempSync(join(tmpdir(), "repair-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const db = join(root, "var/lib/dpkg");
	for (const dir of ["updates", "info", "triggers"]) mkdirSync(join(db, dir), { recursive: true });
	mkdirSync(join(root, "etc"));
	mkdirSync(join(root, "usr/lib/podos"), { recursive: true });
	writeFileSync(join(root, "usr/lib/podos/image-packages"), "base-pkg\n");
	const records: string[] = [];
	for (const [name, status] of Object.entries(states)) {
		const path = "/etc/" + name + ".conf";
		const fields = ["Package: " + name, "Status: " + status, "Architecture: all", "Version: 1", "Maintainer: Test <test@example.invalid>", "Description: local fixture",
			"Conffiles:", " " + path + " 00000000000000000000000000000000"];
		records.push(fields.join("\n") + "\n");
		writeFileSync(join(db, "info", name + ".list"), path + "\n");
		writeFileSync(join(db, "info", name + ".conffiles"), path + "\n");
		writeFileSync(join(root, path), "user settings\n");
	}
	writeFileSync(join(db, "status"), records.join("\n"));
	const bin = join(root, "bin");
	mkdirSync(bin);
	for (const [name, command] of Object.entries({
		dpkg: 'exec /usr/bin/dpkg --force-not-root --root="$ROOT" --log="$ROOT/log" "$@"',
		"dpkg-query": 'exec /usr/bin/dpkg-query --admindir="$ROOT/var/lib/dpkg" "$@"',
		"apt-get": '[ "$*" = check ]',
		pgrep: "exit 1",
	})) writeFileSync(join(bin, name), "#!/bin/sh\n" + command + "\n", { mode: 0o755 });
	const run = (mode: Finish, ...names: string[]) => {
		const script = FINISH.replaceAll("/var/lib/dpkg/", '"$ROOT"/var/lib/dpkg/').replace("/usr/lib/podos/", '"$ROOT"/usr/lib/podos/');
		const r = spawnSync("/bin/sh", ["-c", script, "sh", mode, ...names], { env: { PATH: bin + ":/usr/sbin:/usr/bin:/sbin:/bin", ROOT: root }, encoding: "utf8", timeout: 10_000 });
		assert.equal(r.status, 0, r.stderr + r.stdout);
		return r.stdout.trim();
	};
	const markForRemoval = (name: string) => {
		const file = join(db, "status");
		const held = "Package: " + name + "\nStatus: hold ok installed";
		const before = readFileSync(file, "utf8");
		assert.ok(before.includes(held));
		writeFileSync(file, before.replace(held, "Package: " + name + "\nStatus: deinstall ok installed"));
	};
	const status = (name: string) => {
		const records = readFileSync(join(db, "status"), "utf8").split("\n\n");
		return records.find((r) => r.startsWith("Package: " + name + "\n"))?.match(/^Status: (.*)$/m)?.[1];
	};
	const hold = (name: string) => {
		const r = spawnSync("dpkg", ["--force-not-root", "--admindir=" + db, "--set-selections"], {
			input: name + " hold\n", encoding: "utf8", timeout: 10_000,
		});
		assert.equal(r.status, 0, r.stderr);
	};
	return { run, status, markForRemoval, hold, settings: (name: string) => existsSync(join(root, "etc", name + ".conf")) };
}

test("a cut page addition preserves configuration from an unrelated terminal removal", (t) => {
	const g = guest(t, { "terminal-pkg": "deinstall ok installed", "held-pkg": "hold ok installed" });
	t.diagnostic(g.run("cut"));
	assert.equal(g.settings("held-pkg"), true);
	assert.equal(g.settings("terminal-pkg"), true, "the user chose remove and kept the settings");
});

test("the answer covers only the packages shown in the question", (t) => {
	const g = guest(t, { "first-pkg": "deinstall ok installed", "second-pkg": "hold ok installed" });
	assert.equal(g.run("look", "first-pkg", "second-pkg"), "first-pkg");
	// Start another terminal removal after the page asks.
	g.markForRemoval("second-pkg");
	t.diagnostic(g.run("remove", "first-pkg"));
	assert.equal(g.status("first-pkg"), "deinstall ok config-files");
	assert.equal(g.status("second-pkg"), "deinstall ok installed");
	assert.equal(g.settings("first-pkg"), true);
	assert.equal(g.settings("second-pkg"), true, "the question did not name this package");
});

test("a clean installed or held package needs no question", (t) => {
	const g = guest(t, { "installed-pkg": "install ok installed", "held-pkg": "hold ok installed" });
	assert.equal(g.run("look"), "");
	assert.ok(g.settings("installed-pkg") && g.settings("held-pkg"));
});

for (const state of ["deinstall ok half-installed", "deinstall ok installed", "purge ok installed"]) {
	test("a terminal selection alone does not imply a lost page request: " + state, (t) => {
		const g = guest(t, { "terminal-pkg": state });
		assert.equal(g.run("look"), "");
	});
}

test("opening a machine leaves the user's half-configured package alone", (t) => {
	const g = guest(t, { "user-pkg": "install ok half-configured" });
	g.run("look");
	assert.equal(g.status("user-pkg"), "install ok half-configured");
});

test("legacy consent includes only eligible exact names and rechecks a new hold", (t) => {
	const g = guest(t, {
		"marked-ri": "deinstall ok installed",
		"marked-rh": "deinstall ok half-installed",
		"marked-pi": "purge ok installed",
		"pending-if": "install ok half-configured",
		"wanted-hold": "hold ok installed",
		"excluded-ri": "deinstall ok installed",
	});
	const allowed = ["marked-ri", "marked-rh", "marked-pi", "pending-if", "wanted-hold"];
	const shown = g.run("look", ...allowed).split("\n");
	assert.deepEqual(shown, ["marked-ri", "marked-rh"]);
	g.hold("marked-ri");
	assert.throws(() => g.run("remove", ...shown), /Package state changed/);
	assert.equal(g.status("marked-ri"), "hold ok installed");
	assert.equal(g.status("marked-rh"), "deinstall ok half-installed");
	assert.equal(g.status("marked-pi"), "purge ok installed");
	assert.equal(g.status("pending-if"), "install ok half-configured");
	assert.equal(g.status("excluded-ri"), "deinstall ok installed");
	for (const name of [...allowed, "excluded-ri"]) assert.ok(g.settings(name), name);
});

test("a failed dpkg query cannot confirm that all packages are whole", async (t) => {
	const bin = mkdtempSync(join(tmpdir(), "query-"));
	t.after(() => rmSync(bin, { recursive: true, force: true }));
	writeFileSync(join(bin, "dpkg-query"), "#!/bin/sh\necho 'cannot read the package database' >&2\nexit 2\n", { mode: 0o755 });
	const machine = { async exec({ file, args }: { file: string; args: string[] }) {
		const r = spawnSync(file, args, { env: { PATH: bin + ":/usr/bin:/bin" }, encoding: "utf8", timeout: 10_000 });
		return { exitCode: r.status, stdout: r.stdout, stderr: r.stderr };
	} };
	await assert.rejects(unfinished(machine as Machine));
});

test("an empty guest reply cannot confirm a package change", async () => {
	const machine = { exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }) };
	await assert.rejects(unfinished(machine as unknown as Machine), /did not confirm/);
});

test("a legacy repair keeps an image package and leaves an unrelated configuration alone", (t) => {
	const g = guest(t, { "base-pkg": "deinstall ok installed", "first-pkg": "deinstall ok installed", "user-pkg": "install ok half-configured" });
	assert.equal(g.run("look", "base-pkg", "first-pkg"), "first-pkg");
	g.run("remove", "first-pkg");
	assert.equal(g.status("first-pkg"), "deinstall ok config-files");
	assert.equal(g.status("base-pkg"), "deinstall ok installed");
	assert.equal(g.status("user-pkg"), "install ok half-configured");
});
