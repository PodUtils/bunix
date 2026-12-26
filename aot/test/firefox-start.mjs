// SPDX-License-Identifier: 0BSD
// Measure the Firefox button in a new Linux, in the same visit, and after a return.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { prepareProfile, checkPreparedProfile, emptyInitializedProfile, checkProfileBeforeClick } from './firefox-profile.mjs';
import { dismissWelcome } from './firefox-welcome.mjs';
import { packRetirement } from './firefox-retirement.mjs';
import { startWorkerProfile, workerSamples } from './firefox-worker-profile.mjs';
import { armClickPack, clickPackResult, packDelivery } from './firefox-click-pack.mjs';
import { openWorkerSched, vmWorker } from './firefox-worker-sched.mjs';
import { boxCpuSample } from './firefox-box-cpu.mjs';
import { rendererSample, rendererInterval } from './firefox-renderer-cpu.mjs';
import { guestCpuTrace } from './firefox-guest-cpu.mjs';
import { toolbarVisible } from './firefox-toolbar.mjs';
import { Bench } from '../../app/test/case.ts';
import { open, own, page, ready } from '../../app/test/setup-steps.ts';
import { sleep } from '../../app/test/site.ts';
import { drop } from '../../mem/test/leftovers.ts';

const rounds = Number(process.argv[2] ?? 9);
assert.ok(Number.isSafeInteger(rounds) && rounds > 0, 'give a positive round count');
const firstRound = Number(process.env.FIREFOX_FIRST_ROUND ?? 1);
assert.ok(Number.isSafeInteger(firstRound) && firstRound > 0 && Number.isSafeInteger(firstRound + rounds),
  'give a positive starting visit number');
const trial = process.argv[3] ?? 'stock';
const packProof = trial === 'solo-pack' || trial === 'no-pack';
const digest = process.env.FIREFOX_COMPARE_PACK;
if (digest || packProof || trial === 'click-pack') assert.match(digest ?? '', /^[a-f0-9]{64}$/, 'set FIREFOX_COMPARE_PACK to the pack digest');
const coldProfile = ['initialized-profile', 'empty-profile-control'].includes(trial);
const registered = coldProfile || trial === 'prepared-profile';
assert.ok(packProof || coldProfile || ['stock', 'click-pack', 'saved-desktop', 'saved-window', 'network-control', 'no-network', 'prepared-profile'].includes(trial), 'unknown Firefox startup trial');
assert.ok(process.argv.length <= 4, 'too many arguments');
const sampleDir = process.env.FIREFOX_SAMPLES;
const sampleUntil = process.env.FIREFOX_SAMPLE_UNTIL ?? 'page';
assert.ok(['page', 'toolbar'].includes(sampleUntil), 'choose page or toolbar as the sample endpoint');
assert.ok(sampleDir || sampleUntil === 'page', 'set FIREFOX_SAMPLES for a toolbar profile');
const screen = 'document.querySelector("#desktop canvas")';
const now = t => t.p.evaluate('performance.now()');

async function setup(x) {
  const system = x.s.main;
  if (packProof) assert.deepEqual(system.packs, trial === 'solo-pack' ? [digest] : [], 'unexpected packs in the release');
  assert.ok(system.features?.browser && system.features?.desktop &&
    system.selections?.some(s => [...s.features].sort().join(',') === 'browser,desktop'),
    `Build ${x.s.site.build} has no Firefox desktop selection. Offered: ${Object.keys(system.features ?? {})}`);
  const t = await open(x);
  const browser = await t.p.evaluate('({userAgent: navigator.userAgent, brands: navigator.userAgentData?.brands ?? []})');
  if (process.env.FIREFOX_REQUIRE_EDGE === '1') {
    assert.equal(process.platform, 'win32', 'run the Edge series on Windows');
    assert.ok(/\bEdg\/\d+/.test(browser.userAgent) || browser.brands.some(b => b.brand === 'Microsoft Edge'),
      'the browser must be Microsoft Edge');
  }
  console.log(JSON.stringify({trial, host: process.platform, ...browser, build: x.s.site.build,
    release: x.s.site.release, packs: system.packs}));
  await own(t, 'use');
  await t.p.click('#use-desktop');
  await t.p.click('#setup button.main');
  assert.equal(await page(t), 'features');
  // Use the same two layers on every PC. Other choices can require apt.
  for (const id of await t.p.evaluate(`[...document.querySelectorAll('.feature input:checked')].map(e => e.id)`)) {
    if (!['feature-desktop', 'feature-browser'].includes(id)) await t.p.click(`#${id}`);
  }
  if (!await t.p.evaluate("document.getElementById('feature-browser').checked")) await t.p.click('#feature-browser');
  for (const expected of ['features', 'pc', 'summary']) {
    assert.equal(await page(t), expected);
    await t.p.click('#setup button.main');
  }
  await ready(x, t);
  await t.p.click('#setup button.main');
  await t.waitRunning();
  assert.deepEqual((await t.p.evaluate('bunix.record.features')).sort(), ['browser', 'desktop']);
  return t;
}

async function desktop(t) {
  // A returning visit can already show the desktop. The same button then hides it.
  const {start, hidden} = await t.p.evaluate(() => ({
    start: performance.now(), hidden: document.getElementById('desktop').hidden,
  }));
  if (hidden) await t.p.click('#m-desktop');
  console.log(hidden ? 'Opened the desktop from the terminal.' : 'The desktop was already visible.');
  await t.waitFor(`!document.getElementById('desktop').hidden && ${screen}?.style.visibility === 'visible' && [...document.querySelectorAll('#desktop .dw-cover')].every(c => getComputedStyle(c).display === 'none')`, 180000);
  for (let tries = 0; tries < 60; tries++) {
    const bar = await t.sh('DISPLAY=:0 web-desktop-shell where', 'user');
    if (bar.exitCode === 0) return Math.round(await now(t) - start);
    await sleep(500);
  }
  throw Error('desktop taskbar did not open');
}

async function button(t, name) {
  const box = (await t.must(`DISPLAY=:0 web-desktop-shell where ${name}`, 'user')).split(/\s+/).map(Number);
  assert.equal(box.length, 4);
  const [x, y, w, h] = box;
  assert.ok(box.every(Number.isFinite) && w > 0 && h > 0, 'invalid dock geometry');
  // The default dock has the start button, file manager, then Firefox.
  return t.p.evaluate(`(() => { const c = ${screen}, r = c.getBoundingClientRect();
    const k = Math.min(r.width / c.width, r.height / c.height);
    const px = r.left + ${x + w * (name ? 0.5 : 2.5)} * k, py = r.top + ${y + h / 2} * k;
    if (!c.parentElement.contains(document.elementFromPoint(px, py))) throw Error('desktop click is covered');
    return [px, py]; })()`);
}

// The release can open New Tab or its packaged Start page. Look for the
// large Firefox mark inside the page or the blue Search button. Keep the
// left desktop icons, title bar and dock outside the sample.
const painted = `(() => {
  const c = ${screen}, w = Math.ceil(c.width / 2), h = Math.ceil(c.height / 2);
  const ctx = new OffscreenCanvas(w, h).getContext('2d');
  ctx.drawImage(c, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;
  let blueRows = 0;
  for (let y = Math.floor(h * .18); y < h * .86; y++) {
    let run = 0, pink = 0, gold = 0;
    for (let x = Math.floor(w * .16); x < w * .94; x++) {
      const i = 4 * (y * w + x), r = data[i], g = data[i+1], b = data[i+2];
      if (Math.abs(r-43) <= 4 && Math.abs(g-87) <= 4 && Math.abs(b-154) <= 4) {
        if (++run === 18) blueRows++;
      } else run = 0;
      if (r > 210 && g < 105 && b > 55 && b < 150) pink++;
      if (r > 245 && g > 125 && g < 225 && b < 100) gold++;
    }
    if (blueRows >= 3 || (gold >= 4 && pink >= 4)) return true;
  }
  return false;
})()`;

const toolbar = `(${toolbarVisible})(${screen})`;

async function vmStats(t) {
  const {s, askedAt, receivedAt} = await t.p.evaluate(`(async () => {
    const askedAt = performance.now(), s = await bunix.session.machine.ask('stats');
    return {s, askedAt, receivedAt: performance.now()};
  })()`);
  if (s.firefox) {
    for (const value of Object.values(s.firefox)) assert.ok(Number.isFinite(value) && value >= 0, 'invalid worker counter');
  }
  if (s.firefoxImages) {
    for (const key of ['netBytes', 'diskBytes']) {
      assert.equal(s.firefoxImages.reduce((sum, im) => sum + im[key], 0), s.image[key], key);
    }
  }
  return {askedAt, receivedAt, diagnostic: s.firefox ?? null, images: s.firefoxImages ?? null, jitBytes: s.jitBytes, imageDiskBytes: s.image.diskBytes,
    imageNetBytes: s.image.netBytes, dataBytes: s.dataBytes, wasmBytes: s.wasmBytes};
}

async function guestStats(t) {
  const net = await t.must("awk -F '[: ]+' '/:/ && $2 != \"lo\" {rx+=$(NF-15); tx+=$(NF-7)} END{print rx+0, tx+0}' /proc/net/dev", 'user');
  const registry = await t.must(`guest_home=$(getent passwd "$(id -u)" | cut -d: -f6)
    test -n "$guest_home" || exit 1
    for dir in "\${XDG_CONFIG_HOME:-$guest_home/.config}/mozilla/firefox" "$guest_home/.mozilla/firefox"; do
      if test -s "$dir/profiles.ini"; then echo present; exit; fi
    done
    echo unobserved`, 'user');
  const ticks = (await t.must("head -1 /proc/stat")).split(/\s+/).slice(1, 6).map(Number);
  return {guestNetBytes: net.split(' ').map(Number), profileRegistry: registry, cpuTicks: ticks};
}

async function focusedFirefox(t) {
  const root = await t.must('DISPLAY=:0 xprop -root _NET_ACTIVE_WINDOW', 'user');
  const window = root.match(/0x[0-9a-f]+$/i)?.[0];
  assert.ok(window && window !== '0x0', 'no active window');
  const property = await t.must(`DISPLAY=:0 xprop -id ${window} _NET_WM_PID`, 'user');
  const pid = property.match(/= ([1-9][0-9]*)$/)?.[1];
  assert.ok(pid, 'the window has no process ID');
  assert.match(await t.must(`readlink /proc/${pid}/exe`), /\/firefox(?:-esr)?$/);
  const stat = await t.must(`cat /proc/${pid}/stat`);
  // The process name in parentheses can contain spaces.
  const startTicks = stat.slice(stat.lastIndexOf(') ') + 2).split(' ')[19];
  assert.match(startTicks, /^\d+$/);
  return {window, pid, startTicks};
}

async function showFirefox(x, t, phase, round, {saved, beforeClick, atToolbar} = {}) {
  if (!saved) assert.deepEqual(await liveFirefox(t), [], 'Firefox already runs');
  assert.equal(await t.p.evaluate(painted), false, 'start page already visible');
  assert.equal(await t.p.evaluate(toolbar), false, 'Firefox toolbar already visible');
  const guestBefore = await guestStats(t);
  const at = await button(t, '');
  await t.p.mouse.move(...at);
  await sleep(150);
  await t.p.evaluate(`globalThis.firefoxClick = undefined; ${screen}.parentElement.addEventListener('pointerdown', e => globalThis.firefoxClick = e.timeStamp, {capture:true, once:true})`);
  const tasks = guestCpuTrace(t, trial, round, phase);
  if (tasks) await tasks('before');
  const before = {...guestBefore, ...await vmStats(t)};
  if (sampleDir) await t.p.evaluate("bunix.session.machine.ask('firefoxSampleStart')");
  const sampleBox = process.env.FIREFOX_BOX_CPU === '1' ? boxCpuSample : undefined;
  const workerSched = process.env.FIREFOX_WORKER_SCHED === '1';
  const cpuSession = workerSched || sampleBox || process.env.FIREFOX_RENDERER_CPU === '1'
    ? await x.b.ctx.browser().newBrowserCDPSession() : null;
  await using scheduler = workerSched ? await openWorkerSched(cpuSession, vmWorker(t.p), Boolean(sampleBox)) : null;
  const cpuBefore = cpuSession && await rendererSample(cpuSession, t.p, sampleBox, scheduler);
  let cpuToolbar;
  let finishProfile, profileStart;
  if (process.env.FIREFOX_WORKER_PROFILE === '1') {
    profileStart = await now(t);
    finishProfile = await startWorkerProfile(x.b.ctx.browser(), vmWorker(t.p).url());
  }
  if (trial === 'click-pack') await armClickPack(t, x.s, digest, phase);
  if (beforeClick) await beforeClick();
  await t.p.mouse.click(...at, {delay: 75});
  const start = await t.p.evaluate('globalThis.firefoxClick');
  assert.ok(Number.isFinite(start));
  const deadline = Date.now() + 360000;
  let inspectAt = Date.now() + 15000;
  let windowAt = null, contentAt, profile, atWindow = null;
  for (;;) {
    if (tasks && windowAt === null) await tasks('probe');
    const sample = await t.p.evaluate(`(() => {
      const chrome = ${windowAt === null ? toolbar : 'false'} ? performance.now() : null;
      const content = ${painted} ? performance.now() : null;
      return {chrome, content};
    })()`);
    windowAt ??= sample.chrome;
    contentAt = sample.content;
    if (sample.chrome !== null && finishProfile) {
      const profile = await finishProfile();
      const stop = await now(t);
      const kernel = x.s.main.kernel;
      const file = x.s.release.parts[kernel].files.find(f => f.endsWith('.wasm'));
      assert.ok(file, 'the release has no kernel module');
      const kernelUrl = new URL(`c/${kernel}/${file}`, x.s.url).href;
      const packUrls = new Map(x.s.main.packs.map(id => {
        const [file] = x.s.release.parts[id].files;
        return [new URL(`c/${id}/${file}`, x.s.url).href, id];
      }));
      if (trial === 'click-pack') packUrls.set(new URL(`c/${digest}/firefox.wasm`, x.s.url).href, digest);
      console.log(JSON.stringify({trial, round, workerProfile: phase,
        startBoundMs: profileStart - start, stopBoundMs: stop - windowAt, ...workerSamples(profile, kernelUrl, packUrls)}));
      finishProfile = null;
    }
    if (sample.chrome !== null && cpuSession) cpuToolbar = await rendererSample(cpuSession, t.p, sampleBox, scheduler);
    if (tasks && sample.chrome !== null) await tasks('toolbar');
    if (sample.chrome !== null && atToolbar) await atToolbar(sample.chrome);
    if (sample.chrome !== null && sampleDir && sampleUntil === 'toolbar') {
      profile = await t.p.evaluate("bunix.session.machine.ask('firefoxSampleEnd')");
    }
    if (sample.chrome !== null && before.diagnostic) atWindow = await vmStats(t);
    if (contentAt !== null) break;
    if (Date.now() >= deadline) {
      console.log(await t.must("journalctl -b --no-pager -n 200 | grep -iE 'firefox|oom-kill|segfault' | tail -10"));
      console.log('Dock target', at, 'live Firefox', await liveFirefox(t));
      console.log(await t.sh('DISPLAY=:0 timeout 5 xprop -root _BUNIX_START _BUNIX_NOTE', 'user'));
      console.log(await t.sh('DISPLAY=:0 timeout 5 icesh clients', 'user'));
      const title = await t.sh('DISPLAY=:0 timeout 3 icesh -f getWindowTitle', 'user');
      throw Error(`Firefox did not paint its start page. Active title: ${title.stdout.trim()}`);
    }
    if (process.env.FIREFOX_DIAG === '1' && Date.now() >= inspectAt) {
      inspectAt += 30000;
      const title = await t.sh('DISPLAY=:0 timeout 3 icesh -f getWindowTitle', 'user');
      console.log(`Active window during ${phase}: ${title.stdout.trim()}`);
      console.log(await t.must("pgrep -cx firefox-esr; free -m; dmesg | grep -E 'Out of memory|Killed process|segfault' | tail -3"));
      if (process.env.PICTURES) await t.p.screenshot({path: join(process.env.PICTURES, `firefox-${phase}.png`)});
    }
    await sleep(250);
  }
  if (tasks) await tasks('page');
  if (finishProfile) {
    await finishProfile();
    throw Error('the VM worker profile has no toolbar endpoint');
  }
  if (cpuSession) {
    const cpuPage = await rendererSample(cpuSession, t.p, sampleBox, scheduler);
    await cpuSession.detach();
    assert.ok(cpuToolbar, 'no toolbar CPU sample');
    console.log(JSON.stringify({trial, round, cpuPhase: phase,
      ...rendererInterval(cpuBefore, cpuToolbar, start, windowAt)}));
    console.log(JSON.stringify({trial, round, cpuPagePhase: phase,
      ...rendererInterval(cpuBefore, cpuPage, start, contentAt)}));
  }
  if (trial === 'click-pack' && phase !== 'second') {
    console.log(JSON.stringify({trial, round, clickPackPhase: phase, ...await clickPackResult(t, phase, start, windowAt)}));
  }
  const ms = Math.round(contentAt - start);
  const windowMs = windowAt === null ? null : Math.round(windowAt - start);
  if (sampleDir) {
    if (sampleUntil === 'page') profile = await t.p.evaluate("bunix.session.machine.ask('firefoxSampleEnd')");
    assert.ok(profile, `missing ${sampleUntil} instruction profile`);
  }
  const after = {...await vmStats(t), ...await guestStats(t)};
  assert.match(await t.must('DISPLAY=:0 icesh -f getWindowTitle', 'user'), /Mozilla Firefox/i);
  const memory = memorySample(x);
  const focused = await focusedFirefox(t);
  if (saved) assert.deepEqual(focused, saved, 'the click must show the saved Firefox window');
  if (registered) await checkPreparedProfile(t, focused.pid);
  if (profile) {
    const site = x.s.site;
    mkdirSync(sampleDir, {recursive: true});
    const suffix = sampleUntil === 'toolbar' ? '-toolbar' : '';
    writeFileSync(join(sampleDir, `${trial}-${round}-${phase}${suffix}.json`),
      JSON.stringify({trial, round, phase, endpoint: sampleUntil, release: site.release, build: site.build, ...profile}), {flag: 'wx'});
    console.log(`${phase} ${sampleUntil}: ${profile.samples} guest instruction samples, ${profile.dropped} dropped`);
  }
  if (packProof) {
    const retired = packRetirement(trial === 'solo-pack' ? 1 : 0, before, atWindow, after);
    console.log(JSON.stringify({trial, round, packPhase: phase, packDigest: digest, ...retired}));
  }
  console.log(JSON.stringify({trial, round, phase, ms, windowMs, clickAt: start, before, atWindow, after, ...(tasks && {focusedPid: Number(focused.pid)}), ...memory}));
  return {ms, windowMs};
}

async function networkFirst(x, t, round) {
  // Both cases check the card before measuring guest traffic.
  const gateway = await t.must("ip -4 route show default | awk 'NR == 1 {print $3}'");
  assert.match(gateway, /^\d{1,3}(?:\.\d{1,3}){3}$/);
  const ping = `ping -nq -c 1 -W 3 ${gateway} >/dev/null`;
  const reconnect = () => t.p.evaluate("bunix.session.machine.ask('firefoxReconnect')");
  await t.must(ping);
  assert.equal(await t.p.evaluate("bunix.session.machine.ask('firefoxDisconnect')"), true);
  let probe;
  try {
    assert.equal((await t.sh(ping)).exitCode, 1, 'the disconnected probe must time out');
  } finally {
    probe = await reconnect();
  }
  assert.ok(Number.isSafeInteger(probe.sent) && probe.sent > 0, 'no probe frame reached the card');
  await t.must(ping);

  const op = trial === 'no-network' ? 'firefoxDisconnect' : 'firefoxCountFrames';
  let active = false, frames;
  try {
    const result = await showFirefox(x, t, 'first', round, {
      async beforeClick() {
        assert.equal(await t.p.evaluate(op => bunix.session.machine.ask(op), op), true);
        active = true;
      },
      async atToolbar(paintAt) {
        frames = await reconnect();
        active = false;
        const restoredAt = await now(t);
        console.log(JSON.stringify({trial, round, probe, frames, paintAt, restoredAt}));
      },
    });
    assert.ok(frames, 'no toolbar observation during the network trial');
    await t.must(ping);
    return result;
  } finally {
    if (active) await reconnect();
  }
}

async function liveFirefox(t) {
  const r = await t.sh('LC_ALL=C ps -C firefox-esr -o pid=,stat=');
  assert.ok(r.exitCode === 0 || r.exitCode === 1 && !r.stdout.trim(), r.stderr);
  assert.equal(r.stderr.trim(), '');
  const rows = r.stdout.trim().split(/\n/).map(line => line.trim()).filter(Boolean);
  for (const row of rows) assert.match(row, /^\d+\s+[A-Zt]\S*$/);
  return rows.filter(row => !/^\d+\s+Z/.test(row));
}

async function closeFirefox(t) {
  // Send the normal close request to the guest window manager.
  assert.match(await t.must('DISPLAY=:0 icesh -f getWindowTitle', 'user'), /Mozilla Firefox/i);
  await t.must('DISPLAY=:0 icesh -f close', 'user');
  const end = Date.now() + 180000;
  for (;;) {
    const live = await liveFirefox(t);
    if (!live.length) return;
    if (Date.now() >= end) {
      const windows = await t.sh('DISPLAY=:0 timeout 5 icesh clients', 'user');
      throw Error(`Firefox did not exit. Processes: ${live.join(', ')}. Windows: ${windows.stdout.trim()}`);
    }
    await sleep(1500);
  }
}

// Each trial has a fresh browser with one tab. Use its empty page as the reference.
let emptyBrowserMiB;
function memorySample(x, empty = false) {
  const processes = x.b.processes();
  const rendererMiB = Math.max(...processes.filter(p => p.type === 'renderer').map(p => p.own));
  assert.ok(Number.isFinite(rendererMiB) && rendererMiB > 0, 'renderer memory unavailable');
  if (process.env.FIREFOX_TAB_MEMORY !== '1') return {rendererMiB};
  const pages = x.b.ctx.pages();
  assert.equal(pages.length, 1, 'measure a browser with one tab');
  assert.ok(processes.some(p => p.type === ''), 'browser process unavailable');
  assert.ok(processes.every(p => Number.isFinite(p.own) && p.own > 0), 'incomplete browser memory');
  const browserMiB = processes.reduce((sum, p) => sum + p.own, 0);
  if (empty) {
    assert.equal(pages[0].url(), 'about:blank', 'measure the empty browser before setup');
    emptyBrowserMiB = browserMiB;
  }
  return {rendererMiB, browserMiB, emptyBrowserMiB};
}

async function resumeDesktop(x, round, reason) {
  await x.b.close();
  await x.browser();
  const start = performance.now();
  const t = await x.tab();
  assert.equal((await t.waitRunning()).how, 'resumed');
  const resumeMs = Math.round(performance.now() - start);
  const desktopMs = await desktop(t);
  const tabToDesktopMs = Math.round(performance.now() - start);
  console.log(JSON.stringify({trial, round, resume: reason, resumeMs, desktopMs, tabToDesktopMs,
    ...memorySample(x)}));
  return {t, desktopMs};
}

const samples = {first: [], second: [], return: []};
for (let round = firstRound; round < firstRound + rounds; round++) {
  const x = new Bench('firefox-start');
  await x.s.start();
  try {
    await x.browser();
    if (process.env.FIREFOX_TAB_MEMORY === '1') {
      await sleep(3000);
      memorySample(x, true);
    }
    const setupStart = performance.now();
    let t = await setup(x);
    const setupMs = Math.round(performance.now() - setupStart);
    const initialDesktopMs = await desktop(t);
    let desktopMs = initialDesktopMs;
    if (process.env.FIREFOX_DIAG === '1') console.log(await t.must('cat /proc/meminfo | head -3; command -v firefox-esr; dpkg-query -W firefox-esr'));
    await dismissWelcome(t, () => button(t, 'note'));
    if (registered) {
      const start = performance.now();
      const profileBytes = await prepareProfile(t);
      console.log(JSON.stringify({trial, round, profileBytes, prepareMs: Math.round(performance.now() - start)}));
    }
    if (coldProfile) {
      const start = performance.now();
      await showFirefox(x, t, 'prepare', round);
      await closeFirefox(t);
      const initialized = trial === 'initialized-profile';
      if (!initialized) await emptyInitializedProfile(t);
      await t.p.click('#m-off');
      await t.p.click('#ask-yes');
      await t.waitView('off', 60000);
      await t.p.click('#on');
      const boot = await t.mayStartAnew('the profile trial turned Linux off');
      assert.equal(boot.how, 'booted');
      assert.equal(boot.why?.code, 'snapshot-none');
      desktopMs = await desktop(t);
      await checkProfileBeforeClick(t, initialized);
      console.log(JSON.stringify({trial, round, initialized, boot: boot.how, coldDesktopMs: desktopMs,
        profileTrialMs: Math.round(performance.now() - start)}));
    }
    let saved;
    if (trial === 'saved-window' || trial === 'saved-desktop') {
      const start = performance.now();
      if (trial === 'saved-window') {
        await showFirefox(x, t, 'prepare', round);
        saved = await focusedFirefox(t);
        // The taskbar hides a focused window when its button is pressed.
        await t.p.mouse.click(...await button(t, ''));
        await t.waitFor(`!(${painted})`);
      } else {
        assert.deepEqual(await liveFirefox(t), [], 'Firefox already runs before the control save');
      }
      const snapshot = await t.p.evaluate('bunix.session.machine.suspend()');
      assert.ok(snapshot?.size > 0, 'missing desktop snapshot');
      const prepareMs = Math.round(performance.now() - start);
      const prepareDesktopMs = desktopMs;
      ({t, desktopMs} = await resumeDesktop(x, round, 'prepared'));
      console.log(JSON.stringify({trial, round, prepareMs, prepareDesktopMs, snapshotBytes: snapshot.size, saved}));
    }
    const readyToClickMs = Math.round(performance.now() - setupStart);
    console.log(JSON.stringify({trial, round, setupMs, desktopMs, initialDesktopMs, readyToClickMs, siteBytesBeforeClick: x.s.bytes, build: x.s.site.build, release: x.s.site.release, guestMiB: await t.p.evaluate('bunix.session.memoryMiB'), browser: x.b.ctx.browser()?.version(), ...memorySample(x)}));
    for (const phase of ['first', 'second']) {
      const result = ['no-network', 'network-control'].includes(trial) && phase === 'first' ? await networkFirst(x, t, round) :
        await showFirefox(x, t, phase, round, {saved: phase === 'first' ? saved : undefined});
      samples[phase].push(result);
      await closeFirefox(t);
    }
    await t.p.evaluate('bunix.session.machine.suspend()');
    ({t} = await resumeDesktop(x, round, 'return'));
    samples.return.push(await showFirefox(x, t, 'return', round));
    await closeFirefox(t);
    console.log(JSON.stringify({trial, round, siteBytesAfterReturn: x.s.bytes}));
    if (digest) console.log(JSON.stringify(packDelivery(x.s, digest, trial, round)));
  } catch (error) {
    const p = x.b?.ctx.pages().at(-1);
    if (p && process.env.PICTURES) await p.screenshot({path: join(process.env.PICTURES, 'firefox-start-failure.png')}).catch(() => {});
    throw error;
  } finally {
    await x.b?.close();
    await x.s.stop();
    drop(x.dir);
  }
}

for (const [field, label] of [['ms', 'Page content'], ['windowMs', 'Window toolbar']]) {
  console.log(`| ${label} | Runs observed / requested | Minimum ms | Median ms | Maximum ms |`);
  console.log('| --- | ---: | ---: | ---: | ---: |');
  for (const [phase, results] of Object.entries(samples)) {
    assert.equal(results.length, rounds);
    const times = results.map(r => r[field]).filter(Number.isFinite).sort((a, b) => a - b);
    if (times.length !== rounds) {
      console.log(`| ${phase} | ${times.length} / ${rounds} | unavailable | unavailable | unavailable |`);
      continue;
    }
    const middle = Math.floor(rounds / 2);
    const median = rounds % 2 ? times[middle] : (times[middle - 1] + times[middle]) / 2;
    console.log(`| ${phase} | ${rounds} / ${rounds} | ${times[0]} | ${median} | ${times.at(-1)} |`);
  }
}
