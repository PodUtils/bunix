// SPDX-License-Identifier: 0BSD
import assert from 'node:assert/strict';
import { dismissWelcome } from './firefox-welcome.mjs';

async function visit({height = 666, dpi = 96, shared = false, seen = false, appearsAt = 1}) {
  let polls = 0, clicks = 0;
  const tab = {
    p: {
      evaluate: async () => height,
      mouse: {click: async (x, y) => {
        assert.deepEqual([x, y], [684, 396]);
        assert.ok(polls >= appearsAt, 'welcome button is not visible');
        clicks++;
      }},
    },
    async sh(cmd) {
      if (cmd.includes('where note')) return {exitCode: ++polls >= appearsAt ? 0 : 1};
      assert.ok(cmd.includes('welcome 0'));
      return {exitCode: seen || clicks ? 0 : 1};
    },
    async must(cmd) {
      if (cmd.includes('xrdb -query')) return `Xft.dpi:\t${dpi}`;
      assert.ok(cmd.includes('/PC/'));
      return shared ? 'shared' : '';
    },
  };
  await dismissWelcome(tab, () => [684, 396]);
  return clicks;
}

assert.equal(await visit({appearsAt: 3}), 1);
assert.equal(await visit({height: 382, appearsAt: 2}), 1);
assert.equal(await visit({appearsAt: Infinity, height: 381}), 0);
assert.equal(await visit({appearsAt: Infinity, shared: true, height: 445}), 0);
assert.equal(await visit({appearsAt: Infinity, height: 740, dpi: 192}), 0);
assert.equal(await visit({appearsAt: Infinity, seen: true}), 0);
assert.equal(await visit({}), 1);
console.log('Delayed and visible welcome notes closed. Short screens and prior dismissal passed.');
