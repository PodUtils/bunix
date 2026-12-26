<!-- SPDX-License-Identifier: 0BSD -->
# Changing the relay

Linux keeps its active relay until the next machine start. This applies to open connections and to connections that programs start after you save a new address. Restart Linux to use the new address now. Save your work first. Running programs close at restart.

The new machine starts with a new network card. The worker discards frames queued on the old message port. A personal relay excludes the site's relay. The worker reports Internet access after a relay returns data.

If the browser cannot read the relay setting, Linux starts without a relay.
The page shows a notice. Open the internet settings to save an address or
clear the field. A cleared setting selects the site relay at the next start.

When Linux stops reading a TCP connection, the network keeps the waiting
bytes for five minutes. Reading some of the bytes starts a new five-minute
period for the rest. If that period ends, the network releases the waiting
bytes and reports a connection error. The page checks the deadline when it
wakes. A connection with no unread bytes uses no timer for this limit.

A Wisp socket can also hold bytes that Linux has no room to accept.
The same five-minute read limit applies there, even when the socket has
only one reader. A read starts a new period for remaining bytes. A reader
that blocks another connection on a shared socket still has 15 seconds.
