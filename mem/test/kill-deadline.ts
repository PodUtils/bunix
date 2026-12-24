// SPDX-License-Identifier: 0BSD

/** Start the kill on the host timer even if the browser cannot answer the last observation. */
export async function killAfter<T>(ms: number, read: () => Promise<T>, seen: (value: T) => void, kill: () => void): Promise<void> {
	const done = Promise.withResolvers<void>();
	let ended = false;
	const timer = setTimeout(() => {
		ended = true;
		try {
			kill();
			done.resolve();
		} catch (e) {
			done.reject(e);
		}
	}, ms);
	const poll = async () => {
		while (!ended) {
			const value = await read();
			if (ended) return;
			seen(value);
			await new Promise(resolve => setTimeout(resolve, 50));
		}
	};
	try {
		await Promise.race([done.promise, poll()]);
	} finally {
		ended = true;
		clearTimeout(timer);
	}
}
