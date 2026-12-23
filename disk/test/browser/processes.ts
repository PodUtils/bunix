// SPDX-License-Identifier: 0BSD
// The processes of one browser that a test started, on Linux and on Windows.
// Nothing here finds a browser by its name alone: a process counts only if it
// is a child of ours, or if its command line has our own profile directory.

import { execFile } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { promisify } from "node:util";

export const WINDOWS = process.platform === "win32";

export interface Process {
	pid: number;
	/** The type of a child process of the browser: renderer, utility, ...; empty for the browser itself. */
	type: string;
	/** Bytes that it wrote: to the medium on Linux, to files and pipes on Windows. */
	written: number;
	/** Private memory in bytes. */
	memory: number;
}

const typeOf = (line: string): string => /--type=([\w-]+)/.exec(line)?.[1] ?? "";

const text = (file: string): string => {
	try {
		return readFileSync(file, "latin1");
	} catch {
		return "";
	}
};

/** All processes in the group of `child`. */
function linux(child: number): Process[] {
	const out: Process[] = [];
	for (const n of readdirSync("/proc")) {
		if (!/^\d+$/.test(n)) continue;
		const stat = text(`/proc/${n}/stat`), rest = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
		if (Number(rest[2]) !== child || rest[0] === "Z") continue;
		out.push({
			pid: Number(n), type: typeOf(text(`/proc/${n}/cmdline`)),
			written: Number(/^write_bytes: (\d+)/m.exec(text(`/proc/${n}/io`))?.[1] ?? 0),
			memory: Number(/^Pss_Anon:\s+(\d+)/m.exec(text(`/proc/${n}/smaps_rollup`))?.[1] ?? 0) * 1024,
		});
	}
	return out;
}

interface Row {
	ProcessId: number;
	ParentProcessId: number;
	CommandLine: string | null;
	WriteTransferCount: number;
	PrivatePageCount: number;
}

const LIST = "$ErrorActionPreference='Stop'; ConvertTo-Json -Compress @(Get-CimInstance Win32_Process -Filter \"Name='msedge.exe' OR Name='chrome.exe'\" | Select-Object ProcessId,ParentProcessId,CommandLine,WriteTransferCount,PrivatePageCount)";

async function windows(child: number, profile: string): Promise<Process[]> {
	const { stdout } = await promisify(execFile)("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", LIST], { maxBuffer: 1 << 26, windowsHide: true });
	const rows = JSON.parse(stdout.trim() || "[]") as Row[], dir = profile.toLowerCase();
	return rows.filter((r) => r.ProcessId === child || (r.CommandLine ?? "").toLowerCase().includes(dir))
		.map((r) => ({ pid: r.ProcessId, type: typeOf(r.CommandLine ?? ""), written: r.WriteTransferCount, memory: r.PrivatePageCount }));
}

/** The processes of the browser with this process number and this profile. */
export const processesOf = async (child: number, profile: string): Promise<Process[]> => (WINDOWS ? windows(child, profile) : linux(child));
