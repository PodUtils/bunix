// SPDX-License-Identifier: 0BSD
// Disconnect the guest card only during a first launch on a test site.
import { serveFirefoxTrial } from './firefox-trial-vm.mjs';

const active = new WeakMap();

function countFrames(vm, connected) {
  if (active.has(vm)) throw Error('a network trial is active');
  const {net, kernel} = vm.kernel;
  if (!net || typeof net.send !== 'function' || typeof kernel.receiveFrame !== 'function') {
    throw Error('the guest has no network card');
  }
  const send = net.send, receive = kernel.receiveFrame;
  const counts = {sent: 0, received: 0};
  net.send = function (...args) {
    counts.sent++;
    if (connected) return send.apply(this, args);
  };
  kernel.receiveFrame = function (...args) {
    counts.received++;
    if (connected) return receive.apply(this, args);
  };
  active.set(vm, () => {
    net.send = send;
    kernel.receiveFrame = receive;
    return counts;
  });
  return true;
}

serveFirefoxTrial({
  firefoxCountFrames: vm => countFrames(vm, true),
  firefoxDisconnect: vm => countFrames(vm, false),
  firefoxReconnect(vm) {
    const restore = active.get(vm);
    if (!restore) throw Error('no active network trial');
    active.delete(vm);
    return restore();
  },
});
