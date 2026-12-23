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
	const url = (p) => at(`packs/${p.file}`);
	const offers = shipped.filter((p) => p.load === "use")
		.map((p) => ({ url: url(p), abi: p.abi, marks: p.marks }));
	const packs = { ...options.packs, offers: [...(options.packs?.offers ?? []), ...offers] };
	const vm = await create({ ...options, packs });
	for (const p of shipped) {
		if (p.load === "start") {
			WebAssembly.compileStreaming(fetch(url(p)))
				.then((module) => vm.addPacks([module]))
				.catch((error) => log(`a pack did not load: ${error}`));
		}
	}
	return vm;
}
