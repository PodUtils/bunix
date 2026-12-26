// SPDX-License-Identifier: 0BSD
// Test delivery at the real dock click with an ordinary release worker.
import assert from 'node:assert/strict';
import {statSync} from 'node:fs';
import {join} from 'node:path';

export async function armClickPack(t, site, digest, phase) {
  assert.ok(!site.main.packs.includes(digest), 'the click trial must start without the extra pack');
  if (phase === 'second') return;
  if (phase === 'first') {
    assert.ok(!site.asked.some(p => p.startsWith('/c/' + digest + '/')), 'pack requested before first click');
  }
  await t.p.evaluate(({digest, abi, integrity}) => {
    const parent = document.querySelector('#desktop canvas').parentElement;
    parent.addEventListener('pointerdown', event => {
      const clicked = event.timeStamp;
      const load = async () => {
        const response = await fetch('c/' + digest + '/firefox.wasm', {integrity});
        if (!response.ok) throw Error('Firefox pack fetch returned ' + response.status);
        const module = await WebAssembly.compileStreaming(response);
        const [meta] = WebAssembly.Module.customSections(module, 'kwemu.about');
        if (!meta || JSON.parse(new TextDecoder().decode(meta)).id !== abi) throw Error('Firefox pack ABI differs');
        await bunix.session.machine.ask('packs', [module]);
        return {clicked, acknowledged: performance.now()};
      };
      globalThis.firefoxClickPack = load().catch(e => ({error: String(e)}));
    }, {capture: true, once: true});
  }, {digest, abi: site.main.packAbi, integrity: 'sha256-' + Buffer.from(digest, 'hex').toString('base64')});
}

export async function clickPackResult(t, phase, start, toolbarAt) {
  if (phase === 'second') return;
  const sample = await t.p.evaluate(() => globalThis.firefoxClickPack);
  assert.ok(sample && !sample.error, sample?.error ?? 'no click pack result');
  assert.equal(sample.clicked, start, 'pack loaded on a different click');
  assert.ok(Number.isFinite(sample.acknowledged) && sample.acknowledged >= start);
  return {loadMs: sample.acknowledged - start, beforeToolbar: toolbarAt !== null && sample.acknowledged <= toolbarAt};
}

export function packDelivery(site, digest, trial, round) {
  const onClick = trial === 'click-pack';
  const selected = onClick || site.main.packs.includes(digest);
  const requests = site.asked.filter(path => path.startsWith('/c/' + digest + '/')).length;
  const bytes = site.sentOf(digest);
  if (selected) {
    const size = onClick ? statSync(join(site.dir, 'c', digest, 'firefox.wasm')).size : site.release.parts[digest].bytes;
    assert.ok(size > 0 && requests > 0 && bytes >= size, 'candidate pack was not delivered');
  } else {
    assert.equal(requests, 0, 'unselected pack requested');
    assert.equal(bytes, 0, 'unselected pack delivered');
  }
  return {trial, round, pack: digest, selected, requests, bytes};
}
