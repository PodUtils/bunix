// SPDX-License-Identifier: 0BSD
// Disconnect the guest card only during a first launch on a test site.
import { Vm } from '../../mem/src/vm.ts';
import '../../app/src/vm-worker.ts';

const start = Vm.start;
Vm.start = function (cfg, port, log, output, hooks) {
  const call = hooks.call;
  let restore;
  hooks.call = (vm, op, arg) => {
    if (op === 'firefoxDisconnect' || op === 'firefoxCountFrames') {
      if (restore) throw Error('a network trial is active');
      const {net, kernel} = vm.kernel;
      if (!net || typeof net.send !== 'function' || typeof kernel.receiveFrame !== 'function') {
        throw Error('the guest has no network card');
      }
      const send = net.send, receive = kernel.receiveFrame;
      const counts = {sent: 0, received: 0};
      const connected = op === 'firefoxCountFrames';
      net.send = function (...args) {
        counts.sent++;
        if (connected) return send.apply(this, args);
      };
      kernel.receiveFrame = function (...args) {
        counts.received++;
        if (connected) return receive.apply(this, args);
      };
      restore = () => {
        net.send = send;
        kernel.receiveFrame = receive;
        return counts;
      };
      return true;
    }
    if (op === 'firefoxReconnect') {
      if (!restore) throw Error('no active network trial');
      const counts = restore();
      restore = undefined;
      return counts;
    }
    return call(vm, op, arg);
  };
  return start.call(this, cfg, port, log, output, hooks);
};
