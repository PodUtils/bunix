// SPDX-License-Identifier: 0BSD
// Touch and pen, as they go to the agent. It has a device for each of them
// (guest/hid.c).

/** What the devices of the guest's agent take (guest/hid.c). A place is 0 to 1 across the picture. */
export type Hid =
	/** All fingers that touch the screen now. */
	| { t: "touch"; points: readonly { id: number; x: number; y: number }[] }
	/** `near`: the pen is over the screen. Pressure 0 to 1, tilt in degrees. */
	| { t: "pen"; near: boolean; tip: boolean; button: boolean; eraser: boolean; x: number; y: number; pressure: number; tiltX: number; tiltY: number };
export const HID_KINDS = ["touch", "pen"] as const satisfies readonly Hid["t"][];

/** The data of an "I" frame. */
export function hidFrame(m: Hid): Uint8Array<ArrayBuffer> {
	const at = (v: number) => Math.min(32767, Math.max(0, Math.floor(v * 32768)));
	const d = new DataView(new ArrayBuffer(m.t === "pen" ? 10 : 1 + 5 * m.points.length));
	d.setUint8(0, m.t === "touch" ? 116 : 112);
	if (m.t === "touch") m.points.forEach((p, i) => {
		d.setUint8(1 + 5 * i, p.id);
		d.setUint16(2 + 5 * i, at(p.x), true);
		d.setUint16(4 + 5 * i, at(p.y), true);
	});
	else {
		// In range, tip, barrel, inverted, eraser. An eraser touches with its own switch.
		d.setUint8(1, m.near ? 1 | (m.tip && !m.eraser ? 2 : 0) | (m.button ? 4 : 0) | (m.eraser ? 8 : 0) | (m.tip && m.eraser ? 16 : 0) : 0);
		d.setUint16(2, at(m.x), true);
		d.setUint16(4, at(m.y), true);
		d.setUint16(6, m.tip ? Math.max(1, Math.round(Math.min(1, m.pressure) * 4095)) : 0, true);
		d.setInt8(8, m.tiltX);
		d.setInt8(9, m.tiltY);
	}
	return new Uint8Array(d.buffer);
}

/** The data of a "Y" frame for Agent.escape(). */
export function escapeFrame(at: { x: number; y: number } | null): Uint8Array<ArrayBuffer> {
	const d = new DataView(new ArrayBuffer(at ? 5 : 1));
	d.setUint8(0, 69);
	if (at) {
		d.setUint16(1, at.x, true);
		d.setUint16(3, at.y, true);
	}
	return new Uint8Array(d.buffer);
}
