// SPDX-License-Identifier: 0BSD
export interface GuideArchive {
	format: 2;
	shared: string[];
	pages: Record<string, (number | string)[]>;
}

// Store repeated lines once. Keep each guide in its original order.
export function packGuides(documents: Record<string, string>): GuideArchive {
	const seen = new Set<string>();
	const indexes = new Map<string, number>();
	const pages = Object.entries(documents).map(([path, html]) => {
		const lines = html.split("\n");
		for (const line of lines) {
			if (seen.has(line) && !indexes.has(line)) indexes.set(line, indexes.size);
			seen.add(line);
		}
		return [path, lines] as const;
	});
	return {
		format: 2,
		shared: [...indexes.keys()],
		pages: Object.fromEntries(pages.map(([path, lines]) => [path, lines.map(line => indexes.get(line) ?? line)])),
	};
}

export function guidePage(archive: GuideArchive, path: string): string {
	return archive.pages[path]!.map(line => typeof line === "string" ? line : archive.shared[line]!).join("\n");
}
