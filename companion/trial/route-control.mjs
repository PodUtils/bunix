// SPDX-License-Identifier: 0BSD
import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { MessageChannel } from 'node:worker_threads';
import { GuestLink, HostLink } from '../../mem/src/netlink.ts';

test('one route delivers each marker once across park and resume', { timeout: 5000 }, async (t) => {
    const control = new MessageChannel();
    const data = new MessageChannel();
    t.after(() => {
        control.port1.close();
        control.port2.close();
        data.port1.close();
    });
    const transferred = once(control.port2, 'message');
    control.port1.postMessage(data.port2, [data.port2]);
    const [hostPort] = await transferred;
    t.after(() => hostPort.close());

    const sent = [];
    const received = [];
    let reply;
    const host = new HostLink({
        attach(sink) { reply = (frame) => sink.receiveFrame(frame); },
        send(frame) { sent.push([...frame]); },
    });
    host.connect(hostPort);
    const guest = new GuestLink(data.port1, new Uint8Array(6));
    guest.attach({ receiveFrame(frame) { received.push([...frame]); } });

    const datagram = (marker) => {
        const frame = new Uint8Array(43);
        frame.set([8, 0, 0x45, 0, 0, 29], 12);
        frame[23] = 17;
        frame.set([0, 1, 0, 2, 0, 9, 0, 0, marker], 34);
        return frame;
    };
    const outbound = datagram(1);
    const inbound = datagram(2);
    guest.send(outbound.slice());
    await guest.pause();
    assert.deepEqual(sent, [[...outbound]]);

    const wake = Promise.withResolvers();
    guest.onWant = wake.resolve;
    reply(inbound.slice());
    await wake.promise;
    assert.deepEqual(received, []);
    guest.resume();
    // The pause acknowledgement follows all frames from the preceding resume.
    await guest.pause();
    assert.deepEqual(sent, [[...outbound]]);
    assert.deepEqual(received, [[...inbound]]);
    assert.equal(host.dropped, 0);
    console.log('unchanged route: card=1 parked_guest=0 resumed_guest=1 dropped=0');
});
