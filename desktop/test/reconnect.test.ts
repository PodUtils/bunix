// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { Agent, AGENT_VERSION } from "../src/agent.ts";
import { InputLine } from "../src/line.ts";
import type { ToGuest } from "../src/protocol.ts";

const key = (code: number, down: boolean): ToGuest => ({ t: "key", code, down });
const tick = () => new Promise<void>((done) => queueMicrotask(done));

function frame(type: string, request: number, data = ""): Uint8Array {
	const b = new TextEncoder().encode(data), f = new Uint8Array(9 + b.length), header = new DataView(f.buffer);
	header.setUint32(0, 5 + b.length, true);
	f[4] = type.charCodeAt(0);
	header.setUint32(5, request, true);
	f.set(b, 9);
	return f;
}

for (const reconnect of [false, true]) {
	test(`a paste received while paused reaches the editor once, reconnect=${reconnect}`, async () => {
		const sent: ToGuest[] = [], line = new InputLine((m) => sent.push(m));
		let installed = 0;
		line.pause();
		line.send(key(29, true));
		line.paste(47, () => assert.fail("the browser supplied text"));
		line.pasteEvent()!(() => {
			installed++;
			return Promise.resolve(true);
		});
		line.send(key(47, false));
		line.send(key(29, false));
		if (reconnect) line.clear();
		line.resume();
		await tick();
		assert.equal(installed, 1);
		assert.deepEqual(sent, [key(29, true), key(47, true), key(47, false), key(29, false)]);
	});
}

test("an installer interrupted by replacement cannot release the shortcut on the new worker", async () => {
	const sent: ToGuest[] = [], line = new InputLine((m) => sent.push(m));
	const old = Promise.withResolvers<boolean>(), next = Promise.withResolvers<boolean>();
	let calls = 0;
	line.paste(47, () => false);
	line.pasteEvent()!(() => (++calls === 1 ? old : next).promise);
	line.send(key(47, false));
	assert.equal(calls, 1);
	line.pause();
	line.clear();
	line.resume();
	assert.equal(calls, 2, "the new worker needs the clipboard before the shortcut");
	old.resolve(true);
	await tick();
	assert.deepEqual(sent, [], "a late answer from the old worker cannot commit");
	next.resolve(true);
	await tick();
	assert.deepEqual(sent, [key(47, true), key(47, false)]);
	line.pause();
	line.clear();
	line.resume();
	assert.equal(calls, 2, "a delivered shortcut stays delivered");
	assert.equal(sent.length, 2);
});

test("an old installer can fail during the save before the replacement connects", async () => {
	const sent: ToGuest[] = [], line = new InputLine((m) => sent.push(m));
	const first = Promise.withResolvers<boolean>();
	let calls = 0;
	line.paste(47, () => false);
	line.pasteEvent()!(() => ++calls === 1 ? first.promise : Promise.resolve(true));
	line.send(key(47, false));
	line.pause();
	first.resolve(false);
	await tick();
	line.clear();
	line.resume();
	await tick();
	assert.equal(calls, 2);
	assert.deepEqual(sent, [key(47, true), key(47, false)]);
});

test("a browser paste event can follow its key across reconnect", async () => {
	const sent: ToGuest[] = [], line = new InputLine((m) => sent.push(m));
	line.pause();
	line.paste(47, () => false);
	line.clear();
	const deliver = line.pasteEvent();
	assert.ok(deliver, "the shortcut still owns its position in the queue");
	deliver(() => Promise.resolve(true));
	line.send(key(47, false));
	line.resume();
	await tick();
	assert.deepEqual(sent, [key(47, true), key(47, false)]);
});

test("the button release check names the client and the X button on the wire", async () => {
	const sent: Uint8Array[] = [], agent = new Agent({ write: f => sent.push(f) });
	agent.receive(frame("h", 0, `${AGENT_VERSION} sync`));
	const wait = agent.sync({ t: "button", code: 273, down: false });
	const f = sent.at(-1)!;
	assert.equal(String.fromCharCode(f[4]!), "Y");
	assert.deepEqual([...f.subarray(9)], [80, 3, 0]);
	agent.receive(frame("y", new DataView(f.buffer, f.byteOffset).getUint32(5, true)));
	await wait;
});

test("the pointer press reaches X before its release, and the release reaches X before a key", async () => {
	const sent: ToGuest[] = [], requests: unknown[] = [], signs: (() => void)[] = [];
	const line = new InputLine((m) => sent.push(m), undefined, (...args) => {
		requests.push(args[0]);
		return new Promise<void>((go) => signs.push(go));
	});
	const down = { t: "button", code: 272, down: true } as const;
	const up = { ...down, down: false };
	line.send(down);
	line.send(up);
	line.send(key(30, true));
	assert.deepEqual(sent, [down]);
	assert.deepEqual(requests, [down]);
	signs.shift()!();
	await tick();
	assert.deepEqual(sent, [down, up]);
	assert.deepEqual(requests, [down, up]);
	signs.shift()!();
	await tick();
	assert.deepEqual(sent, [down, up, key(30, true)]);
});

test("a click in the saved worker still needs an acknowledgement before the next letter", async () => {
	const sent: ToGuest[] = [], signs: (() => void)[] = [];
	const line = new InputLine((m) => sent.push(m), undefined, () => new Promise<void>((r) => signs.push(r)));
	line.send({ t: "button", code: 272, down: true });
	line.send({ t: "button", code: 272, down: false });
	line.pause();
	line.send(key(30, true));
	line.clear();
	line.resume();
	assert.equal(sent.length, 2);
	assert.equal(signs.length, 2);
	signs[0]!();
	await tick();
	assert.equal(sent.length, 2);
	signs[1]!();
	await tick();
	assert.deepEqual(sent[2], key(30, true));
});

test("clipboard installation asks the active client to finish even previously acknowledged copy keys", async () => {
	const checks: unknown[] = [], signs: (() => void)[] = [];
	const line = new InputLine(() => {}, undefined, check => {
		checks.push(check);
		return new Promise<void>(ok => signs.push(ok));
	});
	let writes = 0;
	line.paste(47, () => false);
	line.pasteEvent()!(() => { writes++; return Promise.resolve(true); });
	assert.equal(writes, 0);
	assert.deepEqual(checks, ["client"]);
	signs.shift()!();
	await tick();
	assert.equal(writes, 1);
});

test("a queued save and more typing cannot overtake the paste shortcut", async () => {
	const sent: ToGuest[] = [], signs: (() => void)[] = [];
	const line = new InputLine((m) => sent.push(m), undefined, () => new Promise<void>((ok) => signs.push(ok)));
	line.pause();
	line.send(key(29, true));
	line.paste(47, () => false);
	line.pasteEvent()!(() => Promise.resolve(true));
	line.send(key(47, false));
	line.send(key(29, false));
	line.send(key(30, true));
	line.send(key(30, false));
	line.send(key(29, true));
	line.send(key(31, true));
	line.send(key(31, false));
	line.send(key(29, false));
	line.resume();
	assert.deepEqual(sent, [key(29, true)]);
	signs.shift()!();
	await tick();
	await tick();
	assert.deepEqual(sent, [key(29, true), key(47, true), key(47, false), key(29, false)]);
	assert.equal(signs.length, 1, "wait for the guest after the shortcut");
	signs.shift()!();
	await tick();
	assert.deepEqual(sent.slice(4), [key(30, true), key(30, false), key(29, true), key(31, true), key(31, false), key(29, false)]);
});

test("a letter after a click waits for the actual acknowledgement", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const sent: ToGuest[] = [];
	let id = 0;
	const agent = new Agent({ write: (f) => {
		if (f[4] === 89) id = new DataView(f.buffer, f.byteOffset).getUint32(5, true);
	} });
	agent.receive(frame("h", 0, `${AGENT_VERSION} sync`));
	const line = new InputLine((m) => sent.push(m), undefined, () => agent.sync());
	const click: ToGuest[] = [{ t: "button", code: 272, down: true }, { t: "button", code: 272, down: false }];
	click.forEach((m) => line.send(m));
	line.send(key(30, true));
	assert.ok(id > 0);
	assert.deepEqual(sent, click.slice(0, 1));
	agent.receive(frame("y", id));
	await tick();
	t.mock.timers.tick(3001);
	await tick();
	assert.deepEqual(sent, click, "the guest has not answered");
	agent.receive(frame("y", id));
	await tick();
	assert.deepEqual(sent, [...click, key(30, true)]);
});

test("a replacement agent must acknowledge input sent before its connection", async () => {
	const sent: ToGuest[] = [], requests: number[] = [];
	const agent = new Agent({ write: (b) => {
		if (b[4] === 89) requests.push(new DataView(b.buffer, b.byteOffset).getUint32(5, true));
	} });
	const greet = () => agent.receive(frame("h", 0, `${AGENT_VERSION} sync`));
	const ack = (id: number) => agent.receive(frame("y", id));
	greet();
	const line = new InputLine((m) => sent.push(m), undefined, () => agent.sync());
	line.send({ t: "button", code: 272, down: false });
	line.send(key(30, true));
	const first = requests[0]!;
	agent.reset();
	await tick();
	assert.equal(sent.length, 1, "disconnect is not an acknowledgement");
	greet();
	await tick();
	assert.equal(requests.length, 2);
	assert.notEqual(requests[1], first);
	ack(first);
	await tick();
	assert.equal(sent.length, 1);
	ack(requests[1]!);
	await tick();
	assert.deepEqual(sent[1], key(30, true));
});

test("all 501 taps survive a pause in their original order", () => {
	const sent: ToGuest[] = [], want: ToGuest[] = [], line = new InputLine((m) => sent.push(m));
	line.pause();
	for (let i = 0; i < 501; i++) {
		const code = 30 + i % 3;
		want.push(key(code, true), key(code, false));
	}
	want.forEach((m) => line.send(m));
	line.resume();
	assert.equal(sent.length, want.length);
	assert.deepEqual(sent, want);
});
