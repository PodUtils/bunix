// SPDX-License-Identifier: 0BSD
// Which browser this is. It only picks the words of a message: no feature
// depends on it.

export interface Browser {
	name: "Chrome" | "Edge" | "Brave" | "Opera" | "Firefox" | "Safari" | "browser";
	version: number;
	chromium: boolean;
	desktop: boolean;
}

interface Brands {
	brands: { brand: string; version: string }[];
	mobile: boolean;
}
type Nav = Pick<Navigator, "userAgent"> & { userAgentData?: Brands; brave?: unknown };

export function whichBrowser(nav: Nav = navigator as Nav): Browser {
	const ua = nav.userAgent, brands = nav.userAgentData?.brands ?? [];
	const num = (re: RegExp) => Number(re.exec(ua)?.[1] ?? 0);
	const desktop = !(nav.userAgentData?.mobile ?? /Mobile|Android|iPhone|iPad/.test(ua));
	const version = num(/Chrom(?:e|ium)\/(\d+)/);
	if (version) {
		const has = (b: string) => brands.some((x) => x.brand === b);
		const name = nav.brave ? "Brave" : has("Microsoft Edge") || /Edg\//.test(ua) ? "Edge" : has("Opera") || /OPR\//.test(ua) ? "Opera" : "Chrome";
		return { name, version, chromium: true, desktop };
	}
	if (/Firefox\//.test(ua)) return { name: "Firefox", version: num(/Firefox\/(\d+)/), chromium: false, desktop };
	if (/Safari\//.test(ua)) return { name: "Safari", version: num(/Version\/(\d+)/), chromium: false, desktop };
	return { name: "browser", version: 0, chromium: false, desktop };
}
