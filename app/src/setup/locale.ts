// SPDX-License-Identifier: 0BSD
// Language, keyboard and time zone: what the browser says, in the names that
// Linux uses. So a beginner only has to look at them.

/** The languages of the list. The browser knows their names, each in its own language. */
const LANGUAGES = `ar-EG bg-BG bn-BD ca-ES cs-CZ da-DK de-AT de-CH de-DE el-GR en-AU en-CA en-GB en-IN en-US es-AR es-ES es-MX et-EE fa-IR fi-FI fr-BE fr-CA fr-CH fr-FR
he-IL hi-IN hr-HR hu-HU id-ID it-IT ja-JP ko-KR lt-LT lv-LV ms-MY nb-NO ne-NP nl-BE nl-NL pl-PL pt-BR pt-PT ro-RO ru-RU sk-SK sl-SI sr-RS sv-SE ta-IN th-TH tr-TR uk-UA ur-PK vi-VN zh-CN zh-TW`.split(/\s+/);

/** Layouts with the names of XKB. */
export const KEYBOARDS: Record<string, string> = {
	us: "English (US)", gb: "English (UK)", "us:intl": "English (US, with accents)", in: "English (India)", ara: "Arabic", be: "Belgian", bd: "Bangla", br: "Portuguese (Brazil)", bg: "Bulgarian", "ca": "French (Canada)",
	hr: "Croatian", cz: "Czech", dk: "Danish", nl: "Dutch", ee: "Estonian", fi: "Finnish", fr: "French", de: "German", at: "German (Austria)", ch: "German (Switzerland)", "ch:fr": "French (Switzerland)", gr: "Greek",
	il: "Hebrew", hu: "Hungarian", "in:deva": "Hindi", it: "Italian", jp: "Japanese", kr: "Korean", latam: "Spanish (Latin America)", lv: "Latvian", lt: "Lithuanian", np: "Nepali", no: "Norwegian", ir: "Persian", pl: "Polish",
	pt: "Portuguese", ro: "Romanian", ru: "Russian", rs: "Serbian", sk: "Slovak", si: "Slovenian", es: "Spanish", se: "Swedish", th: "Thai", tr: "Turkish", ua: "Ukrainian", pk: "Urdu", vn: "Vietnamese",
};

/** The layout that people of a region usually have. */
const BY_REGION: Record<string, string> = {
	AT: "at", AU: "us", BD: "bd", BE: "be", BG: "bg", BR: "br", CA: "us", CH: "ch", CN: "us", CZ: "cz", DE: "de", DK: "dk", EE: "ee", EG: "ara", ES: "es", FI: "fi", FR: "fr", GB: "gb", GR: "gr", HR: "hr", HU: "hu", IE: "gb",
	IL: "il", IN: "us", IR: "ir", IT: "it", JP: "jp", KR: "kr", LT: "lt", LV: "lv", MX: "latam", AR: "latam", CL: "latam", CO: "latam", PE: "latam", NL: "us:intl", NO: "no", NP: "np", PK: "pk", PL: "pl", PT: "pt", RO: "ro",
	RS: "rs", RU: "ru", SE: "se", SI: "si", SK: "sk", TH: "th", TR: "tr", TW: "us", UA: "ua", US: "us", VN: "us",
};

/** A tag with its region: "de" gives "de-DE". */
export function fullTag(tag: string): string {
	try {
		const l = new Intl.Locale(tag), m = l.maximize();
		return `${l.language}-${l.region ?? m.region ?? "US"}`;
	} catch {
		return "en-US";
	}
}

/** The name of a language in that language, for example "Deutsch (Österreich)". */
export function languageName(tag: string): string {
	try {
		const n = new Intl.DisplayNames([tag], { type: "language", languageDisplay: "standard" }).of(tag) ?? tag;
		return n.charAt(0).toLocaleUpperCase(tag) + n.slice(1);
	} catch {
		return tag;
	}
}

/** The languages to choose from, by their names. Those of the browser are always among them. */
export function languages(own: readonly string[]): { tag: string; name: string }[] {
	return [...new Set([...own.map(fullTag), ...LANGUAGES])].map((tag) => ({ tag, name: languageName(tag) })).sort((a, b) => a.name.localeCompare(b.name));
}

/** What the keys give without Shift, from navigator.keyboard.getLayoutMap(). */
export type Keys = Pick<ReadonlyMap<string, string>, "get">;

/** Signs of layouts that people often have beside the one of their region. */
const SIGNS: [string, Record<string, string>][] = [
	["de", { KeyY: "z", Semicolon: "ö", Minus: "ß" }], ["ch", { KeyY: "z", Semicolon: "ö", Minus: "'" }], ["ch:fr", { KeyY: "z", Semicolon: "é" }], ["be", { KeyQ: "a", Minus: ")", Equal: "-" }], ["fr", { KeyQ: "a", KeyW: "z" }],
	["es", { Semicolon: "ñ", BracketLeft: "`" }], ["latam", { Semicolon: "ñ" }], ["it", { Semicolon: "ò", BracketLeft: "è" }], ["pt", { Semicolon: "ç", BracketLeft: "+" }], ["br", { Semicolon: "ç" }], ["dk", { Semicolon: "æ", Quote: "ø" }],
	["no", { Semicolon: "ø", Quote: "æ" }], ["se", { Semicolon: "ö", Quote: "ä", BracketLeft: "å" }], ["tr", { Semicolon: "ş" }], ["hu", { Semicolon: "é", BracketLeft: "ő" }], ["cz", { Semicolon: "ů" }], ["sk", { Semicolon: "ô" }],
	["ru", { KeyQ: "й", KeyS: "ы", BracketRight: "ъ" }], ["ua", { KeyQ: "й", KeyS: "і" }], ["bg", { KeyQ: "," }], ["gr", { KeyA: "α" }], ["il", { KeyA: "ש" }], ["ara", { KeyA: "ش" }], ["gb", { Backslash: "#", Quote: "'", IntlBackslash: "\\" }],
];
/** Layouts with the same signs as another one: the region decides. */
const TWINS: Record<string, string[]> = { de: ["at"], se: ["fi"], us: ["us:intl", "in", "pl", "ro"] };

/** The layout of this keyboard. `keys` is null where the browser does not say it. */
export function guessKeyboard(tag: string, keys: Keys | null): string {
	const [language, region = ""] = fullTag(tag).split("-"), usual = BY_REGION[region] ?? (language === "es" ? "latam" : "us");
	if (!keys?.get("KeyQ")) return usual;
	const found = SIGNS.find(([, signs]) => Object.entries(signs).every(([k, v]) => keys.get(k)?.toLowerCase() === v))?.[0]
		?? (keys.get("KeyQ") === "q" && keys.get("KeyY") === "y" && keys.get("Semicolon") === ";" ? "us" : null);
	if (!found) return usual;
	return TWINS[found]?.includes(usual) ? usual : found;
}

/** Old names that a browser still gives. Debian has them only in a package of its own. */
const OLD_ZONES: Record<string, string> = {
	"Asia/Calcutta": "Asia/Kolkata", "Asia/Katmandu": "Asia/Kathmandu", "Asia/Rangoon": "Asia/Yangon", "Asia/Saigon": "Asia/Ho_Chi_Minh", "Asia/Dacca": "Asia/Dhaka", "Asia/Thimbu": "Asia/Thimphu", "Asia/Ujung_Pandang": "Asia/Makassar",
	"Asia/Ulan_Bator": "Asia/Ulaanbaatar", "Asia/Macao": "Asia/Macau", "Europe/Kiev": "Europe/Kyiv", "Europe/Uzhgorod": "Europe/Kyiv", "Europe/Zaporozhye": "Europe/Kyiv", "Atlantic/Faeroe": "Atlantic/Faroe", "America/Godthab": "America/Nuuk",
	"America/Buenos_Aires": "America/Argentina/Buenos_Aires", "America/Catamarca": "America/Argentina/Catamarca", "America/Cordoba": "America/Argentina/Cordoba", "America/Jujuy": "America/Argentina/Jujuy", "America/Mendoza": "America/Argentina/Mendoza",
	"America/Indianapolis": "America/Indiana/Indianapolis", "America/Louisville": "America/Kentucky/Louisville", "America/Coral_Harbour": "America/Atikokan", "Africa/Asmera": "Africa/Asmara", "Pacific/Truk": "Pacific/Chuuk",
	"Pacific/Ponape": "Pacific/Pohnpei", "Pacific/Enderbury": "Pacific/Kanton", UTC: "Etc/UTC", GMT: "Etc/UTC",
};
export const zoneName = (z: string): string => OLD_ZONES[z] ?? z;

/** The zone as the files of Linux have it, for a name in any case and for an old name: "europe/london", "US/Pacific". Null: there is no such zone. */
export function realZone(z: string): string | null {
	try {
		return zoneName(new Intl.DateTimeFormat("en", { timeZone: z }).resolvedOptions().timeZone);
	} catch {
		return null;
	}
}

/** For people: "America/New York". */
export const zoneWords = (z: string): string => (z === "Etc/UTC" ? "UTC" : z.replaceAll("_", " "));

/** All time zones, and the one of this PC. */
export function zones(): { own: string; all: string[] } {
	const own = zoneName(Intl.DateTimeFormat().resolvedOptions().timeZone || "Etc/UTC"), known = (Intl as { supportedValuesOf?(k: "timeZone"): string[] }).supportedValuesOf?.("timeZone") ?? [];
	return { own, all: [...new Set([own, "Etc/UTC", ...known.map(zoneName)])].sort() };
}

/** The language of Linux, in the form of its C library: de-AT gives de_AT.UTF-8. */
export const linuxLocale = (tag: string): string => `${tag.replace("-", "_")}.UTF-8`;
