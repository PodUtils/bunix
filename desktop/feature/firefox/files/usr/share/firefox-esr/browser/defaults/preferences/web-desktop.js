// SPDX-License-Identifier: 0BSD
// Firefox in the web machine: less work for a slow CPU that has no GPU. A
// user can change each value in about:config.

// Drawing: no search for a GPU, no movement for decoration, 30 pictures each second at most.
pref("gfx.webrender.software", true);
pref("layers.gpu-process.enabled", false);
pref("ui.prefersReducedMotion", 1);
pref("toolkit.cosmeticAnimations.enabled", false);
pref("general.smoothScroll", false);
pref("layout.frame_rate", 30);
pref("layout.css.backdrop-filter.enabled", false);

// Processes: one for pages, and none that starts before it is needed.
pref("fission.autostart", false);
pref("dom.ipc.processCount", 1);
pref("dom.ipc.processPrelaunch.enabled", false);
pref("extensions.webextensions.remote", false);
pref("media.rdd-process.enabled", false);
pref("media.utility-process.enabled", false);
pref("network.process.enabled", false);
pref("accessibility.force_disabled", 1);

// Work in the background that a new profile does.
pref("app.normandy.enabled", false);
pref("app.shield.optoutstudies.enabled", false);
pref("app.update.auto", false);
pref("browser.aboutwelcome.enabled", false);
pref("browser.backup.enabled", false);
pref("browser.backup.scheduled.enabled", false);
pref("browser.cache.disk.capacity", 65536);
pref("browser.ml.enable", false);
pref("browser.ml.chat.enabled", false);
pref("browser.newtabpage.enabled", false);
pref("browser.pagethumbnails.capturing_disabled", true);
pref("browser.region.update.enabled", false);
pref("browser.safebrowsing.downloads.remote.enabled", false);
pref("browser.sessionstore.interval", 120000);
pref("browser.shell.checkDefaultBrowser", false);
pref("browser.startup.homepage", "about:blank");
pref("browser.startup.homepage_override.mstone", "ignore");
pref("browser.startup.page", 0);
pref("browser.translations.enable", false);
pref("browser.urlbar.quicksuggest.enabled", false);
pref("browser.urlbar.suggest.quicksuggest.nonsponsored", false);
pref("browser.urlbar.suggest.quicksuggest.sponsored", false);
pref("datareporting.healthreport.uploadEnabled", false);
pref("datareporting.policy.dataSubmissionEnabled", false);
pref("datareporting.usage.uploadEnabled", false);
pref("doh-rollout.enabled", false);
pref("dom.push.connection.enabled", false);
pref("extensions.getAddons.cache.enabled", false);
pref("extensions.systemAddon.update.enabled", false);
pref("messaging-system.rsexperimentloader.enabled", false);
pref("network.captive-portal-service.enabled", false);
pref("network.connectivity-service.enabled", false);
pref("network.dns.disablePrefetch", true);
pref("network.predictor.enabled", false);
pref("network.prefetch-next", false);
pref("toolkit.telemetry.enabled", false);
pref("toolkit.telemetry.unified", false);
