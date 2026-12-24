// SPDX-License-Identifier: 0BSD
// A file of the guest on its way to the user of the browser.

/** A name that shows what it is: no marks that turn the text around, no control characters, no parts of a path. */
export function cleanName(s: string): string {
	const name = s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "").replace(/[\\/:*?"<>|]/g, "_").replace(/^[. ]+|[. ]+$/g, "");
	return [...name].slice(-120).join("") || "file";
}

/** Give a file to the download list of the browser. */
export function saveFile(name: string, data: Blob): void {
	const a = document.createElement("a");
	a.href = URL.createObjectURL(data);
	a.download = name;
	a.click();
	setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}
