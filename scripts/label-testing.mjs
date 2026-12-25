#!/usr/bin/env node
// SPDX-License-Identifier: 0BSD
// Say above the header of a site that it is for tests.   label-testing.mjs INDEX.HTML
// The look of the line is in design/css/base.css, and the demo of the design has it too, so that the tests of the sizes see it.
// The service worker beside it keeps a page only with the hash of its list, so the list gets the new one.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const at = '<header id="top">';
const text = '<p id="testing"><b>Test version.</b> An update can make this Linux and its files unusable. Do not keep anything here that you need. <a href="https://github.com/PodUtils/bunix">What is this?</a></p>\n';

export function labelled(page) {
	if (page.split(at).length !== 2) throw new Error("the page has no place for the text");
	return page.replace(at, () => text + at);
}

const sha256 = (text) => createHash("sha256").update(text).digest("hex");

/** Label the page in this file, and name its new hash in sw.js. Nothing is written when one of them does not fit. */
export function label(file) {
	const old = readFileSync(file, "utf8"), page = labelled(old).replace("<title>", "<title>Test version: ");
	const worker = join(dirname(file), "sw.js"), list = readFileSync(worker, "utf8").split(sha256(old));
	if (list.length !== 2) throw new Error("sw.js does not have the hash of this page");
	writeFileSync(worker, list.join(sha256(page)));
	writeFileSync(file, page);
}

if (import.meta.main) {
	const file = process.argv[2];
	try {
		label(file);
	} catch (e) {
		console.error(`label-testing: ${file}: ${e.message}`);
		process.exit(1);
	}
}
