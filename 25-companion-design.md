<!-- SPDX-License-Identifier: 0BSD -->
# Choose how Linux connects

**Decision for review.** Start with one route in the page. A person can then disconnect Linux or use one relay without adding anything to the PC. Offer each later ability at the task that needs it. Keep the ordinary tab as the first-run product. An imported machine starts offline until its owner chooses a route.

**How to read the evidence.** “Read” names code, a source, or a supplied report. M means measured on the main host. E means measured on Windows in the trial runner. O means a hosted observation that needs repetition. Decisions, protocol limits and pass criteria below are proposals. No proposed limit is a measured cost. Trial numbers refer to sections of the companion trials.

## 1. Give each guest one route owner

Read at base `3bf1d7d`: `road()` in `app/src/net-worker.ts` gives Wisp and forward the same page DoH resolver. It puts `directFetch` around the resulting guest backend. Even `noRelay` can resolve names. `net/src/uplinks.ts` can race opens and retry DNS. Its `only` filter cannot control the outer fetch or the resolver supplied to a relay.

| Choice | What the network worker constructs | What happens on loss |
| --- | --- | --- |
| Automatic (ordinary new machine) | Today's direct package sources, configured relays and page DNS. Show that the exit can change. | Existing retry rules apply. |
| Offline | Local guest device and a rejecting backend. No external provider, resolver, bootstrap or discovery. | Local programs and the guest loopback keep working. |
| Use only this relay | One exact endpoint and a resolver through its transport. Use a fixed resolver address over that relay, including TCP DNS when required. | Fail the lookup or flow. Keep the choice. |
| Use only this PC connection | One granted native provider for sockets and names. An optional adapter selection also pins its source and DNS. | Stop on loss. Ask for a new selection. |
| VPN for this Linux | One underlay restricted to the tunnel peer. The guest routes IPv4, IPv6 and DNS inside the tunnel. | Block other egress before starting the tunnel and after its loss. |

The page stores the requested mode by machine. The worker starts closed until it receives the mode. Create the route before constructing any network client. Pass its resolver and open function to every guest entry point. A strict relay's own fixed HTTPS bootstrap (endpoint name, authentication and certificate validation) is browser traffic disclosed to the person. Never put a guest name in that bootstrap. If the relay needs discovery or DNS that cannot meet this contract, mark it unavailable. A browser relay choice selects a service. Only a bound native route can promise a physical adapter.

On change, block admission first. Increment a generation. Cancel pending DNS, retries, opens, sends, mirrors, token refresh and share doors. Reset old streams and discard late replies. Clear resolver caches and synthetic address mappings. Quarantine old synthetic addresses until guest network reset. Recheck numeric destinations at every open, including cached answers and IPv4-mapped IPv6. Close old providers before attaching the new card. Rebuild after park, import or resume with zero live grants. A saved packet or a queued write must never start a connection on the new route.

Include gateway services, package proxies, exit-address checks, reverse tunnels and guest-triggered requests from other workers in this decision. A strict mode starts none unless explicitly implemented through that one route. An opt-in exit-address test names its recipient and runs through Linux. Show mode, resolver, connected or stopped, bytes, last error and Stop under More. Record no browsing history. Page assets, browser updates and unrelated Windows traffic are outside this promise. A compromised VM-owning page can issue browser requests of its own.

**Proof for step 1.** On the main host replace each external call with a counter. Exercise TCP, UDP, A, AAAA, literal and cached addresses, direct HTTP, uploads, token refresh, share, wake and an in-flight route change. Require zero calls to any unselected provider and zero after Stop. In Edge start and restore an offline guest with a saved file. Drop the sole relay during DNS and during a write. Require a visible failure, no duplicate write and zero requests at alternate endpoints. Then explicitly choose Automatic and verify ordinary package access.
