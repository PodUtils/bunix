// SPDX-License-Identifier: 0BSD
import { pieceName } from "../../../app/src/release.ts";

// A worker and a page can both report the same fetch. Count each URL once.
export function sceneRequests(requests: [string, string][], image: string, piece: number) {
	const base = new Map<string, string>();
	const scene = new Set<string>();
	for (const [phase, path] of requests) {
		if (phase === "answer") break;
		if (path.includes("/scene/")) scene.add(path);
		if (path.startsWith(`/c/${image}/`) && !base.has(path)) base.set(path, phase);
	}
	const firstRequest = Object.fromEntries([124, 98, 28].map(i => {
		const name = pieceName(i, piece);
		return [name, base.get(`/c/${image}/${name}`) ?? null];
	}));
	return { sceneFiles: scene.size, imagePieces: base.size, firstRequest };
}
