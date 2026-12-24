// SPDX-License-Identifier: 0BSD
// The script of the page w/MACHINE/APP/ (entry.ts). It is in p/BUILD/ of the site.

import { openWindowPage } from "./entry.ts";

const page = await openWindowPage(document.body, new URL("../../", import.meta.url));
// For the tests, as "bunix" of the page.
Object.assign(window, { program: page });
