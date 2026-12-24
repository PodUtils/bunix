// SPDX-License-Identifier: 0BSD
const programs: [string, string[]][] = [
	["firefox", ["browser"]], ["picture", ["media"]], ["editor", ["code", "python"]], ["writer", ["office"]]
];

/** Leave room for Files behind the two program windows. */
export function windows(features: string[], photographed: (id: string) => boolean) {
	return programs.filter(([id, owners]) => photographed(id) && owners.some(f => features.includes(f))).slice(-2);
}
