// SPDX-License-Identifier: 0BSD
import { isId } from "../machines.ts";
import { icon, key, title, type Icon } from "./data.ts";

export interface Launcher {
	format: 1;
	machine: string;
	app: string;
	name: string;
	icon: Icon | null;
}

export interface CatalogReader {
	get(machine: string, app: string): Promise<Launcher | null>;
}

export function launcher(machine: string, app: string, name: unknown, pixels: unknown): Launcher {
	if (!isId(machine) || !key(app)) throw new TypeError("invalid launcher identity");
	return { format: 1, machine, app, name: title(name), icon: icon(pixels) };
}

const DB = "bunix-window-apps", STORE = "launchers";

function request<T>(r: IDBRequest<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		r.onsuccess = () => resolve(r.result);
		r.onerror = () => reject(r.error);
	});
}

/** Each record changes in one transaction. The catalog stores no guest commands or URLs. */
export class LauncherCatalog implements CatalogReader {
	readonly #db: IDBFactory | undefined;
	constructor(db?: IDBFactory) {
		this.#db = db;
	}

	async #work<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => Promise<T>): Promise<T> {
		const opening = (this.#db ?? indexedDB).open(DB, 1);
		opening.onupgradeneeded = () => {
			const store = opening.result.createObjectStore(STORE, { keyPath: ["machine", "app"] });
			store.createIndex("machine", "machine");
		};
		const db = await request(opening);
		db.onversionchange = () => db.close();
		try {
			const tx = db.transaction(STORE, mode);
			const end = new Promise<void>((done, no) => {
				tx.oncomplete = () => done();
				tx.onabort = () => no(tx.error ?? new Error("launcher transaction aborted"));
			});
			const [value] = await Promise.all([work(tx.objectStore(STORE)), end]);
			return value;
		} finally {
			db.close();
		}
	}

	/** Call for the application the user chose to install. Use its app name, not its document title. */
	async remember(machine: string, app: string, name: unknown, pixels: unknown): Promise<void> {
		const record = launcher(machine, app, name, pixels);
		await this.#work("readwrite", (store) => request(store.put(record)));
	}

	async get(machine: string, app: string): Promise<Launcher | null> {
		if (!isId(machine) || !key(app)) return null;
		const record = await this.#work("readonly", (store) => request<Launcher | undefined>(store.get([machine, app])));
		if (record === undefined) return null;
		if (record.format !== 1 || record.machine !== machine || record.app !== app) throw new Error("invalid launcher record");
		return launcher(machine, app, record.name, record.icon);
	}

	/** Run from the existing machine-removal hook. The browser owns uninstallation of its apps. */
	async forgetMachine(machine: string): Promise<void> {
		if (!isId(machine)) throw new TypeError("invalid machine ID");
		await this.#work("readwrite", (store) => new Promise<void>((done, no) => {
			const cursor = store.index("machine").openKeyCursor(IDBKeyRange.only(machine));
			cursor.onerror = () => no(cursor.error);
			cursor.onsuccess = () => {
				const entry = cursor.result;
				if (!entry) return done();
				store.delete(entry.primaryKey);
				entry.continue();
			};
		}));
	}
}
