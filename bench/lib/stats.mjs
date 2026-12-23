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

/** n, median and quartiles. */
export const summary = (values) => ({ n: values.length, median: median(values), q1: quantile(values, 0.25), q3: quantile(values, 0.75) });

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

/** ways.get(s): the number of the 2^n choices of signs with this sum of the positive ranks. */
function signSums(ranks) {
	let ways = new Map([[0, 1]]);
	for (const r of ranks) {
		const next = new Map(ways);
		for (const [sum, n] of ways) next.set(sum + r, (next.get(sum + r) ?? 0) + n);
		ways = next;
	}
	return ways;
}

/**
 * The exact two-sided signed-rank test (Wilcoxon) on differences. If the two
 * targets are equal, each sign has the probability 1/2: they are neighbours in
 * one round, and their order changes from round to round. Differences of zero
 * are left out; equal sizes get their mean rank.
 */
export function signedRankTest(differences) {
	if (!differences.every(Number.isFinite)) throw new Error("signedRankTest: a difference is not a number");
	const d = differences.filter((v) => v !== 0).sort((a, b) => Math.abs(a) - Math.abs(b));
	if (!d.length) return 1;
	const ranks = new Array(d.length);
	for (let i = 0; i < d.length; ) {
		let j = i;
		while (j < d.length && Math.abs(d[j]) === Math.abs(d[i])) j++;
		for (let k = i; k < j; k++) ranks[k] = i + j + 1; // twice the mean rank: an integer
		i = j;
	}
	const centre = ranks.reduce((t, r) => t + r, 0) / 2;
	const seen = ranks.reduce((t, r, i) => t + (d[i] > 0 ? r : 0), 0);
	let extreme = 0;
	for (const [sum, n] of signSums(ranks)) if (Math.abs(sum - centre) >= Math.abs(seen - centre) - 1e-9) extreme += n;
	return extreme / 2 ** d.length;
}

/** The mean of each pair of values, and each value: the base of the interval. */
function pairMeans(v) {
	const out = [];
	for (let i = 0; i < v.length; i++) for (let j = i; j < v.length; j++) out.push((v[i] + v[j]) / 2);
	return out.sort((a, b) => a - b);
}

/** The fewest rounds for which an exact interval of 95% exists. */
export const LEAST_ROUNDS = 6;

/**
 * The centre of values by Hodges and Lehmann, with the exact interval of the
 * signed-rank test: at least 95%, without a simulation.
 */
function centre(values) {
	const means = pairMeans(values);
	const n = values.length;
	if (n < LEAST_ROUNDS) return { mid: median(means), low: NaN, high: NaN, n };
	const ways = signSums(Array.from({ length: n }, (_, i) => i + 1));
	let below = 0;
	let cut = 0;
	while ((below += ways.get(cut)) / 2 ** n <= 0.025) cut++;
	return { mid: median(means), low: means[cut - 1], high: means[means.length - cut], n };
}

/**
 * The ratio b / a of values of the same rounds (a[i] and b[i] are neighbours in
 * time), from the logarithms of the ratios of the rounds. A slow drift of the
 * host is in both values of a round, so it does not widen the interval.
 */
export function ratio(a, b) {
	if (a.length !== b.length) throw new Error("ratio: the values must be pairs of the same rounds");
	const { mid, low, high, n } = centre(a.map((v, i) => Math.log(b[i] / v)));
	return { ratio: Math.exp(mid), low: Math.exp(low), high: Math.exp(high), n };
}

/** The difference b - a of values of the same rounds, for memory. */
export const difference = (a, b) => centre(a.map((v, i) => b[i] - v));

/**
 * Say if b differs from a. The complete interval must be outside the noise that
 * the harness measured with A against A, and the test must give p < 0.05. Else
 * the answer is "same", which means "no difference shown". So "lower" with a
 * noise of 5% says: at least 1.05 times lower.
 */
export function compare(a, b, { noise = 0.05 } = {}) {
	if (![...a, ...b].every((v) => v > 0 && v < Infinity)) return { ratio: NaN, low: NaN, high: NaN, n: a.length, p: NaN, noise, verdict: "a value is not a time" };
	const r = ratio(a, b);
	const p = signedRankTest(a.map((v, i) => Math.log(b[i] / v)));
	const verdict = !(r.n >= LEAST_ROUNDS) ? "too few rounds" : p >= 0.05 ? "same" : r.low > 1 + noise ? "higher" : r.high < 1 / (1 + noise) ? "lower" : "same";
	return { ...r, p, noise, verdict };
}

export const geomean = (values) => Math.exp(values.reduce((t, v) => t + Math.log(v), 0) / values.length);

/**
 * The smallest change that compare() finds in 80% of trials, with the scatter
 * of the ratios of these rounds. Infinity: more than 100%. NaN: too few rounds.
 */
export function detectable(a, b, { trials = 400, noise = 0, seed = 7 } = {}) {
	if (a.length < LEAST_ROUNDS) return NaN;
	const next = random(seed);
	const centre = Math.log(ratio(a, b).ratio);
	const rest = a.map((v, i) => Math.log(b[i] / v) - centre);
	const ones = a.map(() => 1);
	for (const change of [0.01, 0.02, 0.03, 0.05, 0.07, 0.1, 0.15, 0.2, 0.3, 0.5, 1]) {
		let found = 0;
		for (let i = 0; i < trials; i++) {
			const draw = rest.map(() => (1 + change) * Math.exp(rest[Math.floor(next() * rest.length)] * (next() < 0.5 ? -1 : 1)));
			found += compare(ones, draw, { noise }).verdict === "higher";
		}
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
