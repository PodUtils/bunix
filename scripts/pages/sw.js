// SPDX-License-Identifier: 0BSD
// An earlier test page of this address had a service worker. This one removes it.
addEventListener("install", () => skipWaiting());
addEventListener("activate", (e) => e.waitUntil(registration.unregister()));
