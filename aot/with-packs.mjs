// SPDX-License-Identifier: 0BSD
// The SDK of unkernel with packs: createKernel() of this file has the options
// of upstream, and gets its packs from the directory `packs` beside it. The
// machine never waits for a pack. sdk.sh makes such a directory: there this
// file is web.mjs, and the web.mjs of the SDK is sdk.mjs.
import { createKernel as create } from "./sdk.mjs";

export * from "./sdk.mjs";

const at = (f) => new URL(f, import.meta.url).href;

/** `?packs=0` after the name of this file: without packs. */
export async function createKernel(options = {}) {
	if (new URL(import.meta.url).searchParams.get("packs") === "0") return create(options);
	const log = options.log ?? (() => {});
	const { packs } = await (await fetch(at("packs/packs.json"))).json();
	const url = (p) => at(`packs/${p.file}`);
	const now = packs.filter((p) => p.load === "start").map((p) => WebAssembly.compileStreaming(fetch(url(p))));
	for (const p of now) p.catch(() => {});
	const offers = packs.filter((p) => p.load === "use").map((p) => ({ url: url(p), abi: p.abi, marks: p.marks }));
	const vm = await create({ ...options, packs: { offers } });
	for (const p of now) p.then((m) => vm.addPacks([m]), (e) => log(`a pack did not load: ${e}`));
	return vm;
}
