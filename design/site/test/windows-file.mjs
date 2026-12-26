// SPDX-License-Identifier: 0BSD
// Open a test file with the launcher registered for this installation of bunix.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";

export async function openWindowsFile(profile, file) {
	const read = String.raw`
$ErrorActionPreference = 'Stop'
$classes = 'Registry::HKEY_CLASSES_ROOT'
$explorer = 'Registry::HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts'
$openWith = foreach ($key in @("$classes\.bunix\OpenWithProgids", "$explorer\.bunix\OpenWithProgids")) {
    $handlers = Get-Item -LiteralPath $key -ErrorAction SilentlyContinue
    if ($handlers) { $handlers.GetValueNames() }
}
# An app can advertise an extension in its registered capabilities.
$capabilities = foreach ($hive in @('HKEY_CURRENT_USER', 'HKEY_LOCAL_MACHINE')) {
    $base = "Registry::$hive"
    $apps = Get-Item -LiteralPath "$base\Software\RegisteredApplications" -ErrorAction SilentlyContinue
    if (!$apps) { continue }
    foreach ($name in $apps.GetValueNames()) {
        $path = $apps.GetValue($name)
        if ($path -isnot [string] -or !$path) { continue }
        $files = Get-Item -LiteralPath "$base\$path\FileAssociations" -ErrorAction SilentlyContinue
        if ($files) { $files.GetValue('.bunix') }
    }
}
foreach ($id in (@($openWith) + @($capabilities) | Sort-Object -Unique)) {
    if (!$id) { continue }
    $verb = Get-Item -LiteralPath "$classes\$id\shell\open\command" -ErrorAction SilentlyContinue
    if ($verb) { $verb.GetValue('') }
}`;
	const { stdout } = await promisify(execFile)("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", read], { windowsHide: true });
	const root = await realpath(join(profile, "Default", "Web Applications"));
	const browser = await realpath(process.env.CHROME);
	const proxy = /^msedge\.exe$/i.test(basename(browser)) ? await realpath(join(dirname(browser), "msedge_proxy.exe")).catch(() => null) : null;
	const commands = stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
	let identified = 0, found = 0;
	for (const line of commands) {
		const match = /^(?:"([^"]+\.exe)"|(\S+\.exe))\s+(.*)$/i.exec(line);
		const appId = match && /(?:^|\s)--app-id="?([a-p]{32})"?(?:\s|$)/.exec(match[3])?.[1];
		if (!appId) continue;
		// This fresh profile contains only the app installed by the test.
		const resources = await stat(join(root, "Manifest Resources", appId)).catch(() => null);
		if (!resources?.isDirectory()) continue;
		identified++;
		const launcher = await realpath(match[1] ?? match[2]).catch(() => null);
		if (!launcher) continue;
		found++;
		const local = relative(root, launcher);
		const inside = local && !isAbsolute(local) && local !== ".." && !local.startsWith(".." + sep);
		if (!inside && !(proxy && relative(proxy, launcher) === "")) continue;
		const child = spawn(launcher, ["--user-data-dir=" + profile, "--profile-directory=Default", "--app-id=" + appId, file], { stdio: "ignore" });
		await once(child, "spawn");
		child.unref();
		return;
	}
	assert.fail(`No matching Windows file launcher. Registered commands: ${commands.length}. For this app: ${identified}. Executables found: ${found}.`);
}
