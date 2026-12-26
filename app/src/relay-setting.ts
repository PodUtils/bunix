// SPDX-License-Identifier: 0BSD
import type { Config } from "./site.ts";

/** Null selects the site. An unreadable setting disables both relay sources. */
export type RelaySetting = string[] | null | "unreadable";

function validAddress(address: unknown): address is string {
	if (typeof address !== "string" || !/^wss?:\/\//i.test(address) || /[\s,\\#]/.test(address)) return false;
	try {
		const url = new URL(address);
		if (url.username || url.password) return false;
		return url.protocol === "wss:" || (url.protocol === "ws:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
	} catch {
		return false;
	}
}

export function relayAddresses(text: string): string[] | null {
	const list = text.split(/[\s,]+/).filter(Boolean);
	return list.every(validAddress) ? list.map(a => a.endsWith("/") ? a : a + "/") : null;
}

export function readRelay(): RelaySetting {
	try {
		const raw = localStorage.getItem("bunix.relay");
		if (raw === null) return null;
		const list: unknown = JSON.parse(raw);
		if (!Array.isArray(list) || !list.every(validAddress)) return "unreadable";
		return list.length ? list : null;
	} catch {
		return "unreadable";
	}
}

export function relayChoice(setting: RelaySetting, config: Config) {
	if (setting === null) return { relay: [config.relay ?? []].flat(), file: config.relayFile ?? null };
	return { relay: setting === "unreadable" ? [] : setting, file: null };
}
