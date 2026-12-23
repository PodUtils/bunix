#!/usr/bin/env node
// SPDX-License-Identifier: 0BSD
// Say in the header of a site that it is for tests.   label-testing.mjs INDEX.HTML
import { readFileSync, writeFileSync } from "node:fs";
const file = process.argv[2], at = "</header>";
const text = '<p id="testing" style="margin:0 0 0 auto;max-width:36rem;font-size:.85rem;line-height:1.35"><b>Test version.</b> An update can make this Linux and its files unusable. Do not keep anything here that you need. <a href="https://github.com/PodUtils/bunix">What is this?</a></p>';
const page = readFileSync(file, "utf8");
if (page.split(at).length !== 2) {
	console.error(`label-testing: ${file} has no place for the text`);
	process.exit(1);
}
writeFileSync(file, page.replace(at, () => text + at).replace("<title>", "<title>Test version: "));
