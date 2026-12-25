// SPDX-License-Identifier: 0BSD
// Disconnect the guest card only during a first launch on a test site.
import { Vm } from '../../mem/src/vm.ts';
import '../../app/src/vm-worker.ts';

const start = Vm.start;
Vm.start = function (cfg, port, log, output, hooks) {
  const call = hooks.call;
  let restore;
  hooks.call = (vm, op, arg) => {
    if (op === 'firefoxDisconnect') {
      if (restore) throw Error('the test already disconnected the card');
      const {net, kernel} = vm.kernel;
      if (!net || typeof net.send !== 'function' || typeof kernel.receiveFrame !== 'function') {
        throw Error('the guest has no network card');
      }
      const send = net.send, receive = kernel.receiveFrame;
      const dropped = {sent: 0, received: 0};
      net.send = () => { dropped.sent++; };
      kernel.receiveFrame = () => { dropped.received++; };
      restore = () => {
        net.send = send;
        kernel.receiveFrame = receive;
        return dropped;
      };
      return true;
    }
    if (op === 'firefoxReconnect') {
      if (!restore) throw Error('the test did not disconnect the card');
      const counts = restore();
      restore = undefined;
      return counts;
    }
    return call(vm, op, arg);
  };
  return start.call(this, cfg, port, log, output, hooks);
};
