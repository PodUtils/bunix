// SPDX-License-Identifier: 0BSD
import { isId } from "../machines.ts";
import { key } from "./data.ts";
import type { Target } from "./protocol.ts";

export interface WindowRoute {
	machine: string;
	app: string;
	file: "page" | "manifest.webmanifest" | "icon-192.png" | "icon-512.png";
	target: Target;
	install?: true;
}

export function windowURL(base: URL, machine: string, app: string, surface?: { id: string; instance: string }): URL {
	if (!isId(machine) || !key(app)) throw new TypeError("invalid launcher ID");
	const url = new URL(`w/${machine}/${app}/`, base);
	if (surface) {
		if (!key(surface.id) || !key(surface.instance)) throw new TypeError("invalid surface ID");
		url.hash = new URLSearchParams({ s: surface.id, i: surface.instance }).toString();
	}
	return url;
}

export function windowRoute(base: URL, address: string): WindowRoute | null {
	const url = URL.parse(address), prefix = new URL("w/", base);
	if (!url || url.origin !== prefix.origin || !url.pathname.startsWith(prefix.pathname) ||
		url.username || url.password || url.search) return null;
	const rest = url.pathname.slice(prefix.pathname.length);
	if (rest.length > 128 || url.hash.length > 160) return null;
	const parts = rest.split("/");
	if (parts.length !== 3) return null;
	const [machine, app, name] = parts;
	if (!isId(machine ?? null) || !machine || !key(app)) return null;
	const file = name === "" ? "page" : name;
	if (name === "page" || file !== "page" && file !== "manifest.webmanifest" && file !== "icon-192.png" && file !== "icon-512.png") return null;
	let target: Target = { t: "app", app };
	if (url.hash === "#install" && file === "page") return { machine, app, target, file, install: true };
	if (url.hash) {
		const values = new URLSearchParams(url.hash.slice(1)), id = values.get("s"), instance = values.get("i");
		if (file !== "page" || values.size !== 2 || !key(id) || !key(instance)) return null;
		target = { t: "surface", id, instance };
	}
	return { machine, app, file, target };
}
