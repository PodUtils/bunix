// SPDX-License-Identifier: 0BSD
import type { CatalogReader, Launcher } from "./catalog.ts";
import type { Icon } from "./data.ts";
import { windowRoute, windowURL, type WindowRoute } from "./routes.ts";
import { words } from "./words.ts";

const headers = {
	"Cache-Control": "no-store",
	"Cross-Origin-Opener-Policy": "same-origin",
	"Cross-Origin-Embedder-Policy": "require-corp",
	"Cross-Origin-Resource-Policy": "same-origin",
	"X-Content-Type-Options": "nosniff",
};

export function appManifest(base: URL, record: Launcher) {
	const path = windowURL(base, record.machine, record.app).pathname;
	return {
		id: path, scope: path, start_url: path,
		name: words.caption(record.name), short_name: words.caption(record.name),
		display: "standalone",
		icons: [192, 512].map((n) => ({ src: `${path}icon-${n}.png`, type: "image/png", sizes: `${n}x${n}` })),
	};
}

async function png(icon: Icon, n: number): Promise<Response> {
	const original = new OffscreenCanvas(icon.width, icon.height);
	original.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(icon.rgba), icon.width, icon.height), 0, 0);
	const canvas = new OffscreenCanvas(n, n), ctx = canvas.getContext("2d")!;
	const scale = n / Math.max(icon.width, icon.height);
	const w = Math.max(1, Math.round(icon.width * scale)), h = Math.max(1, Math.round(icon.height * scale));
	ctx.drawImage(original, (n - w) >> 1, (n - h) >> 1, w, h);
	return new Response(await canvas.convertToBlob({ type: "image/png" }), { headers: { ...headers, "Content-Type": "image/png" } });
}

export interface WindowResources {
	base: URL;
	catalog: CatalogReader;
	/** The build's launcher shell. Its script URL must resolve from a launcher path. */
	shell(route: WindowRoute, known: boolean): Promise<Response>;
	/** Read the build's existing PNG through the same offline shell cache. */
	defaultIcon(size: 192 | 512): Promise<Response>;
}

function isolated(r: Response): Response {
	const h = new Headers(r.headers);
	for (const [k, v] of Object.entries(headers)) h.set(k, v);
	return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h });
}

/** Null leaves the request with the site's existing fetch handler. */
export function windowResource(o: WindowResources, request: Request): Promise<Response> | null {
	if (request.method !== "GET") return null;
	const route = windowRoute(o.base, request.url);
	if (!route) return null;
	return (async () => {
		const record = await o.catalog.get(route.machine, route.app).catch(() => null);
		if (route.file === "page") return isolated(await o.shell(route, !!record));
		if (!record) return new Response(null, { status: 404, headers });
		if (route.file === "manifest.webmanifest") return Response.json(appManifest(o.base, record),
			{ headers: { ...headers, "Content-Type": "application/manifest+json" } });
		const n = route.file === "icon-192.png" ? 192 : 512;
		return record.icon ? png(record.icon, n) : isolated(await o.defaultIcon(n));
	})();
}
