// SPDX-License-Identifier: 0BSD

/** Let the event loop run: a macrotask without the 4 ms limit of setTimeout. */
export function breathe(): Promise<void> {
	return new Promise((resolve) => {
		const c = new MessageChannel();
		c.port1.onmessage = () => {
			c.port1.close();
			resolve();
		};
		c.port2.postMessage(0);
	});
}
