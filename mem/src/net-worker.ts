// SPDX-License-Identifier: 0BSD
// The worker that owns the host side of the network. It lives as long as the
// page, so the connections survive when the kernel's worker is replaced.
// The network agent's own worker can take its place: it needs only HostLink.

import { NetStack } from "unkernel-sdk/core/net.ts";
import { wispBackend } from "unkernel-sdk/core/net-wisp.ts";
import { HostLink } from "./netlink.ts";

export type ToNet = { t: "open"; wisp: string; mac: string } | { t: "guest"; port: MessagePort };

let link: HostLink | null = null;

(globalThis as unknown as { onmessage: (e: MessageEvent<ToNet>) => void }).onmessage = ({ data: m }) => {
	if (m.t === "open") link = new HostLink(new NetStack({ backend: wispBackend(m.wisp), mac: m.mac }) as never);
	else link!.connect(m.port);
};
