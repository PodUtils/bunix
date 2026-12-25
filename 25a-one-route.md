<!-- SPDX-License-Identifier: 0BSD -->
# One connection for this Linux

The network worker alone admits guest traffic. The page selects the mode and displays the result. The kernel worker owns the guest device. No install or browser permission is needed. This contract covers guest network operations of an intact page. Site updates and downloads needed to load the machine are separate.

| Choice | Worker construction and loss |
| --- | --- |
| Automatic | For a new local machine, use the existing direct sources, relays and browser DNS. A connection can change providers. |
| Offline | Construct a rejecting external backend. Keep the local disk and guest loopback. Start no provider or resolver. |
| Only this relay | Use one configured endpoint for every flow and lookup. Disclose browser resolution and authentication of the relay itself. Send no guest name during bootstrap. On loss retire the route. Require a click to reconnect or change modes. |

In strict mode omit the outer direct-fetch wrapper, page DoH, relay discovery, alternate opens and mirror retry. Route DNS to a displayed numeric resolver inside the selected transport. Use a length-prefixed TCP DNS exchange, one question per connection, a five-second deadline and a 65,535-byte limit. Validate length, ID, flags, question and answer chain. Carry family, TTL and response code through the SDK to Linux. Keep NXDOMAIN distinct from an empty answer. Disable stale answers and the minimum TTL. If these operations cannot use this relay, mark the choice unavailable.

**Ownership.** Use one serialized control channel from the current page writer to each dedicated worker. Start the VM offline. Negotiate before enabling a legacy worker or transferring a data port. Persist the requested mode per machine before switching. On import discard the saved preference. On reload or interrupted transition start closed. A preference grants no admission. Match every record to its worker incarnation, protocol major (1), fresh session, generation and phase. Never reuse a retired generation. Stop supersedes pending changes. Accept another change only after retirement completes.

| State and page text | Request, reply and action | Missing reply or failure |
| --- | --- | --- |
| Starting · “Checking connection” | Page sends HELLO(1) to both workers. Each replies VERSION(1) from a closed start. | Missing or incompatible version leaves local Linux available with the device disconnected. |
| Retiring · “Disconnecting” | Page sends RETIRE(g) to both. Network closes admission first, cancels owned work and drops both queues. Kernel disables the device and discards pending work. Each replies RETIRED(g) after its barriers complete. Duplicate retirement repeats the acknowledgement. | Show “Disconnect unconfirmed”. Wait for both barriers or confirmed end of their owners. No replacement. |
| Offline · “Linux is offline” | After retirement leave both ends closed. On import show “Your saved files are available. Choose a connection for downloads.” | A failed preference save shows an error. Keep the running guest disconnected. |
| Preparing · “Switching connection” | Page transfers fresh port ends with ARM(g,mode). Each binds an empty queue and replies ARMED(g). Kernel can discard frames but cannot transmit. Network prepares inert factories. No external calls. | After five seconds retire both ends. Never send COMMIT after a missing ARMED. |
| Committing · “Connecting” | Only after both ARMED, page sends COMMIT(g) to network. In one worker turn it checks the phase and opens the two admission gates. It issues a fresh send permit to kernel on the data port and replies ACTIVE(g) to page. Kernel stamps newly produced batches only after receiving the permit. | After five seconds show “Connection state unknown”. Send RETIRE. COMMIT may already have taken effect. Never retry the operation. |
| Active · show selected mode and relay | Report ACTIVE only for the current request. Gate each submission and delivery on the live generation. Validate the permit on guest batches. On Stop, owner change, loss or supersession retire. | Until retirement is certain, show “Disconnect unconfirmed”. Then show “Connection stopped. Check whether the write finished before you try again.” |

Never queue pre-activation traffic for later submission. Capture the generation on asynchronous callbacks, timers, DNS caches, synthetic address mappings, held replies, partial batches and wake notices. Cancel and invalidate them before acknowledging retirement. Leave an already submitted operation on its original route. Guest-triggered requests from the page, service worker, kernel worker and desktop worker must use the network owner's admission at actual submission or be unavailable. This includes share doors, package HTTP, credential refresh and exit-address checks. A dead control port proves loss of contact only. Keep new routes blocked if owner termination cannot be established.

**Restore.** Keep the restored guest frozen. Insert an SDK device-reset hook after memory and device state load and before guest execution or live link attachment. Use a closed device stub during load. Clear SDK receive buffers, pending interrupts for discarded work, early receives, wake notices and unsent JS batches. The kernel device owner must discard or complete pending guest transmit descriptors without emission. Return EMPTY only when both sides establish that no pre-restore device work can be submitted. UNSUPPORTED or FAILED resumes local work with the external device disconnected. Explain that a cold boot from the saved disk is needed for networking. Keep the snapshot. Ask podos for the device operation if the SDK cannot establish EMPTY. Linux can issue new application writes after resume. Ordinary compaction can preserve queues only on the same live generation and owner.

**Evidence and acceptance.** The supplied main-host control at `bf17c30`, Node v24.24.0, ran `node --test companion/trial/route-control.mjs` and reported `card=1 parked_guest=0 resumed_guest=1 dropped=0`. Main-host counts for route change and snapshot restore on today's code are **not measured**. The control establishes neither result. Keep the product gate open.

| Required observation | Count and current status |
| --- | --- |
| Change and real snapshot restore with EMPTY | Per transition require zero retired frames at the replacement card and guest, then exactly one fresh frame each way. Count actual device work and provider submissions separately. Today the protocol and EMPTY acknowledgement checks must fail. Frame counts are unknown. |
| Either ARMED absent, reload before COMMIT, or stale COMMIT | Zero admissions on the new generation. One current ACTIVE after a fresh successful selection. Today's workers cannot pass the acknowledgement checks. |
| ACTIVE reply missing | One commit decision. Page shows unknown, then stopped only after confirmed retirement. Zero repeated writes, zero new admissions after retirement. |
| Restore UNSUPPORTED or FAILED | One saved file readable, zero external submissions. No automatic switch to Automatic. |
| Strict and Offline | Count TCP, UDP, A, AAAA, direct HTTP, shares and bootstrap separately. Zero unselected submissions, even during relay loss. TTL zero gives two upstream queries for two lookups. Test real guest AAAA separately from an IPv4 stand-in. Edge must reopen the saved file offline and regain ordinary access after explicit selection. |

Source evidence comes from `app/src/net-worker.ts` (road), `mem/src/netlink.ts` (swap, attach and close), `net/src/uplinks.ts` and the SDK's Kernel.loadSnapshot and restoreDevices. HTML gives each MessagePort its own message queue. [HTML channel messaging](https://html.spec.whatwg.org/multipage/web-messaging.html#channel-messaging)
