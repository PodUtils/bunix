// SPDX-License-Identifier: 0BSD
export interface Exchange {
	cancel(): void
}

export function exchange(
	body: HTMLElement, before: HTMLElement, after: HTMLElement,
	farShadow: HTMLElement | null, unit: number, done: (kept: HTMLElement) => void
): Exchange {
	body.append(after);
	const duration = 840;
	const rise = .24, end = rise + 140 / duration;
	const ratio = window.devicePixelRatio || 1;
	const height = Math.max(1, Math.round(4 * unit * ratio)) / ratio;
	const up = `translateY(-${height}px)`;
	const travel = body.animate([
		{ transform: "none", easing: "cubic-bezier(.20,.65,.28,1)" },
		{ transform: up, offset: rise },
		{ transform: up, offset: end, easing: "cubic-bezier(.45,0,.22,1)" },
		{ transform: "none" }
	], duration);
	// Ink settles on the opaque face while both drawings stand still.
	const effects = [travel, after.animate([
		{ opacity: 0 }, { opacity: 0, offset: rise }, { opacity: 1, offset: end }, { opacity: 1 }
	], { duration, fill: "both" })];
	if (farShadow) {
		for (const [shadow, start] of [[farShadow, 0], [farShadow.previousElementSibling, 1]] as const) {
			if (shadow) effects.push(shadow.animate([
				{ opacity: start }, { opacity: 1 - start, offset: rise }, { opacity: start }
			], { duration, easing: "ease-in-out" }));
		}
	}
	let finished = false;
	function finish(complete: boolean) {
		if (finished) return;
		finished = true;
		const keep = complete || Number(travel.currentTime ?? 0) >= duration * (rise + end) / 2 ? after : before;
		for (const effect of effects) effect.cancel();
		body.replaceChildren(keep);
		done(keep);
	}
	void travel.finished.then(() => finish(true), () => {});
	return { cancel: () => finish(false) };
}
