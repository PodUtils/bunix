// SPDX-License-Identifier: 0BSD
// Handles survive a new StoragePage in these tests, as they do in IndexedDB.

import type { Handle, HandleName } from "../../src/storage.ts";
export { allowed, askFor } from "../../src/storage.ts";

export const handles = new Map<string, Handle>();

export async function keepHandle(id: string, name: HandleName, handle: Handle): Promise<void> {
	handles.set(`${id}/${name}`, handle);
}

export async function handleOf<T extends Handle>(id: string, name: HandleName): Promise<T | null> {
	return handles.get(`${id}/${name}`) as T | undefined ?? null;
}

export async function dropHandle(id: string, name: HandleName): Promise<void> {
	handles.delete(`${id}/${name}`);
}
