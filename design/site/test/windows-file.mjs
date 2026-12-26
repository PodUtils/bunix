// SPDX-License-Identifier: 0BSD
// Open a test file with the launcher registered for this installation of bunix.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";

export async function openWindowsFile(profile, file) {
	const read = String.raw`
$ErrorActionPreference = 'Stop'
$classes = 'Registry::HKEY_CURRENT_USER\Software\Classes'
$handlers = Get-Item -LiteralPath "$classes\.bunix\OpenWithProgids"
foreach ($id in $handlers.GetValueNames()) {
    if (!$id) { continue }
    $verb = Get-Item -LiteralPath "$classes\$id\shell\open\command" -ErrorAction SilentlyContinue
    if ($verb) { $verb.GetValue('') }
}`;
	const { stdout } = await promisify(execFile)("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", read], { windowsHide: true });
	const root = await realpath(join(profile, "Default", "Web Applications"));
	for (const line of stdout.split(/\r?\n/)) {
		const match = /^"([^"]+\.exe)"\s+(.*)$/i.exec(line.trim());
		const appId = match && /(?:^|\s)--app-id=([a-p]{32})(?:\s|$)/.exec(match[2])?.[1];
		if (!appId) continue;
		const launcher = await realpath(match[1]).catch(() => null);
		if (!launcher) continue;
		const local = relative(root, launcher);
		if (!local || isAbsolute(local) || local === ".." || local.startsWith(".." + sep)) continue;
		// Use only the test profile and its own saved file as launch arguments.
		const child = spawn(launcher, ["--user-data-dir=" + profile, "--profile-directory=Default", "--app-id=" + appId, file], { stdio: "ignore" });
		await once(child, "spawn");
		child.unref();
		return;
	}
	assert.fail("Windows has no .bunix launcher for this installed app in the test profile.");
}
