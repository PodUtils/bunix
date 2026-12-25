// SPDX-License-Identifier: 0BSD
// Select the setup for layered goldens when the build has layers.
// Plain builds use the same browser entry points and bundler as before.
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const app = resolve(import.meta.dirname, "..");
const { build } = createRequire(import.meta.url)(join(process.env.NODE_PATH_DIR!, "esbuild")) as typeof import("esbuild");
const variants = new Map(["work", "catalog"].map(name => [join(app, "src/setup", name + ".ts"), join(app, "systems/golden-" + name + ".ts")]));
/** Build the page entry only after a selection passes the packer's checks. */
export async function goldenApp(work: string): Promise<string> {
	const outfile = join(work, "golden-app.js");
	await build({
		entryPoints: [join(app, "src/main.ts")], outfile,
		bundle: true, format: "esm", target: "chrome137", platform: "browser", minify: true,
		legalComments: "eof", external: ["node:*"], alias: { "unkernel-sdk": join(work, "sdk/js") },
		logLevel: "warning", plugins: [{
			name: "layer-setup",
			setup(b) {
				b.onResolve({ filter: /\/(work|catalog)\.ts$/ }, args => {
					if (args.importer.startsWith(join(app, "systems/golden-"))) return;
					const path = variants.get(resolve(args.resolveDir, args.path));
					return path ? { path } : undefined;
				});
			},
		}],
	});
	return outfile;
}
