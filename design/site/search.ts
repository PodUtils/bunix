// SPDX-License-Identifier: 0BSD
import { searchHelp } from "./find.ts";

const build = /\/p\/([0-9a-f]{12})\/help-search\.js$/.exec(new URL(import.meta.url).pathname)?.[1];
if (build && "serviceWorker" in navigator) {
	navigator.serviceWorker.addEventListener("message", ({ data, ports }) => {
		if (data === "shell-build") ports[0]?.postMessage(build);
	});
}

const form = document.querySelector<HTMLFormElement>("#search-help");
if (form) searchHelp(form, new URL("help-search.json", import.meta.url), new URL("../../", import.meta.url));
