// SPDX-License-Identifier: 0BSD
export interface Offer {
	desktop?: unknown;
	features?: Record<string, unknown> | null;
}

export const offersDesktop = (s: Offer): boolean => Boolean(s.desktop && s.features?.desktop);
export const offersFirefox = (s: Offer): boolean => offersDesktop(s) && Boolean(s.features?.browser);
