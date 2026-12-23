// SPDX-License-Identifier: 0BSD
// The console of a boot. Marks: the time of the first login line and of the
// first shell prompt, in ms from `start`. And answers: systemd and agetty ask
// the terminal for the place of the cursor (ESC [ 6 n) to learn its size, and
// wait up to 1 s when nothing answers. The terminal of a page answers.
export function promptClock(start, answer, size = { cols: 120, rows: 40 }) {
	let ask = "";
	let text = "";
	const at = { login: null, prompt: null };
	return {
		at,
		/** Each piece of the output, at once when it comes. */
		see(piece) {
			ask += piece;
			for (let i; (i = ask.indexOf("\x1b[6n")) >= 0; ask = ask.slice(i + 4)) {
				const far = /\x1b\[\d{3,};\d{3,}H$/.test(ask.slice(0, i));
				answer(far ? `\x1b[${size.rows};${size.cols}R` : "\x1b[1;1R");
			}
			ask = ask.slice(-32);
			if (at.prompt !== null) return;
			text = (text + piece).slice(-4000);
			const plain = text.replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b\[[0-9;?!]*[A-Za-z]/g, "");
			if (at.login === null && / login: /.test(plain)) at.login = Math.round(performance.now() - start);
			if (/[$#] $/.test(plain)) at.prompt = Math.round(performance.now() - start);
		},
	};
}
