// SPDX-License-Identifier: 0BSD
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';

export async function dismissWelcome(t, noteButton) {
  const config = 'grep -qx "welcome 0" ~/.config/bunix/look.conf';
  const where = () => t.sh('DISPLAY=:0 web-desktop-shell where note', 'user');
  if ((await where()).exitCode !== 0) {
    if ((await t.sh(config, 'user')).exitCode === 0) return;
    // The release shell publishes the taskbar before it draws the welcome note.
    // On a short screen note_open omits it. Check the guest layout at its DPI.
    const resources = await t.must('DISPLAY=:0 xrdb -query', 'user');
    const dpi = Number(/^Xft\.dpi:[ \t]*(\d+)/m.exec(resources)?.[1] ?? 96);
    const scale = dpi < 108 ? 1 : dpi < 132 ? 1.25 : dpi < 180 ? 1.5 : 2;
    const scaled = px => Math.round(px * scale);
    const shared = await t.must('for p in "$HOME"/PC/*; do if test -e "$p" || test -L "$p"; then echo shared; break; fi; done', 'user');
    const lines = shared === 'shared' ? 3 : 2;
    const height = await t.p.evaluate('document.querySelector("#desktop canvas").height');
    if (height < scaled(138 + lines * 64) + 2 * scaled(28) + scaled(60)) return;
    const limit = Date.now() + 60000;
    while ((await where()).exitCode !== 0) {
      assert.ok(Date.now() < limit, 'desktop welcome note did not appear');
      await sleep(250);
    }
  }
  await t.p.mouse.click(...await noteButton());
  const end = Date.now() + 15000;
  while ((await t.sh(config, 'user')).exitCode !== 0) {
    assert.ok(Date.now() < end, 'desktop welcome note did not close');
    await sleep(250);
  }
}
