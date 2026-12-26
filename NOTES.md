# Network relay handover

Work paused after the beta. The joined page and worker are at 27472876
on own/net. This commit contains local origin/main e572043c.
The page keeps the current relay until the next Linux start or return.
The Internet settings offer “Restart Linux now”.
An unreadable setting starts Linux with no relay until the person repairs it.

## Checked on the candidate

Owner test kernel: #1.646fc802 SMP Sun Dec 20 20:38:16 UTC 2026.
Use the matching packed site for the page checks.

- `bash "$KIT/test.sh" types net app` exited 0 on the two-CPU repeat.
  See .own/tmp/label/gate.exit and two-cpu-gate.log in that directory.
- `node --test --test-concurrency=1 app/test/unit/relay-start.test.ts net/test/relay-settings.test.ts`
  passed 12 of 12. Across 20 restarts no old frame from 2,580 queued
  frames reached the new port. All 20 fresh controls arrived.
  This covers the port and JavaScript batch. Linux transmit queues are unverified.
- `node net/bench/relay-settings-page.ts` printed PASS relay-settings.
  Five requests reached the expected relay in order. The saved file was
  readable after takeover. A refused personal relay made zero site requests.
  The Windows Edge 159 packed page check also printed PASS relay-settings.
- `node app/test/net.ts relay busy dead` on Windows Edge 159 printed
  PASS relay, PASS busy and PASS dead. The inbound long connection was skipped.

## Open checks

- `node net/bench/relay-return-stream.ts streams --require-end` exited 1.
  All 20 old sockets closed. All 20 new requests arrived. Each old curl
  waited for its own deadline (28). A matched r10 source control also got 28.
  The cause inside the saved guest is unproven. See REPORT.md and ASKS.md.
- The first-visit change from published r10 is unmeasured. The limit is 5%.
  Two main requests were collected. Neither terminal receipt was present.
  The network-enabled main product check also needs a result.

## Resume only when work opens

First check .edge for net-first-1-27472876.out and
net-main-return-27472876.out. Check the commit and the final EXIT line.
Do not duplicate a collected order. Use the staged commands under
.own/keep/qualification-27472876 for the candidate commit.
REPORT.md has the landing card. ASKS.md has the exact main and relay requests.
Keep the interrupted-copy, slow-reader and localhost work separate.
Keep diagnostic sites, internal handover notes and test profiles out of the release.
