// SPDX-License-Identifier: 0BSD
// Type into a program that runs in a terminal, and measure the delay of each
// key. The page and the harness (native target) use this file.
//
//   send(text)          write to the terminal
//   listen(f)           call f(bytes) for each output
//   show(bytes)         draw the bytes; the promise ends when they are visible
//   keys                { start, before, text, after }: start is the time when
//                       the program was asked for; only the keys of text are timed
//
// The delay of a key is the time from send() until all output that came as the
// answer is visible. The answer ends when the program is silent for QUIET ms.
// That wait is not in the delay.
const QUIET = 50;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

export async function type({ send, listen, show, screen }, keys, ended) {
	let last = 0; // time when the newest output was visible
	let answer = 0; // time when the first output after a key arrived
	let pending = 0;
	let over = false;
	ended.then(() => (over = true));
	listen(async (bytes) => {
		answer ||= performance.now();
		pending++;
		await show(bytes);
		pending--;
		last = performance.now();
	});
	const settle = async (t0, quiet, limit) => {
		while (!over && (last < t0 || pending || performance.now() - last < quiet)) {
			if (performance.now() - t0 > limit) throw new Error(`no answer in ${limit} ms`);
			await sleep(5);
		}
		return last - t0;
	};
	const openMs = await settle(keys.start, 1000, 120_000);
	await send(keys.before);
	await settle(performance.now(), 1000, 60_000);
	const delays = [];
	const answers = [];
	for (const k of keys.text) {
		const t = performance.now();
		answer = 0;
		await send(k);
		delays.push(await settle(t, QUIET, 60_000));
		answers.push(answer - t);
	}
	if (over) throw new Error("the program ended before the last key");
	await send(keys.after);
	await Promise.race([ended, sleep(60_000).then(() => Promise.reject(new Error("the program did not end")))]);
	return { openMs, delays, answers, screen };
}
