// SPDX-License-Identifier: 0BSD
import type { Options } from "../../serve.ts";

export function observeDrive(enabled: boolean, target?: number, afterFreeze?: boolean | "failed", setGuest?: boolean): string;
export function serveDriveObserver(rate: number, trackPublication?: boolean, full?: boolean): NonNullable<Options["first"]>;
