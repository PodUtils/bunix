// SPDX-License-Identifier: 0BSD
import { NetError } from "./transport.ts";

/** A relay announces support in the first message. */
export const END = '{"type":"end"}';
export function takesEnd(text: string): boolean {
	if (text.length > 4096) return false;
	try {
		const hello = JSON.parse(text);
		return hello?.type === "hello" && hello.end === "frame";
	} catch {
		return false;
	}
}

/** Close codes and reasons from the forward road contract. */
export function endOf(code: number, reason: string): "ended" | "silent" | "lost" | "limit" {
	if (code === 1011 && reason === "target closed before sending anything") return "silent";
	if ((code === 1000 && reason === "target closed") || (code === 1001 && reason === "idle timeout")) return "ended";
	return code === 1001 || code === 1009 || code === 1013 ? "limit" : "lost";
}

export function closeError(code: number, reason: string, guestEnded: boolean): NetError | null {
	const end = endOf(code, reason);
	if (guestEnded && code === 1001 && reason === "idle timeout") return new NetError("ECONNRESET", "the target does not end its side", "relay-limit");
	return end === "ended" ? null : new NetError("ECONNRESET", `the relay ended the connection: ${code} ${reason}`, end === "limit" ? "relay-limit" : "relay-lost");
}
