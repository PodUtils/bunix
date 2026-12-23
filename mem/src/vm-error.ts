// SPDX-License-Identifier: 0BSD
// Small things of vm.ts.

import { CodedError, type Fault } from "./codes.ts";

/** Thrown by startVm when a snapshot matched but could not be loaded. The worker is of no more use. */
export class ResumeError extends CodedError {
	constructor(f: Fault, options?: ErrorOptions) {
		super(f.code, f.detail, options);
		this.name = "ResumeError";
	}
}

export const unhex = (mac: string) => Uint8Array.from(mac.split(":"), (x) => parseInt(x, 16));
