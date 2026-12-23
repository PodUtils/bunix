<!-- SPDX-License-Identifier: 0BSD -->
# net/: the network of a Linux guest in a page

unkernel boots Linux in a page. Its `NetStack` ends the Ethernet frames of the guest and gives each connection to a backend. This directory is that backend. It gives the far end credit only for bytes that the guest took, so a slow program in the guest cannot fill the memory of the page.

```ts
import { createKernel, NetStack } from "unkernel/web";
import { doh, doorPorts, forward, guestNet, relayTokens, uplinks, withDoors } from "@bunix/net";

// relay.json of the site: { hosts, token, expires }. A workflow writes a new token each day.
const tokens = relayTokens("relay.json"), resolve = doh();
const relay = forward({ hosts: tokens.hosts, token: tokens.token, resolve });
const net = uplinks([{ name: "relay", transport: relay }]);
const ports = doorPorts(["relay"], machine.ports); // Keep them with the machine.
const backend = guestNet(withDoors(net, ports, (name) => (name === "relay" ? relay : undefined)));
await createKernel({ distro: "/debian.erofs", net: new NetStack({ backend, hostLoopback: true, mtu: 9000 }) });
```

There is no relay server here. The relays, their protocols and their servers belong to podcrates (`docs/decisions.md`, "Relays").

## Parts

| File | Work |
| --- | --- |
| `src/transport.ts` | The interface `Transport`: open, send, credit, end, reset, resolve, and the state of the link. Each way out below fits it |
| `src/guest.ts` | `guestNet(transport)`: the backend for `NetStack` |
| `src/window.ts` | The credit of each connection (it grows with the speed) and one budget for all: 16 MiB, or 8 MiB on a machine with 4 GB or less |
| `src/forward.ts`, `src/tokens.ts` | The forward road of a relay of PodUtils, one WebSocket for each connection, and its tokens |
| `src/uplinks.ts` | Several ways out at the same time |
| `src/doors.ts` | A SOCKS5 port on the gateway of the guest for each way, by its name |
| `src/gate.ts` | At most 10 WebSockets of the page open at the same time |
| `src/names.ts` | The names of the guest, and stand-in addresses for names that have only IPv6 addresses |
| `src/doh.ts`, `src/dns.ts` | DNS over HTTPS, from the page |
| `src/direct.ts`, `src/http.ts` | `directFetch(transport)`: plain HTTP to hosts that allow each page goes by `fetch()`, with no relay |
| `src/wisp.ts`, `src/paced-socket.ts` | The Wisp client of unkernel, unchanged, on WebSockets that can stop to read (`WebSocketStream`, Chromium 124 and later) |
| `src/node.ts` | The sockets of the host: Node, or a browser of our own |
| `src/from-backend.ts` | Any other backend of unkernel, unchanged |
| `src/wake.ts` | Browser events that tell active transports to recheck their sockets |
| `guest/` | Files for the image: `bunix-wan` with its unit (the ways by name in the guest, by the router of podnet, and the switch for Cloudflare WARP, which gives UDP; both are off by default), `bunix-share` and a setting for ssh |
| `share/` | `ssh.sh` and `ssh.ps1` run SSH or SFTP on the other PC. `copy.py` checks and resumes a file transfer |

The Tailscale client of unkernel needs no part of this directory. It is a `tunnel` of `NetStack`, beside the backend.

## Rules

* **Nothing is sent twice.** A relay can lose the answer of a target that did what the guest asked, and it says the same words when it did not reach the target. So a connection goes to another relay only while no byte of the guest was handed over. Else the guest gets a lost connection, and the next connection to that target takes another relay.
* The forward relay ends a silent connection after 180 s. The documented idle close gives a normal end if the guest still has its writing side open and the browser has taken its writes. A missing close, an unfinished write or a timeout after the guest ended gives a reset. `guest/20-bunix.conf` keeps an SSH session in use open.
* Receive windows share an 8 MiB budget on a small PC and 16 MiB otherwise. When all credit is reserved, a new TCP open fails with `EAGAIN`. The browser, guest TCP stack and transports have additional buffers. A guest TCP channel without progress releases its window after five minutes.
* The network worker posts a changed report at most twice a second. With no activity it schedules no reports. A new machine gets a fresh link. Replacing only the kernel worker keeps the current machine's link and held frames.
* **There is no probe by the clock.** A way shows its quality with the connections of the guest. Another way starts beside a silent one after three times its usual time, and at least 0.4 s. A way that failed gets one connection after 10 s, then later and later.
* **A rule can name a host, a port or the two.** A name that a rule asks for gets an address of its own, so the rule holds for the connections of the guest too, also when other names share the real address. The page does not look such a name up: the way of the rule does, so it can be a name that only its network knows. A new rule holds for a name after its answer ended in the guest, 5 minutes at most. A host that `directFetch()` serves goes out with `fetch()` at port 80, before any rule.
* **An address that stands for a name never changes its meaning.** The saved memory of a machine can hold one for days. It comes from a hash of the name, and one that this page did not give is refused, so the program looks the name up again. What remains: two such names with one hash, 1 of 65534 pairs, that come in another order after a new start.
* To resume a direct download, the browser must see the exact remaining `Content-Range` and length in the 206 response. It must also identify the same file revision through a matching strong ETag or `Last-Modified`. For the latter, the browser must see the origin's `Date` in the first response, at least one minute after modification. If the range is hidden or wrong, the guest receives the bytes from before the cut and then an error. A mirror can expose the needed headers with `Access-Control-Expose-Headers: Content-Range, ETag, Date, Content-Encoding`. For a guest's own range request, bunix forwards a checked `Content-Range` from the source. An ordinary full response still works when the source ignores the range.
* A forward client checks the close code and reason together. A relay could still claim `1000 target closed` after dropping data. Only an end-to-end application check can detect that case. The checked file copy uses pinned SSH identities and compares the receiver's file digest with the source digest.
* A connection stays on its way. Several ways add their speed for parallel connections, not for one.
* Errors and states are codes (`code`, `why`, `state`). The page has the sentences.

## What each way can do

| | Host sockets | Forward road | Wisp | Tailscale with an exit node |
| --- | --- | --- | --- | --- |
| A slow reader stops the far end | yes | yes | yes | yes |
| The end of one side (`echo hi \| nc`) | yes | if the relay takes the end frame | **no** | yes |
| A download goes on after a lost link | - | **no** | **no** | yes |
| UDP | yes | **no** | if the server has it | yes |
| A target that does not answer | "refused" | a reset, or "refused" | a reset | "refused" |

* **The end of one side.** The page asks each relay for `?end=frame` (podcrates, `docs/wire.md`, section 2). A relay that supports it announces it in its first frame. The guest's end is queued behind its writes. The page continues reading the answer until the relay reports target close, a limit intervenes or no progress occurs for four minutes. A relay without the option follows the fallback below. The end-frame deployment is a separate relay change.
* Without that, no road but Tailscale can tell the target that the guest ended its side. So the page closes the forward road 15 s after the guest ended and the browser took each of its bytes, if the target says nothing, and 120 s after the last part of an answer. **The guest gets a reset then, and no good end**, because nobody knows whether the target took all. `echo hello | nc HOST PORT` so ends with an error after 15 s when the target does not close first, although the bytes went out. On Wisp the guest gets a reset after 120 s.
* **A failed write resets the connection.** If the browser rejects a payload write, the guest gets a reset even while the relay's read side stays open. A successful browser write means the browser accepted those bytes. It can still have bytes to send when the relay reports that the target closed. For a checked copy, the receiver verifies the complete file before publishing it. In a separate browser trial, 4 MiB arrived over a 200 KB/s link in Chromium 161 and Edge 159 when the page closed the socket immediately after its last write and kept the tab open.
* A connection that no relay takes in 20 s fails. It does not matter why: a relay that is silent, a socket that never opens, or a token that does not come. The time in the queue of the page does not count while the relay answers others.
* Chromium opens one WebSocket after the other to one address: about 20 new connections in a second to one relay.
* Wisp has no flow control for one connection of a socket. So `wisp()` spreads the connections over sockets ("lanes", 16, and at most 64 with those that a stopped reader holds up). Two connections on one lane can hold each other up. After 15 s the reader that stopped gets a reset.
* Without `WebSocketStream` (Firefox, Safari) a page cannot stop a WebSocket. `canForward()` is false there, and `wisp()` uses the plain client. When guests that do not read hold more than 32 MiB in all, the connection with the most of it ends.
* The guest kernel has no IPv6 (`CONFIG_IPV6` is not set). A name with only IPv6 addresses gets a stand-in address in 198.18.0.0/16, and the transport connects to the real one.

## A login from another PC

`bunix-share ssh` in the guest prints one line to paste on the other PC, and a code. No account, no open port and no installation: the other PC needs its own ssh, and perl and openssl on a Mac or on Linux.

```sh
bunix-share ssh           # a login from another PC, for 72 hours at most
bunix-share web 8080      # a public address for a web server of the guest, through a quick tunnel of Cloudflare
bunix-share status        # one line for each share, with no secret; exit code 1 when nothing is shared
bunix-share off           # ends all of it, and each login that runs
```

* The way: `ssh` of the other PC, one WebSocket to the relay (the reverse road of podcrates), `podnet relay node` in the guest, and an sshd of this share alone on 127.0.0.1:1022. That sshd takes one key, for one user, and no password. The sshd of the system and its settings do not change, and a weak password of the user opens nothing.
* The code has the key of the login and the key of the server. So the relay sees only bytes of ssh, and it can neither log in nor take the place of the guest. **Who has the code can log in as that user.**
* All of it is in `/run/bunix-share`. A machine that comes back from its saved memory ends its share before its network is up (`ops/restored.sh`), because a copy of the machine would have the same one.
* The code is base64url of: 1 (the version), 16 bytes of the pair, 32 of the public key of the server, 32 and 32 of the login key (secret, public), then token, relay and user, each with its length in one byte, and 4 bytes of the SHA-256 of all that.
* `podnet` comes from its release at the first use (46 MB), by its SHA-256, unless the image has it.
* For a large file, use `copy.py get`, `put` or `resume`. Both clients run SFTP with four outstanding 32 KiB requests. A separate partial file, prefix checks and final SHA-256 verification let the receiver recover after a cut. Arbitrary bulk SSH command output can still reach the reverse relay's 1 MiB backpressure limit. [File transfer and server guide](../docs/network.md)
* Other limits. The relay ends a login after 180 s with no byte. On Windows a login in a console works; a command whose large output goes to a file or a pipe (`$env:BUNIX_RUN`) stops, measured with OpenSSH 9.5p2 of Windows. A Mac is not tested.

## Patches

`patches/unkernel-dhcp-mtu.patch` is for unkernel's own files (`guest/base/`, GPL-2.0-or-later as the file that it changes). The guest then applies the option `mtu` of `NetStack`, which it ignores today. Without the patch the option has no effect, and `ip link set eth0 mtu 9000` in the guest does the same. To see the fault: start a guest with `new NetStack({ backend, mtu: 9000 })`; `cat /sys/class/net/eth0/mtu` gives 1500. An MTU of 9000 saves half of the CPU time of a download with host sockets, and 9 % in Chromium. A larger one gives no more.

## Tests

```sh
npm ci --ignore-scripts                         # at the root of the repository
npm run typecheck
npm test                                        # in memory, and with real sockets
UNKERNEL_DISTRO=/path/alpine.erofs npm test     # and with a real Linux guest
SHARE_DISTRO=/path/debian.erofs node --test net/test/guest-copy.test.ts
SDK=/path/to/unkernel CHROME=/path/to/chrome node net/bench/idle.ts
sh scripts/setup.sh podrelay podnet && . ./scripts/cloud-env.sh
node --test net/test/relay.test.ts              # against podrelay of the pinned release
SHARE_TEST=1 node --test net/test/share.test.ts # bunix-share, podnet, podrelay and ssh, all real; needs sudo with no password
```

## Bench

`bench/run.ts CASE KIND` measures in headless Chromium, on Linux only (it reads `/proc`). It needs `node ../node_modules/esbuild/install.js` once, a Chromium of Playwright, and `DISTROS`, the directory of `alpine.erofs`.

* `CASE`: `memory`, `download`, `slow`, `raw`, `latency`, `many`, `stalled`, `edges`, `packages`, `cut`, `lost`, `compare`, `script`, `failover`. On a machine with other work, only `compare` can show a small difference: it changes the way or the MTU between the downloads of one guest.
* `KIND`: `upstream` (the Wisp client of unkernel alone), `wisp` (the same client behind `wisp()`), `tailscale` (`TAILSCALE` has its settings in JSON), `forward` (the live relay of `RELAY` and the other hosts of `HOSTS`; it makes a token and prints none).
* `SERVER=wisp` is wisp-js as it is. **It loses data**: when the target ends while the WebSocket is full, wisp-js 0.5.4 drops the bytes that still wait, and tells the page of a good end. `SERVER=whole` gives it another socket class without this fault.
* Do not run `stalled` with `READERS=200` against `SERVER=wisp`: that server reads all from the target into its own memory.

`bench/mtu.ts down|up` measures the MTU of the guest in Node, on host sockets, each MTU in turn in each round.

`bench/idle.ts` counts timer callbacks in the shipped network worker and network reports delivered to the page. It samples for 3.2 seconds with a configured relay and no connections, then for another 3.2 seconds after traffic has stopped. Chromium on Linux and three runs of Edge on Windows recorded zero for both counters in both intervals. Each run retained one wake listener after four changes of road. A replacement machine received only its own reply, and replacing the kernel worker during compaction preserved the paused machine's queued reply. The measurement covers the network worker and its reports.
