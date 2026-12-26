// SPDX-License-Identifier: 0BSD
// The operations of the guest that setup needs: settings, packages, checks.
// It is the same one program as for a save (guest-ops.ts), but these write
// lines while they work: progress as JSON, and what the package manager says.
// Shell lines from a setup file run in a process of their own, as the user of
// Linux.

import { CodedError, type Code } from "../../../mem/src/codes.ts";
import type { Machine } from "../../../mem/src/machine.ts";
import type { Note } from "../disks.ts";
import type { GuestAgent } from "../release.ts";
import type { RunEnd, RunOrder } from "../run-lines.ts";
import { finish, unfinished, type Finish } from "./left.ts";
import { ADD_PACKAGES } from "./add-packages.ts";
import { RESUME } from "./resume.ts";
import { packageName } from "./recipe.ts";

export type SetupOp = "settings" | "install" | "remove" | "check" | "try";
export interface SetupAnswer {
	op: SetupOp;
	ok: boolean;
	ms: number;
	faults: { step: string; code: string; exit?: number }[];
	/** install: NAME=VERSION of each package that was asked for. */
	packages?: string[];
	/** remove: programs that the user installed by hand and that need one of these. Then nothing was removed. */
	needed?: string[];
}

/** What a fault of the guest is for the page: "network" passes by itself, "full" needs the user. Any other one is "guest-refused". */
const CODES: Record<string, Code> = { network: "content-offline", full: "disk-full" };

/** A refusal of the guest that names the steps which did not work. */
export class Refusal extends CodedError {
	readonly steps: string[];
	readonly needed: string[];
	constructor(a: SetupAnswer) {
		super(CODES[a.faults[0]?.code ?? ""] ?? "guest-refused", `${a.op}: ${a.faults.map((x) => `${x.step} ${x.code} ${x.exit ?? ""}`.trim()).join(", ")}`);
		this.steps = a.faults.map((f) => f.step);
		this.needed = a.needed ?? [];
	}
}

/**
 * The programs that the user has installed by hand and that apt would take
 * along when these packages go. Newer images look for them by themselves
 * (guest-packages, "needed"), but a machine keeps its image for ever. The
 * others need nothing: pacman refuses, and apk keeps the package. The packages
 * of the image stay anyway; the first images have no list of them.
 */
const TAKES = `command -v apt-get >/dev/null || exit 0
d=$(mktemp -d) && trap 'rm -rf "$d"' EXIT
bare() { sed 's/:.*//' | LC_ALL=C sort -u; }
l=/usr/lib/podos/image-packages && [ -s $l ] || l=/dev/null
printf '%s\\n' "$@" | grep -vxFf $l | bare >"$d/asked"
[ -s "$d/asked" ] || exit 0
apt-get -s --auto-remove remove $(cat "$d/asked") | awk '$1 == "Remv" { print $2 }' | bare >"$d/plan"
apt-mark showmanual | bare >"$d/manual"
LC_ALL=C comm -12 "$d/plan" "$d/manual" | LC_ALL=C comm -23 - "$d/asked"`;

/** Which of these packages are in Linux, as its package manager says it. */
const THERE = `for p; do
	if command -v dpkg-query >/dev/null; then dpkg-query -W -f '\${db:Status-Abbrev}\\n' "$p" 2>/dev/null | grep -q '^.i'
	elif command -v pacman >/dev/null; then pacman -Qq "$p" >/dev/null 2>&1
	else apk info -e "$p" >/dev/null 2>&1
	fi && echo "$p"
done
exit 0`;

let count = 0;

async function stream(m: Machine, order: Omit<RunOrder, "id">, line: (fd: 1 | 2, value: string) => void): Promise<RunEnd> {
	const id = ++count;
	const listen = (e: Event) => {
		const n = (e as CustomEvent<Note>).detail;
		if (n.t === "line" && n.id === id) line(n.fd, n.line);
	};
	m.addEventListener("note", listen);
	try {
		return await m.ask<RunEnd>("run", { ...order, id } satisfies RunOrder);
	} finally {
		m.removeEventListener("note", listen);
	}
}

export class SetupOps {
	readonly #agent: GuestAgent;
	readonly #machine: () => Machine;
	/** Each line that is no progress and no result. */
	onLine: (line: string) => void = () => {};

	constructor(agent: GuestAgent, machine: () => Machine) {
		this.#agent = agent;
		this.#machine = machine;
	}

	can(op: SetupOp | "manual"): boolean {
		return Object.hasOwn(this.#agent.limits, op);
	}

	/** Ask apt for the names before the first write by dpkg. */
	async removePlan(names: string[]): Promise<string[]> {
		const m = this.#machine();
		const script = `set -eu
export LC_ALL=C
command -v apt-get >/dev/null || exit 0
for p do
  shift
  grep -Fxq -- "\${p%%:*}" /usr/lib/podos/image-packages || set -- "$@" "$p"
done
[ "$#" -gt 0 ] || exit 0
plan=$(apt-get -s -o APT::Get::Purge=false --auto-remove remove -- "$@")
manual=$(apt-mark showmanual)
removing=$(printf '%s\\n' "$plan" | awk '$1 == "Remv" {print $2}')
asked=$(printf '%s\\n' "$@" | sed 's/:.*//')
printf '%s\\n' "$removing" | awk -v manual="$manual" -v asked="$asked" '
  BEGIN {n=split(manual,a,"\\n"); for(i=1;i<=n;i++){sub(/:.*/,"",a[i]); keep[a[i]]=1}
         n=split(asked,a,"\\n"); for(i=1;i<=n;i++) delete keep[a[i]]}
  NF {name=$1; sub(/:.*/,"",name); if(keep[name]) print "needed " $1; else print $1}'`;
		const r = await m.exec({ file: "/bin/sh", args: ["-c", script, "sh", ...names], timeout: 120_000 });
		if (r.exitCode !== 0) throw new CodedError("guest-refused", r.stderr.slice(-600));
		const removing = r.stdout.trim().split("\n").filter(Boolean);
		const needed = removing.filter((p) => p.startsWith("needed ")).map((p) => p.slice(7));
		if (needed.length) throw new Refusal({ op: "remove", ok: false, ms: 0, faults: [{ step: "remove", code: "needed" }], needed });
		if (!removing.every(packageName)) throw new CodedError("guest-refused", "Linux returned an invalid package name");
		return removing;
	}

	/** Stream dpkg output so a tab can show progress before the command ends. */
	async #packages(op: "install" | "remove", names: string[], script: string, args: string[], part: (n: number) => void): Promise<string[]> {
		if (!names.every(packageName)) throw new CodedError("guest-refused", "Invalid package name.");
		let reply = "", detail = "", fault: Code = "guest-refused";
		const retained: string[] = [];
		const end = await stream(this.#machine(), { file: "/bin/sh", args: ["-c", script, "sh", ...args], silence: 300_000 }, (fd, line) => {
			const progress = fd === 1 && /^(dlstatus|pmstatus):.*?:([0-9.]+):/.exec(line);
			if (progress) {
				const value = Math.min(1, Number(progress[2]) / 100);
				if (Number.isFinite(value)) part(op === "remove" ? value : progress[1] === "dlstatus" ? value * 0.4 : 0.4 + value * 0.6);
			} else if (fd === 1 && line.startsWith("keep ")) retained.push(line.slice(5));
			else if (fd === 1) reply = line;
			else {
				detail = (detail + "\n" + line).slice(-1200);
				if (/no space left|not enough free space/i.test(line)) fault = "disk-full";
				else if (fault === "guest-refused" && /could not resolve|temporary failure resolving|could not connect|connection (refused|timed out)/i.test(line)) fault = "content-offline";
				this.onLine(line);
			}
		});
		if (end.code !== 0 || end.silent) throw new CodedError(fault, detail.trim() || `Linux could not finish the ${op} request.`);
		if (reply === "other") await this.run(op, names, part);
		else if (reply !== "done") throw new CodedError("guest-silent", `Linux did not confirm the ${op} request.`);
		return retained;
	}

	async resumeRemoval(names: string[], allowed: string[], part: (n: number) => void): Promise<string[]> {
		if (!allowed.every(packageName)) throw new CodedError("guest-refused", "Invalid name in the saved removal.");
		return this.#packages("remove", names, RESUME, [...names, "--", ...allowed], part);
	}

	async installPackages(names: string[], part: (n: number) => void): Promise<void> {
		await this.#packages("install", names, ADD_PACKAGES, names, part);
	}

	/** A manual package list can be much longer than a progress line. Read the complete result. */
	async manual(): Promise<string[] | null> {
		if (!this.can("manual")) return null;
		const limit = this.#agent.limits.manual!;
		const r = await this.#machine().exec({ file: this.#agent.path, args: ["--limit", String(limit), "manual"], timeout: (limit + 35) * 1000 });
		const a = json(r.stdout.trim());
		if (r.exitCode !== 0 || a?.ok !== true || !Array.isArray(a.packages) || !a.packages.every((p) => typeof p === "string" && packageName(p))) {
			throw new CodedError("guest-refused", "Linux could not list its manually installed packages");
		}
		return a.packages as string[];
	}

	/** Linux itself says which of these packages it has. */
	async present(names: string[], timeout = 60_000): Promise<string[]> {
		const r = await this.#machine().exec({ file: "/bin/sh", args: ["-c", THERE, "sh", ...names], timeout });
		if (r.exitCode !== 0) throw new CodedError("guest-silent", `the look at the packages ended with ${r.exitCode}: ${r.stderr.slice(-300)}`);
		return r.stdout.split("\n").filter(Boolean);
	}

	/** What a cut left is finished, before anything else (left.ts). */
	finish(how: Finish): Promise<string> {
		return finish(this.#machine(), how);
	}

	unfinished(): ReturnType<typeof unfinished> {
		return unfinished(this.#machine());
	}

	/** The login shell and working directory come from the user's Linux account. */
	async command(line: string): Promise<void> {
		const m = this.#machine();
		const end = await stream(m, { file: "/bin/su", args: ["-l", "-c", line, "user"], silence: Infinity }, (_, s) => this.onLine(s));
		if (end.code !== 0 || end.silent) throw new CodedError("guest-refused", `command ended with ${end.code ?? "a signal"}`);
	}

	/** Switch something on or off, as root. */
	async order(program: string[]): Promise<void> {
		const end = await stream(this.#machine(), { file: "/usr/bin/env", args: program, silence: 120_000 }, (_, s) => this.onLine(s));
		if (end.code !== 0 || end.silent) throw new CodedError("guest-refused", `${program[0]} ended with ${end.code ?? "a signal"}`);
	}

	/** `limit` is the longest silence. A working package manager may take minutes. */
	async run(op: SetupOp, args: string[], on: (part: number) => void = () => {}): Promise<SetupAnswer> {
		const limit = this.#agent.limits[op];
		if (limit === undefined) throw new CodedError("guest-refused", `the system has no operation ${op}`);
		if (op === "remove") {
			const r = await this.#machine().exec({ file: "/bin/sh", args: ["-c", TAKES, "sh", ...args], timeout: 120_000 }), needed = r.stdout.split("\n").filter(Boolean);
			if (r.exitCode !== 0) throw new CodedError("guest-silent", `the look before the removal ended with ${r.exitCode}: ${r.stderr.slice(-300)}`);
			if (needed.length) throw new Refusal({ op, ok: false, ms: 0, faults: [{ step: "remove", code: "needed" }], needed });
		}
		let answer: SetupAnswer | null = null;
		const end = await stream(this.#machine(), { file: this.#agent.path, args: ["--limit", String(limit), op, ...args], silence: limit * 1000 }, (fd, line) => {
			const x = fd === 1 ? json(line) : null;
			if (x && typeof x.at === "number" && typeof x.of === "number") on(x.of ? x.at / x.of : 0);
			else if (x && x.op === op && typeof x.ok === "boolean") answer = x as unknown as SetupAnswer;
			else this.onLine(line);
		});
		const a = answer as SetupAnswer | null;
		if (!a) throw new CodedError("guest-silent", end.silent ? `${op}: no word for ${limit} s` : `${op}: exit ${end.code} without a result`);
		// A program that broke or hung after its result has not done its work.
		if (a.ok && (end.silent || end.code !== 0)) throw new CodedError("guest-silent", `${op}: ${end.silent ? `no end for ${limit} s` : `exit ${end.code}`} after a good result`);
		if (a.ok) return a;
		throw new Refusal(a);
	}
}

function json(line: string): Record<string, unknown> | null {
	if (!line.startsWith("{")) return null;
	try {
		return JSON.parse(line) as Record<string, unknown>;
	} catch {
		return null;
	}
}
