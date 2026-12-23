// SPDX-License-Identifier: 0BSD
// The statistics of the benchmark. No function here reads a clock or a file.

/** The quantile q of a list, with linear interpolation (type 7). */
export function quantile(values, q) {
	if (!values.length) return NaN;
	const s = [...values].sort((a, b) => a - b);
	const at = (s.length - 1) * q;
	const low = Math.floor(at);
	return s[low] + (at - low) * ((s[low + 1] ?? s[low]) - s[low]);
}

export const median = (values) => quantile(values, 0.5);

/** n, median, quartiles, and the interquartile range as a part of the median. */
export function summary(values) {
	const m = median(values);
	const q1 = quantile(values, 0.25);
	const q3 = quantile(values, 0.75);
	return { n: values.length, median: m, q1, q3, iqr: q3 - q1, spread: m ? (q3 - q1) / m : 0, min: Math.min(...values), max: Math.max(...values) };
}

/** A small random generator with a fixed seed, so a report is reproducible. */
export function random(seed = 1) {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/** The ratio of the medians b / a, with a bootstrap 95% confidence interval. */
export function ratio(a, b, { resamples = 10_000, seed = 1 } = {}) {
	const r = median(b) / median(a);
	if (a.length < 3 || b.length < 3) return { ratio: r, low: NaN, high: NaN };
	const next = random(seed);
	const pick = (v) => {
		const out = new Array(v.length);
		for (let i = 0; i < v.length; i++) out[i] = v[Math.floor(next() * v.length)];
		return median(out);
	};
	const all = [];
	for (let i = 0; i < resamples; i++) all.push(pick(b) / pick(a));
	return { ratio: r, low: quantile(all, 0.025), high: quantile(all, 0.975) };
}

/**
 * The exact two-sided permutation test on the rank sum (Mann-Whitney). It
 * does not assume a distribution, and it is exact for the small n used here.
 */
export function rankTest(a, b) {
	const all = [...a.map((v) => [v, 0]), ...b.map((v) => [v, 1])].sort((x, y) => x[0] - y[0]);
	const ranks = new Array(all.length);
	for (let i = 0; i < all.length; ) {
		let j = i;
		while (j < all.length && all[j][0] === all[i][0]) j++;
		for (let k = i; k < j; k++) ranks[k] = i + j + 1; // twice the mean rank: an integer
		i = j;
	}
	const seen = ranks.reduce((t, r, i) => t + (all[i][1] ? r : 0), 0);
	const total = ranks.reduce((t, r) => t + r, 0);
	const centre = (total * b.length) / all.length;
	// ways[k] maps a rank sum to the number of ways to get it with k values.
	const ways = Array.from({ length: b.length + 1 }, () => new Map());
	ways[0].set(0, 1);
	for (const r of ranks)
		for (let k = b.length; k > 0; k--)
			for (const [sum, n] of ways[k - 1]) ways[k].set(sum + r, (ways[k].get(sum + r) ?? 0) + n);
	let extreme = 0;
	let count = 0;
	for (const [sum, n] of ways[b.length]) {
		count += n;
		if (Math.abs(sum - centre) >= Math.abs(seen - centre) - 1e-9) extreme += n;
	}
	return extreme / count;
}

/**
 * Say if b differs from a. Three conditions must hold: the confidence
 * interval of the ratio does not contain 1, the rank test gives p < 0.05, and
 * the change is larger than the noise that the harness measured with A
 * against A. Else the answer is "same", which means "no difference shown".
 */
export function compare(a, b, { noise = 0.05, ...options } = {}) {
	const r = ratio(a, b, options);
	const p = a.length && b.length ? rankTest(a, b) : NaN;
	const enough = a.length >= 5 && b.length >= 5;
	const outside = r.low > 1 || r.high < 1;
	const verdict = !enough ? "too few runs" : outside && p < 0.05 && Math.abs(r.ratio - 1) > noise ? (r.ratio > 1 ? "higher" : "lower") : "same";
	return { ...r, p, noise, verdict };
}

export const geomean = (values) => Math.exp(values.reduce((t, v) => t + Math.log(v), 0) / values.length);

/**
 * The smallest change that compare() finds in 80% of trials, for samples with
 * the spread of these values and the same n on both sides. The trials draw
 * from the values, so an unusual spread stays in them. Infinity: more than 100%.
 */
export function detectable(values, { trials = 100, resamples = 200, noise = 0, seed = 7 } = {}) {
	const next = random(seed);
	const m = median(values);
	const draw = (f) => values.map(() => (values[Math.floor(next() * values.length)] / m) * f);
	for (const change of [0.01, 0.02, 0.03, 0.05, 0.07, 0.1, 0.15, 0.2, 0.3, 0.5, 1]) {
		let found = 0;
		for (let i = 0; i < trials; i++) found += compare(draw(1), draw(1 + change), { noise, resamples, seed: i + 1 }).verdict === "higher";
		if (found >= 0.8 * trials) return change;
	}
	return Infinity;
}

/**
 * The noise of A against A: the change of the ratio of two medians, for n
 * values on each side, that 95% of such comparisons do not exceed.
 */
export function selfNoise(values, n, { trials = 4000, seed = 3 } = {}) {
	const next = random(seed);
	const pick = () => median(Array.from({ length: n }, () => values[Math.floor(next() * values.length)]));
	return quantile(Array.from({ length: trials }, () => Math.abs(pick() / pick() - 1)), 0.95);
}
