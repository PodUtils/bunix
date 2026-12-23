// SPDX-License-Identifier: 0BSD
// Puts the setup programs of test/kit/ into a guest whose image does not have
// them yet, at each start of a setup. An image that has them needs nothing.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Release } from "../src/release.ts";

/** What the descriptor of such an image must say (NAME.kwroot.json, agent.limits): the longest silence of each operation in seconds. */
export const LIMITS = { settings: 300, install: 900, remove: 600, check: 180, try: 150 };

const file = (name: string) => Buffer.from(readFileSync(join(import.meta.dirname, "kit", name), "utf8").replaceAll("@UID@", "1000")).toString("base64");
const SCRIPT = `set -e
cd /usr/lib/podos
grep -q guest-packages guest && exit 0
echo ${file("guest-packages")} | base64 -d >guest-packages
echo ${file("guest-settings")} | base64 -d >guest-settings
chmod 755 guest-packages guest-settings
awk '{ print } /^op=/ && !n++ { print "case $op in install|remove|check|try) exec /usr/lib/podos/guest-packages \\"$@\\" ;; settings) shift; exec /usr/lib/podos/guest-settings \\"$@\\" ;; esac" }' guest >guest.new
chmod 755 guest.new && mv guest.new guest && sync`;

/** The start of a page that sets a Linux up. `more`: other hooks of the test, as JavaScript. */
export const kitHooks = (r: Release, more = ""): string => ("settings" in r.systems[r.system]!.agent.limits && !process.env.KIT ? "" : `globalThis.bunixTest = { ...globalThis.bunixTest, started: async (m) => {
	const r = await m.exec({ file: "/bin/sh", args: ["-c", ${JSON.stringify(SCRIPT)}], timeout: 60000 });
	if (r.exitCode !== 0) throw new Error("the kit: " + r.stdout + r.stderr);
} };\n`) + more;
