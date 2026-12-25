// SPDX-License-Identifier: 0BSD
// The page of the demo: the page of the product with one more view (several
// machines) and a line that says what it is.   node design/demo/page.ts OUT

import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// @ts-expect-error: a script without types
import { labelled } from "../../scripts/label-testing.mjs";
import { scenePage } from "../scene/build.ts";

const HOME = `	<section id="home" aria-label="Your computers"><h1>Your computers</h1>
		<div class="machine-first"><p class="quiet" id="home-what"></p><h2 id="home-name"></h2><p class="full-name" id="home-full"></p><p id="home-when"></p><p class="row"><button id="home-wake" class="main">Wake Linux</button> <button id="home-new" class="plain">Set up another Linux</button></p></div>
		<ul class="machines" id="home-list"></ul>
	</section>

`, NOTE = `<p id="demo-note">This page shows the design of bunix. Linux itself runs on <a href="https://bunix.ajam.dev">bunix.ajam.dev</a>. <button class="plain" id="demo-theme">Light or dark</button></p>

`;
let page = readFileSync(join(import.meta.dirname, "../../app/page/index.html"), "utf8");
for (const [from, to] of [
	// The keys that wait for Linux: there is none here.
	['<script src="%BASE%keys-early.js"></script>\n', ""],
	['<script type="module" src="%BASE%app.js"></script>', '<meta name="robots" content="noindex">\n<script type="module" src="demo.js"></script>'],
	["%BASE%atkinson.woff2", "atkinson.woff2"], ["%BASE%familjen.woff2", "familjen.woff2"], ["%BASE%app.css", "bunix.css"], ['<link rel="manifest" href="manifest.webmanifest">\n', ""],
	['	<section id="steps"', `${HOME}	<section id="steps"`], ['<footer id="bar">', `${NOTE}<footer id="bar">`],
] as const) {
	if (!page.includes(from)) throw new Error(`the page has no ${from.slice(0, 40)}`);
	page = page.replace(from, to);
}
if (page.includes("%BASE%")) throw new Error(`the page needs a file that the demo does not have: ${/%BASE%[^"]*/.exec(page)![0]}`);
const out = process.argv[2]!;
const scene = scenePage(labelled(page), ["debian-desktop", "debian-simple", "debian-terminal", "alpine-terminal", "arch-terminal", "ubuntu-terminal"], "debian-desktop");
for (const f of scene.files) cpSync(f.path, join(out, f.name));
writeFileSync(join(out, "index.html"), scene.page.replaceAll("%BASE%", ""));
