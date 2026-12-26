// SPDX-License-Identifier: 0BSD
// "Your own Linux": a file with a Linux system, or the name of a container
// image, becomes a machine of its own. A helper with the Linux of the site
// does the work, because only a Linux reads all of these forms safely; it is
// removed at the end. The result is the base of the new machine, as the image
// in a saved file is, and setup goes on with it as with any other one.

import { validLayers } from "../../systems/layers.ts";
import { newId } from "../../../disk/src/machine.ts";
import { CodedError, codeOf } from "../../../mem/src/codes.ts";
import { dropImport, holdImport } from "../import-files.ts";
import { farOf, readImportInfo, type ImportEnd, type ImportInfo, type ImportOrder } from "../import-run.ts";
import { lockName, type MachineRecord } from "../machines.ts";
import type { App } from "../main.ts";
import { part, partsOf, type Release } from "../release.ts";
import { releaseWith } from "../releases.ts";
import { onFiles } from "../store.ts";
import type { Settings } from "./recipe.ts";
import { newSetup } from "./state.ts";
import type { SetupWork } from "./work.ts";

/** What the maker needs, and the image of the site does not have. */
const TOOLS = ["python3", "erofs-utils", "xz-utils", "zstd", "bzip2"];
const HELPER = { memoryMiB: 768, diskGiB: 256 }, SILENCE = 5 * 60_000;

export type OwnStep = "helper" | "tools" | "read" | "keep";
export interface OwnView {
	step(s: OwnStep): void;
	/** Bytes of the volumes so far. */
	bytes(n: number): void;
	/** What the maker does now, and how much of it is done. */
	far(what: string, percent: number | null): void;
	line(s: string): void;
}

/** The source is no Linux that runs here. `code` is the one of the maker. */
export class NoLinux extends Error {
	readonly code: string;
	constructor(code: string, detail: string) {
		super(detail);
		this.code = code;
	}
}

/** Prefer the release default. Debian and Ubuntu can also supply the maker. */
export const helperOf = (r: Release): string | null =>
	[r.system, "debian", "ubuntu"].find((id) => r.systems[id] && Object.hasOwn(r.systems[id].agent.limits, "import")) ?? null;

/** A name as `docker pull` takes it, with all that it leaves out. Null: it is none. */
export function imageName(s: string): string | null {
	const m = /^(?:((?:[a-z0-9-]+\.)+[a-z0-9-]+(?::\d{1,5})?|localhost|[a-z0-9]+(?:-[a-z0-9]+)*:\d{1,5})\/)?([a-z0-9]+(?:[._-]+[a-z0-9]+)*(?:\/[a-z0-9]+(?:[._-]+[a-z0-9]+)*)*)(?::([A-Za-z0-9_][A-Za-z0-9._-]{0,127}))?(@sha256:[0-9a-f]{64})?$/.exec(s.trim());
	if (!m) return null;
	const [, host = "docker.io", path, tag, digest = ""] = m;
	return `${host}/${host === "docker.io" && !path!.includes("/") ? `library/${path}` : path}${digest || `:${tag ?? "latest"}`}`;
}

/** The plan of the new machine: its own base with the kernel of the site. It has no programs to choose, and none of the operations that need the package manager of the site's system. */
export function ownRelease(volumes: Parameters<typeof releaseWith>[0][], metadata: ImportInfo, system: string, newest: Release): Release {
	const info = readImportInfo(metadata);
	if (!info) throw new CodedError("content-damaged", "the distribution details are invalid");
	const [base, ...layers] = volumes;
	if (!base || !validLayers(layers.map(p => p.digest), base.digest)) throw new CodedError("content-damaged", "the system volume list is invalid");
	const fit = releaseWith(base, { system }, newest, layers);
	if (!fit) throw new CodedError("protocol", "this page cannot run it");
	const { release } = fit, { features: _, desktop: _d, ...s } = release.systems[system]!, { limits } = s.agent;
	const kept = Object.fromEntries(Object.entries(limits).filter(([op]) => !["settings", "install", "remove", "manual", "check", "try", "import"].includes(op)));
	const machine = {
		...s, title: info.title, version: info.version, family: info.id, english: true, agent: { ...s.agent, limits: kept },
		layers: layers.map(p => p.digest), layered: [],
	};
	const parts = Object.fromEntries(partsOf(machine).map(d => [d, release.parts[d]!]));
	return { ...release, title: info.title, systems: { [system]: machine }, parts };
}

export interface OwnOptions {
	app: App;
	release: Release;
	source: File | string;
	settings: Settings;
	view: OwnView;
	stop: AbortSignal;
	/** The work of setup on a machine of this record. */
	work: (r: MachineRecord) => SetupWork;
	/** For the tests: the maker in an image that does not have it yet. */
	prepare?: ((w: SetupWork) => Promise<void>) | null;
}

/** Another publisher can hold the content lock. Check current references again after it finishes. */
async function cleanAfterImport(app: App, attempts = 20): Promise<void> {
	try {
		if (await app.clean() === null && attempts > 1) {
			setTimeout(() => void cleanAfterImport(app, attempts - 1), 15_000);
		}
	} catch (e) {
		app.note(`import cleanup: ${(e as Error).message}`);
	}
}

/** Make the machine. It is on the drive with its setup when this resolves, and nothing else is left. */
export async function makeOwn({ app, release, source, settings, view, stop, work: workOn, prepare }: OwnOptions): Promise<MachineRecord> {
	const system = helperOf(release), place = newId();
	if (!system) throw new CodedError("content-missing", "the release has no maker");
	return holdImport(place, async () => {
		try {
			const end = await helper();
			stop.throwIfAborted();
			if (!end.ok) throw new NoLinux(end.code, end.detail);
			view.step("keep");
			const codec = await app.content.bytes(part(release, release.systems[system]!.runtime), "codec.wasm");
			return await app.content.hold(async () => {
				const kept = await onFiles(app.base, { t: "volumes", place, volumes: end.volumes, codec }, undefined, stop);
				const plan = ownRelease(kept, end, system, release), recipe = { format: 1 as const, system, features: [], settings };
				const id = newId();
				return navigator.locks.request(lockName(id), { signal: stop }, async () => {
					stop.throwIfAborted();
					const record = await app.machines.create({
						id, release: plan, system, own: end.id, setup: newSetup(recipe, true), name: `bunix-${end.id}-${end.version}-own`.toLowerCase(),
						title: settings.title.trim() || end.title, memoryMiB: settings.memoryMiB, diskGiB: settings.diskGiB,
					});
					if (stop.aborted) {
						await app.removeMachine(id, { setup: true });
						stop.throwIfAborted();
					}
					return record;
				}) as Promise<MachineRecord>;
			}).catch(async (error: unknown) => {
				await cleanAfterImport(app);
				throw error;
			});
		} finally {
			await dropImport(place).catch((e: Error) => app.note(`import: ${e.message}`));
		}
	});

	async function helper(): Promise<ImportEnd> {
		const id = newId();
		return navigator.locks.request(lockName(id), { signal: stop }, async () => {
			stop.throwIfAborted();
			const record = await app.machines.create({ id, release, system: system!, helper: true, setup: newSetup({ format: 1, system: system!, features: [], settings }), ...HELPER }), w = workOn(record);
			const cut = () => void w.end();
			stop.addEventListener("abort", cut, { once: true });
			try {
				stop.throwIfAborted();
				view.step("helper");
				await w.load(() => {}, stop);
				await w.start(stop);
				await prepare?.(w);
				view.step("tools");
				const m = w.session!.machine!;
				if ((await m.exec({ file: "/bin/sh", args: ["-c", "for t in python3 mkfs.erofs xz zstd bzip2; do command -v $t >/dev/null || exit 1; done"] })).exitCode !== 0) {
					try {
						await w.installPackage(...TOOLS);
					} catch (e) {
						if (codeOf(e) !== "content-offline") throw e;
						app.note(`install: ${(e as Error).message}`);
						throw new NoLinux("tools", "The helper could not download the packages it needs to read your Linux.");
					}
				}
				view.step("read");
				const listen = (e: Event) => {
					const n = (e as CustomEvent<{ t: string; bytes?: number; line?: string }>).detail;
					if (n.t !== "import") return;
					const far = farOf(n.line ?? "");
					if (far) view.far(far.what, far.percent);
					else if (n.line === undefined) view.bytes(n.bytes!);
					else view.line(n.line);
				};
				m.addEventListener("note", listen);
				return await m.ask<ImportEnd>("import", { id: 0, source, place, silence: SILENCE } satisfies ImportOrder);
			} finally {
				stop.removeEventListener("abort", cut);
				await w.end();
				await app.removeMachine(id, { setup: true }).catch((e: Error) => app.note(`the helper stays until the next visit: ${e.message}`));
			}
		}) as Promise<ImportEnd>;
	}
}
