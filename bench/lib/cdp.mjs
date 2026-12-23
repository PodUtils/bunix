// SPDX-License-Identifier: 0BSD
// A small client for the Chrome DevTools Protocol. It attaches to the page
// only. A test library that attaches to the workers too can change how V8 runs
// them, and the guest runs in a worker.

export class Cdp {
	static async open(url) {
		const ws = new WebSocket(url);
		await new Promise((ok, bad) => {
			ws.onopen = ok;
			ws.onerror = () => bad(new Error(`no connection to ${url}`));
		});
		return new Cdp(ws);
	}

	constructor(ws) {
		this.ws = ws;
		this.next = 0;
		this.waiting = new Map();
		this.listeners = [];
		ws.onmessage = (e) => {
			const m = JSON.parse(e.data);
			if (!m.id) return this.listeners.forEach((f) => f(m.method, m.params));
			const w = this.waiting.get(m.id);
			this.waiting.delete(m.id);
			if (m.error) w?.bad(new Error(`${w.method}: ${m.error.message}`));
			else w?.ok(m.result);
		};
		ws.onclose = () => {
			for (const w of this.waiting.values()) w.bad(new Error(`${w.method}: the browser closed the connection`));
			this.waiting.clear();
		};
	}

	send(method, params = {}, timeoutMs = 60_000) {
		const id = ++this.next;
		return new Promise((ok, bad) => {
			const timer = setTimeout(() => {
				this.waiting.delete(id);
				bad(new Error(`${method}: no answer in ${timeoutMs} ms`));
			}, timeoutMs);
			const end = (f) => (v) => {
				clearTimeout(timer);
				f(v);
			};
			this.waiting.set(id, { method, ok: end(ok), bad: end(bad) });
			if (this.ws.readyState !== WebSocket.OPEN) return this.waiting.get(id).bad(new Error(`${method}: the connection is closed`));
			this.ws.send(JSON.stringify({ id, method, params }));
		});
	}

	/** Evaluate an expression in the page, wait for its promise, return its value. */
	async evaluate(expression, timeoutMs) {
		const r = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, timeoutMs);
		if (r.exceptionDetails) throw new Error(`page: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
		return r.result.value;
	}

	close() {
		this.ws.close();
	}
}
