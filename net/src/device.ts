// SPDX-License-Identifier: 0BSD
// The guest's network card: unkernel's NetStack with less work for each
// byte. The class comes from the caller, so this module has no dependency.

import type { NetStack, NetStackOptions } from "unkernel";

const TCP = 6;

/** A NetStack class that leaves out the sums that nobody reads. */
export function leanStack(Base: typeof NetStack): typeof NetStack {
	return class LeanStack extends Base {
		/**
		 * The guest's driver marks each frame as checked (kwnet,
		 * CHECKSUM_UNNECESSARY), so Linux never reads the sum of a TCP segment.
		 * Others do read theirs: the DHCP client of BusyBox takes the raw frame
		 * and examines its UDP sum.
		 */
		override l4csum(f: Uint8Array, src: number, dst: number, proto: number, off: number, len: number): number {
			return proto === TCP ? 0 : super.l4csum(f, src, dst, proto, off, len);
		}
	};
}

export type { NetStackOptions };
