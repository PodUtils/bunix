#!/usr/bin/env node
// SPDX-License-Identifier: 0BSD
// Say above the header of a site that it is for tests.   label-testing.mjs INDEX.HTML
// The look of the line is in design/css/base.css, and the demo of the design has it too, so that the tests of the sizes see it.
import { readFileSync, writeFileSync } from "node:fs";

const at = '<header id="top">';
const text = '<p id="testing"><b>Test version.</b> An update can make this Linux and its files unusable. Do not keep anything here that you need. <a href="https://github.com/PodUtils/bunix">What is this?</a></p>\n';

export function labelled(page) {
	if (page.split(at).length !== 2) throw new Error("the page has no place for the text");
	return page.replace(at, () => text + at);
}

if (import.meta.main) {
	const file = process.argv[2];
	try {
		writeFileSync(file, labelled(readFileSync(file, "utf8")).replace("<title>", "<title>Test version: "));
	} catch (e) {
		console.error(`label-testing: ${file}: ${e.message}`);
		process.exit(1);
	}
}
