// SPDX-License-Identifier: 0BSD
// Puts the first script (src/keys-early.ts) into the page itself. The page
// runs only scripts of its site, so the rule for that gets its hash.

import { createHash } from "node:crypto";

const TAG = '<script src="%BASE%keys-early.js"></script>', RULE = "script-src 'self'";

export function withEarly(page: string, code: string): string {
	for (const part of [TAG, RULE]) if (page.split(part).length !== 2) throw new Error(`the page has not one ${part}`);
	if (page.indexOf(RULE) > page.indexOf(TAG)) throw new Error("the rule for scripts comes after the first script");
	// The browser would read these as the end of the script, or as another state of it.
	if (/<\/script|<!--/i.test(code)) throw new Error("the first script cannot stand in a page");
	return page.replace(RULE, () => `${RULE} 'sha256-${createHash("sha256").update(code).digest("base64")}'`).replace(TAG, () => `<script>${code}</script>`);
}
