// SPDX-License-Identifier: 0BSD
import type { Located } from "./discovery.ts";
import { sameTarget, target, type Reason, type Target } from "./protocol.ts";
import type { WindowRoute } from "./routes.ts";

export class WindowProblem extends Error {
	readonly why: Reason;
	constructor(why: Reason) {
		super(why);
		this.why = why;
	}
}

export interface ConnectionOptions {
	route: WindowRoute;
	/** No page has the machine: start one, and resolve when some page has it. */
	begin(machine: string, signal: AbortSignal): Promise<void>;
	locate(wanted: Target, signal: AbortSignal): Promise<Located>;
	popup?(wanted: Target, signal: AbortSignal): Promise<MessagePort | null> | MessagePort | null;
}

async function find(o: ConnectionOptions, wanted: Target, signal: AbortSignal): Promise<MessagePort | null> {
	const got = await o.locate(wanted, signal);
	if (signal.aborted) {
		if (got.t === "found") got.port.close();
		signal.throwIfAborted();
	}
	if (got.t === "found") return got.port;
	if (got.t === "absent") return null;
	throw new WindowProblem(got.t === "invalid" ? "target" : "ownership");
}

export async function connectWindow(o: ConnectionOptions, wanted: Target, signal: AbortSignal): Promise<MessagePort> {
	signal.throwIfAborted();
	const route = o.route;
	if (route.file !== "page" || route.install || !target(wanted) || (wanted.t === "app" && wanted.app !== route.app) ||
		(route.target.t === "surface" && !sameTarget(route.target, wanted))) throw new WindowProblem("target");
	if (o.popup) {
		const direct = await o.popup(wanted, signal);
		if (signal.aborted) { direct?.close(); signal.throwIfAborted(); }
		if (direct) return direct;
	}
	const there = await find(o, wanted, signal);
	if (there) return there;
	signal.throwIfAborted();
	await o.begin(route.machine, signal);
	signal.throwIfAborted();
	const winner = await find(o, wanted, signal);
	if (!winner) throw new WindowProblem("ownership");
	return winner;
}
