<!-- SPDX-License-Identifier: 0BSD -->
# net/: the network of a Linux guest in a page

unkernel boots Linux in a page. Its `NetStack` ends the Ethernet frames of the guest and gives each connection to a backend. This directory is that backend. It gives the far end credit only for bytes that the guest took, so a slow program in the guest cannot fill the memory of the page.

```ts
import { createKernel, NetStack, wispBackend } from "unkernel/web";
import { doh, guestNet, wisp } from "@bunix/net";

const transport = wisp({ client: (s) => wispBackend(s), servers: "wss://relay.example/", resolve: doh() });
const net = new NetStack({ backend: guestNet(transport), mtu: 9000 });
await createKernel({ distro: "/alpine.erofs", net });
```

There is no relay code here. The relays, their protocols and their clients belong to podcrates (`docs/decisions.md`, "Relays").

## Parts

| File | Work |
| --- | --- |
| `src/transport.ts` | The interface `Transport`: open, send, credit, end, reset, resolve, and the state of the link. A relay client and host sockets fit it without a change to the rest |
| `src/guest.ts` | `guestNet(transport)`: the backend for `NetStack` |
| `src/window.ts` | The credit of each connection (it grows with the speed) and one budget for all: 16 MiB, or 8 MiB on a machine with 4 GB or less |
| `src/names.ts` | The names of the guest, and stand-in addresses for names that have only IPv6 addresses |
| `src/doh.ts`, `src/dns.ts` | DNS over HTTPS, from the page |
| `src/direct.ts`, `src/http.ts` | `directFetch(transport)`: plain HTTP to hosts that allow each page goes by `fetch()`, with no relay |
| `src/wisp.ts`, `src/paced-socket.ts` | The Wisp client of unkernel, unchanged, on WebSockets that can stop to read (`WebSocketStream`, Chromium 124 and later) |
| `src/node.ts` | The sockets of the host: Node, or a browser of our own |
| `src/from-backend.ts` | Any other backend of unkernel, unchanged |
| `src/wake.ts` | It sees that the machine slept, and examines the sockets |

The Tailscale client of unkernel needs no part of this directory. It is a `tunnel` of `NetStack`, beside the backend.

## What each way can do

| | Host sockets | Wisp | Tailscale with an exit node |
| --- | --- | --- | --- |
| A slow reader stops the far end | yes | yes | yes |
| The end of one side (`echo hi \| nc`) | yes | **no** | yes |
| A download goes on after a lost link | - | **no**: it ends with a reset | yes |
| UDP | yes | if the server has it; else "port unreachable" | yes |
| A refused port | "refused" | a reset | "refused" |

* Wisp has one flow control for all connections of a socket: none. So `wisp()` spreads the connections over sockets ("lanes", 16, and at most 64 with those that a stopped reader holds up). Two connections on one lane can hold each other up. After 15 s the reader that stopped gets a reset.
* Without `WebSocketStream` (Firefox, Safari) a page cannot stop a WebSocket. `wisp()` then uses the plain client, and ends a connection that has more than 32 MiB for a guest that does not read.
* The guest kernel has no IPv6 (`CONFIG_IPV6` is not set). A name with only IPv6 addresses gets an address in 198.18.0.0/16, and the transport connects to the real one.

## Patches

`patches/unkernel-dhcp-mtu.patch` is for unkernel's own files (`guest/base/`, GPL-2.0-or-later as the file that it changes). The guest then applies the option `mtu` of `NetStack`, which it ignores today. Without the patch the option has no effect, and `ip link set eth0 mtu 9000` in the guest does the same. To see the fault: start a guest with `new NetStack({ backend, mtu: 9000 })`; `cat /sys/class/net/eth0/mtu` gives 1500. An MTU of 9000 saves half of the CPU time of a download with host sockets, and 9 % in Chromium. A larger one gives no more.

## Tests

```sh
npm ci --ignore-scripts
npm run typecheck
npm test                                        # in memory, and with real sockets
UNKERNEL_DISTRO=/path/alpine.erofs npm test     # and with a real Linux guest
```

## Bench

`bench/run.ts CASE KIND` measures in headless Chromium, on Linux only (it reads `/proc`). It needs `node node_modules/esbuild/install.js` once, a Chromium of Playwright, and `DISTROS`, the directory of `alpine.erofs`.

* `CASE`: `memory`, `download`, `slow`, `raw`, `latency`, `many`, `stalled`, `edges`, `packages`, `cut`, `lost`, `compare`. On a machine with other work, only `compare` can show a small difference: it changes the way or the MTU between the downloads of one guest.
* `KIND`: `upstream` (the Wisp client of unkernel alone), `wisp` (the same client behind `wisp()`), `tailscale` (`TAILSCALE` has its settings in JSON).
* `SERVER=wisp` is wisp-js as it is. **It loses data**: when the target ends while the WebSocket is full, wisp-js 0.5.4 drops the bytes that still wait, and tells the page of a good end. `SERVER=whole` gives it another socket class without this fault.
* Do not run `stalled` with `READERS=200` against `SERVER=wisp`: that server reads all from the target into its own memory.

`bench/mtu.ts down|up` measures the MTU of the guest in Node, on host sockets, each MTU in turn in each round.
