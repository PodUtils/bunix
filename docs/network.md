<!-- SPDX-License-Identifier: 0BSD -->
# Changing the relay

Linux keeps its active relay until the next machine start. This applies to open connections and to connections that programs start after you save a new address. Restart Linux to use the new address now. Save your work first. Running programs close at restart.

The new machine starts with a new network card. The worker discards frames queued on the old message port. A personal relay excludes the site's relay. The worker reports Internet access after a relay returns data.

If the browser cannot read the relay setting, Linux starts without a relay.
The page shows a notice. Open the internet settings to save an address or
clear the field. A cleared setting selects the site relay at the next start.

When Linux starts with a new network card, the worker cancels DNS requests
from the old card. Saving a relay setting or waking the same card lets its
current requests finish. A lookup on the new card can start at once.

Closing the old card also stops forward relay connections that are still
opening. This releases the browser connection slots for the new card. Saving
an address in the dialog leaves the active card and its connections in use.
