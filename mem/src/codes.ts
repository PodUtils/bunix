// SPDX-License-Identifier: 0BSD
// What can go wrong, as stable codes. The parts give a code and a detail for
// a report. Only the page has sentences, in a table for each language, and
// nobody decides anything by the words of a message.
//
// The SDK of unkernel and the browser have messages and no codes. This file
// is the one place that reads them.

export const CODES = [
	// Why a saved machine is not used.
	"snapshot-none", "snapshot-unwanted", "snapshot-damaged", "snapshot-old", "snapshot-other-disk",
	"snapshot-other-kernel", "snapshot-other-abi", "snapshot-other-cpus", "snapshot-other-memory",
	// Why a machine cannot be saved now.
	"guest-works", "task-busy", "task-stopped", "device-busy", "save-cancelled",
	// The image and other content of the site.
	"content-offline", "content-damaged", "content-missing",
	// The disk.
	"disk-in-use", "disk-none", "disk-damaged", "disk-unsupported", "disk-other", "disk-full", "disk-failed", "disk-away", "disk-ask", "disk-changed",
	// The machine.
	"no-memory", "guest-ended", "guest-fault", "guest-refused", "guest-silent", "fewer-cpus", "worker-failed", "protocol", "release-old", "machine-gone", "state",
	"unknown",
] as const;
export type Code = (typeof CODES)[number];

/** A failure as plain data, for messages between workers. */
export interface Fault {
	code: Code;
	/** For a report: not for decisions, and not for the user. */
	detail: string;
}

export class CodedError extends Error {
	readonly code: Code;
	readonly detail: string;
	constructor(code: Code, detail: string, options?: ErrorOptions) {
		super(`${code}: ${detail}`, options);
		this.name = "CodedError";
		this.code = code;
		this.detail = detail;
	}
}

/** The end of a kernel after a save, in the words of the SDK. */
export const SDK_STOPPED = "stopped after a snapshot";

const NAMES: Record<string, Code> = {
	DiskInUseError: "disk-in-use", NoDiskError: "disk-none", CorruptDiskError: "disk-damaged", UnsupportedDiskError: "disk-unsupported",
	WrongMachineError: "disk-other", OtherBaseError: "disk-changed", DiskExistsError: "state",
	QuotaExceededError: "disk-full", AbortError: "save-cancelled",
};
/** Messages of the SDK (js/core/kernel.ts, instance.ts) and of V8, in the order of the test. */
const WORDS: [RegExp, Code][] = [
	[/:[Tt] did not park/, "task-stopped"], [/did not park/, "task-busy"], [/in flight|errno -?\d+/, "device-busy"],
	[/could not allocate|out of memory|allocation failed|cannot allocate|memory\.grow/i, "no-memory"],
	[/the snapshot has \d+ CPUs?, this machine has \d+/i, "snapshot-other-cpus"],
	// SnapFile (snapfile.ts).
	[/^snapshot: (frame|a page|the meta|the file)/, "snapshot-damaged"],
	[/written after the snapshot|was not in the snapshot/, "snapshot-old"],
	[/saved by another kernel build|unsupported version/, "snapshot-other-kernel"],
	[/Failed to fetch|NetworkError|network error|Load failed/i, "content-offline"],
	[/kernel has ended|kernel is not running/, "guest-ended"],
];

export function faultOf(e: unknown): Fault {
	if (e instanceof CodedError) return { code: e.code, detail: e.detail };
	const o = e as { code?: unknown; detail?: string; name?: string; message?: string } | null, detail = o?.message ?? String(e);
	// An error that went through a message as plain data.
	if (typeof o?.code === "string" && (CODES as readonly string[]).includes(o.code)) return { code: o.code as Code, detail: o.detail ?? detail };
	// A failed SDK commit keeps the storage error as its cause.
	if (e instanceof Error && e.name === "SnapshotCommitError" && e.cause instanceof Error && e.cause.name === "QuotaExceededError") {
		return { code: "disk-full", detail };
	}
	const code = NAMES[o?.name ?? ""] ?? WORDS.find(([re]) => re.test(detail))?.[1] ?? "unknown";
	return { code, detail };
}

export const codeOf = (e: unknown): Code => faultOf(e).code;
export const asError = (f: Fault): CodedError => new CodedError(f.code, f.detail);
