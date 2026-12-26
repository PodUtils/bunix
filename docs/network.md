<!-- SPDX-License-Identifier: 0BSD -->
# Changing the relay

Open Internet settings and save the relay address. The address field shows
your saved choice. The status above it describes the running machine.
It shows whether you or the site selected the active Wisp relay.

Linux keeps its active relay when you save the setting or wake the same
session. This also applies to new connections in that session. The saved
choice takes effect when Linux next starts or another tab opens the saved
machine. To apply it now, save your work, choose **Restart Linux now**, and
confirm. Restart closes your programs.

The new machine opens a new network card. The worker discards frames queued
on the old message port. It cancels pending DNS lookups, requests for the
site relay list, and forward relay connections that were opening on that
card. The new card can use the freed
browser connections. On return in another tab, a Linux program waiting for
a reply on an old connection can still wait until its own timeout.

A personal relay excludes the site's relay, even if the personal relay
fails. The worker reports Internet access after a relay returns data.
If the browser cannot read the setting, Linux starts without a relay and
the page shows a notice. Save an address to repair the setting, or clear the
field and save to select the site's relay for the next start or return.
