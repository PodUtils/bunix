// SPDX-License-Identifier: 0BSD
// Optional browser-test preload for hosts with a 2 GiB limit per file.
// The page probes 4 GB of space. Return a quota error for the oversized
// probe so the host does not terminate Chromium with SIGXFSZ.
import { Chrome } from "../chrome.ts";

const launch = Chrome.launch.bind(Chrome);
Chrome.launch = async (...args) => {
	const browser = await launch(...args);
	await browser.ctx.addInitScript(`(() => {
		const proto = FileSystemFileHandle.prototype, create = proto.createWritable;
		proto.createWritable = async function(...args) {
			const out = await create.apply(this, args);
			if (this.name === "room") {
				const truncate = out.truncate.bind(out);
				out.truncate = size => size > 2147483648
					? Promise.reject(new DOMException("per-file limit", "QuotaExceededError"))
					: truncate(size);
			}
			return out;
		};
	})()`);
	return browser;
};
