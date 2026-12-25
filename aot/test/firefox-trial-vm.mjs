// SPDX-License-Identifier: 0BSD
// Run trial calls through the worker that owns the guest and its desktop.
import { CodedError } from '../../mem/src/codes.ts';
import { serveVm } from '../../mem/src/serve-vm.ts';
import { machineHooks } from '../../app/src/disks.ts';

export function serveFirefoxTrial(calls, options = {}) {
  const machine = machineHooks(() => close());
  let devices;
  serveVm({
    ...machine,
    async openData(cfg, log) {
      const {desktop} = cfg.extra;
      if (desktop) {
        try {
          devices = (await import(desktop)).desktopHooks;
        } catch (e) {
          throw new CodedError('content-missing', 'the devices of the desktop: ' + e.message);
        }
      }
      return machine.openData(cfg, log);
    },
    options: (...args) => ({...machine.options(...args), ...devices?.options(...args), ...options}),
    started(vm, restored) {
      machine.started(vm, restored);
      devices?.started(vm, restored);
    },
    looks: [...machine.looks ?? [], 'desktop'],
    async call(vm, op, arg) {
      if (Object.hasOwn(calls, op)) return calls[op](vm, arg);
      if (op === 'desktop' && devices) return devices.call(vm, op, arg);
      return machine.call(vm, op, arg);
    },
  });
}
