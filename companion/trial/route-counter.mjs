// SPDX-License-Identifier: 0BSD
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { connect, createServer } from 'node:net';
import test from 'node:test';

// Each byte is one synthetic frame with a known source card.
async function openCard(id, t) {
  const connections = [];
  const server = createServer(socket => {
    const counts = { received: 0, wrongCard: 0 };
    connections.push(counts);
    socket.on('data', bytes => {
      for (const source of bytes) {
        counts.received++;
        if (source !== id) counts.wrongCard++;
      }
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return { port: server.address().port, connections };
}

async function send(card, sources) {
  const socket = connect(card.port, '127.0.0.1');
  const closed = once(socket, 'close');
  socket.end(Buffer.from(sources));
  await closed;
}

test('each card counts frames separately for each connection', async t => {
  const first = await openCard(1, t);
  const second = await openCard(2, t);
  await send(first, [1, 1]);
  await send(second, [2, 1, 2]);
  await send(second, [2]);
  assert.deepEqual(first.connections, [{ received: 2, wrongCard: 0 }]);
  assert.deepEqual(second.connections, [
    { received: 3, wrongCard: 1 },
    { received: 1, wrongCard: 0 },
  ]);
  t.diagnostic('synthetic frames=6 connections=3 planted=1 counted=1');
});
