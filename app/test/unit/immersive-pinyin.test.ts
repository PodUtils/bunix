// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { fork, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { test } from "node:test";

// Select an installed Text Services profile for this Windows session.
// The flags omit the option that saves the choice for later sessions.
const profiles = `
using System;
using System.Runtime.InteropServices;

[StructLayout(LayoutKind.Sequential)]
public struct Profile {
    public uint kind;
    public ushort language;
    public Guid service, profile, category;
    public IntPtr substitute;
    public uint capabilities;
    public IntPtr layout;
    public uint flags;
}

[ComImport, Guid("71c6e74c-0f28-11d8-a82a-00065b84435c"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface ITfInputProcessorProfileMgr {
    [PreserveSig] int ActivateProfile(uint kind, ushort language, ref Guid service, ref Guid profile, IntPtr layout, uint flags);
    // Keep the native method order up to GetActiveProfile.
    void DeactivateProfile();
    void GetProfile();
    void EnumProfiles();
    void ReleaseInputProcessor();
    void RegisterProfile();
    void UnregisterProfile();
    [PreserveSig] int GetActiveProfile(ref Guid category, out Profile profile);
}

public class InputProfiles {
    readonly ITfInputProcessorProfileMgr manager = (ITfInputProcessorProfileMgr)Activator.CreateInstance(
        Type.GetTypeFromCLSID(new Guid("33c53a50-f456-4884-b049-85fd643ecfed")));
    static Guid keyboard = new Guid("34745c63-b2f0-4784-8b67-5e12c8701a31");
    const uint ForSession = 0x20000000, EnableProfile = 1, AllowLanguageChange = 4;
    static void Check(int hr, string operation) {
        if (hr != 0) throw new Exception(operation + " returned HRESULT 0x" + hr.ToString("X8"));
    }
    public Profile Current() {
        Profile profile;
        Check(manager.GetActiveProfile(ref keyboard, out profile), "GetActiveProfile");
        if (profile.kind != 1 && profile.kind != 2) throw new Exception("Cannot restore this input profile");
        return profile;
    }
    public void Activate(Profile profile, bool enable) {
        Check(manager.ActivateProfile(profile.kind, profile.language, ref profile.service, ref profile.profile,
            profile.layout, ForSession | AllowLanguageChange | (enable ? EnableProfile : 0)), "ActivateProfile");
    }
    public Profile Pinyin() {
        return new Profile { kind = 1, language = 0x0804,
            service = new Guid("81d4e9c9-1d3b-41bc-9e6c-4b40bf79e35e"),
            profile = new Guid("fa550b04-5ad7-411f-a5ac-ca038ec515d7") };
    }
}`;

function exitStatus(child: ChildProcess): Promise<number | null> {
	return once(child, "close").then(([code]) => code);
}

test("type with the registered Microsoft Pinyin profile in locked Edge", {
	skip: process.platform !== "win32" || process.env.GITHUB_ACTIONS !== "true" || process.env.IMMERSIVE_PINYIN !== "1",
	timeout: 900_000,
}, async t => {
	const command = `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Windows.Forms
Add-Type @'
${profiles}
'@
$profiles = New-Object InputProfiles
$before = $profiles.Current()
function Wait-Profile($requested) {
    $until = [DateTime]::UtcNow.AddSeconds(3)
    do {
        [System.Windows.Forms.Application]::DoEvents()
        $current = $profiles.Current()
        if ($current.kind -eq $requested.kind -and $current.service -eq $requested.service -and $current.profile -eq $requested.profile -and ($requested.kind -eq 1 -or $current.layout -eq $requested.layout)) { return $true }
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $until)
    return $false
}
$target = $profiles.Pinyin()
try {
    $profiles.Activate($target, $true)
    $active = Wait-Profile $target
    if (!$active) {
        $profiles.Activate($target, $true)
        $active = Wait-Profile $target
    }
    [Console]::Out.WriteLine("The input helper reports Microsoft Pinyin active: " + $active)
    [void][Console]::In.ReadLine()
} finally {
    $profiles.Activate($before, $false)
    if (!(Wait-Profile $before)) { throw 'The earlier input profile did not return' }
    [Console]::Out.WriteLine("The earlier input profile is active again.")
}`;
	const surface = process.env.IMMERSIVE_PINYIN_SURFACE ?? "terminal";
	assert.ok(["terminal", "desktop"].includes(surface));
	const matrix = fork("app/test/immersive.ts", ["layouts-" + surface], {
		execArgv: [], stdio: ["ignore", "inherit", "inherit", "ipc"], signal: t.signal,
	});
	const finished = exitStatus(matrix);
	try {
		const [message] = await Promise.race([
			once(matrix, "message"),
			finished.then(code => { throw new Error("The matrix ended before the Pinyin field opened: " + code); }),
		]);
		assert.equal(message, "pinyin-field-focused");
		const helper = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-STA", "-EncodedCommand",
			Buffer.from(command, "utf16le").toString("base64")], { stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
		const restored = exitStatus(helper);
		const lines = createInterface({ input: helper.stdout });
		lines.on("line", line => console.log(line));
		try {
			const [active] = await Promise.race([
				once(lines, "line", { signal: AbortSignal.timeout(25_000) }),
				restored.then(code => { throw new Error("The profile helper ended before input: " + code); }),
			]);
			assert.match(active, /^The input helper reports Microsoft Pinyin active: (True|False)$/i);
			matrix.send("profile-requested");
			assert.equal(await finished, 0, "the Linux input checks must pass");
		} finally {
			helper.stdin.end();
			assert.equal(await restored, 0, "restore the earlier input profile");
			lines.close();
		}
	} finally {
		if (matrix.exitCode === null && matrix.signalCode === null) matrix.kill();
		await finished;
	}
});
