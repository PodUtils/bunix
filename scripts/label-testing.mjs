#!/usr/bin/env node
// SPDX-License-Identifier: 0BSD
// Say on the first page of a site that it is for tests.   label-testing.mjs INDEX.HTML
import { readFileSync, writeFileSync } from "node:fs";
const file = process.argv[2], at = '<ul class="facts">';
const text = '<p class="lead"><b>Test version.</b> An update can make this Linux and its files unusable. Do not keep anything here that you need. <a href="https://github.com/PodUtils/bunix">What is this?</a></p>\n\t\t';
const page = readFileSync(file, "utf8");
if (page.split(at).length !== 2) {
	console.error(`label-testing: ${file} has no place for the text`);
	process.exit(1);
}
writeFileSync(file, page.replace(at, () => text + at).replace("<title>", "<title>Test version: "));
