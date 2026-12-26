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

/** The SDK wraps a load error. Do not retry a storage failure as a fresh boot. */
export function checkRestoreRead(error: unknown): void {
	const cause = error instanceof Error && error.name === "BootError" ? error.cause : error;
	if (cause instanceof CodedError && cause.code === "disk-failed") throw cause;
}
