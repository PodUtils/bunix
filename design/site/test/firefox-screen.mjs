// SPDX-License-Identifier: 0BSD
export const testPage = `<!doctype html><meta charset="utf-8"><title>Linux browser check</title>
<style>body{margin:0;font:24px sans-serif;background:#f2eee4;color:#24211e}
header{height:72px;display:flex}i{flex:1}main{padding:32px}</style>
<header><i style="background:#2840c0"></i><i style="background:#cd3867"></i><i style="background:#64bc3b"></i></header>
<main><h1>Firefox is running</h1><p>This page opened from a file in your Linux computer.</p></main>`;

// Run inside the outer browser. Test the captured screen, including any cover.
export async function showsTestPage(png) {
	const raw = Uint8Array.from(atob(png), c => c.charCodeAt(0));
	const bitmap = await createImageBitmap(new Blob([raw], { type: "image/png" }));
	const ctx = new OffscreenCanvas(320, 180).getContext("2d");
	ctx.drawImage(bitmap, 0, 0, 320, 180);
	bitmap.close();
	const { data } = ctx.getImageData(0, 0, 320, 180);
	// The three stripes must be visible in order on the same row.
	const colors = [[40, 64, 192], [205, 56, 103], [100, 188, 59]];
	for (let y = 0; y < 180; y++) {
		let color = 0, run = 0;
		for (let x = 0; x < 320; x++) {
			const offset = (y * 320 + x) * 4;
			run = colors[color].every((v, i) => Math.abs(v - data[offset + i]) <= 5) ? run + 1 : 0;
			if (run === 8) {
				if (++color === colors.length) return true;
				run = 0;
			}
		}
	}
	return false;
}
