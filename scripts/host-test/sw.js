// SPDX-License-Identifier: 0BSD
// As the service worker of the product: it adds the headers of isolation to
// the page and to the scripts. The large files go past it.
const own = /\/(|index\.html|test\.js|worker\.js)$/;
addEventListener("install", () => skipWaiting());
addEventListener("activate", (e) => e.waitUntil(clients.claim()));
addEventListener("fetch", (e) => {
	const u = new URL(e.request.url);
	if (e.request.method !== "GET" || !u.href.startsWith(registration.scope) || !own.test(u.pathname)) return;
	e.respondWith(fetch(e.request).then((r) => {
		const headers = new Headers(r.headers);
		headers.set("cross-origin-opener-policy", "same-origin");
		headers.set("cross-origin-embedder-policy", "require-corp");
		headers.set("cross-origin-resource-policy", "same-origin");
		return new Response(r.body, { status: r.status, statusText: r.statusText, headers });
	}));
});
