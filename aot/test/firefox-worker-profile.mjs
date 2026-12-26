// SPDX-License-Identifier: 0BSD
// Sample the VM worker only. Keep the guest's kernel and site bytes intact.
export async function startWorkerProfile(browser, url) {
  const session = await browser.newBrowserCDPSession();
  try {
    const {targetInfos} = await session.send('Target.getTargets');
    const workers = targetInfos.filter(t => t.type === 'worker' && t.url === url);
    if (workers.length !== 1) throw Error('expected one worker with the VM script URL');
    const {sessionId} = await session.send('Target.attachToTarget', {targetId: workers[0].targetId, flatten: false});
    let nextId = 0;
    async function send(method, params = {}) {
      const id = ++nextId;
      let done;
      const response = new Promise(resolve => { done = resolve; });
      const receive = event => {
        if (event.sessionId !== sessionId) return;
        const message = JSON.parse(event.message);
        if (message.id === id) done(message);
      };
      session.on('Target.receivedMessageFromTarget', receive);
      let timer;
      try {
        await session.send('Target.sendMessageToTarget', {sessionId, message: JSON.stringify({id, method, params})});
        const reply = await Promise.race([response, new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error('VM profiler timed out during ' + method)), 15000);
        })]);
        if (reply.error) throw Error(method + ': ' + reply.error.message);
        return reply.result;
      } finally {
        clearTimeout(timer);
        session.off('Target.receivedMessageFromTarget', receive);
      }
    }
    await send('Profiler.enable');
    await send('Profiler.setSamplingInterval', {interval: 2000});
    await send('Profiler.start');
    return async () => {
      try {
        const {profile} = await send('Profiler.stop');
        return profile;
      } finally {
        await session.detach();
      }
    };
  } catch (error) {
    await session.detach();
    throw error;
  }
}

export function workerSamples(profile, kernelUrl, packUrls = new Map()) {
  const urls = new Set();
  let streamed = false;
  for (const {callFrame: frame} of profile.nodes) {
    if (kernelUrl && frame.url === kernelUrl) streamed = true;
    if (!frame.url.startsWith('wasm://')) continue;
    if (/^\$?user_mode_loop$/.test(frame.functionName) ||
        (!kernelUrl && /^\$?z_erofs_zstd_decompress$/.test(frame.functionName))) urls.add(frame.url);
  }
  // Prefer the release asset. A module compiled from bytes can have an opaque URL.
  const source = streamed ? kernelUrl : urls.size === 1 ? urls.values().next().value : null;
  const byId = new Map(profile.nodes.map(n => [n.id, n]));
  const parent = new Map();
  for (const node of profile.nodes) {
    for (const child of node.children ?? []) {
      if (parent.has(child) || !byId.has(child)) throw Error('invalid worker profile tree');
      parent.set(child, node.id);
    }
  }
  // A module compiled from cached bytes can lack its release URL.
  const packLeafSamples = Object.fromEntries([...packUrls.values()].map(id => [id, null]));
  for (const {callFrame} of profile.nodes) {
    const id = packUrls.get(callFrame.url);
    if (id !== undefined) packLeafSamples[id] = 0;
  }
  const counts = new Map();
  let unpack = 0, kernelLeaves = 0;
  const classified = new Map();
  function inUnpack(id) {
    const path = new Set();
    while (!classified.has(id) && id !== undefined) {
      if (path.has(id) || !byId.has(id)) throw Error('invalid worker profile stack');
      const frame = byId.get(id).callFrame;
      if (/^\$?z_erofs_zstd_decompress$/.test(frame.functionName) && frame.url === source) {
        classified.set(id, true);
        break;
      }
      path.add(id);
      id = parent.get(id);
    }
    const match = classified.get(id) ?? false;
    for (const part of path) classified.set(part, match);
    return match;
  }
  if (!profile.samples?.length || profile.samples.length !== profile.timeDeltas?.length) {
    throw Error('empty or incomplete worker profile');
  }
  for (const id of profile.samples) {
    if (inUnpack(id)) unpack++;
    const frame = byId.get(id).callFrame;
    const pack = packUrls.get(frame.url);
    if (pack !== undefined) packLeafSamples[pack]++;
    const kernel = frame.url === source;
    if (kernel) kernelLeaves++;
    const prefix = kernel ? 'kernel ' : frame.url.startsWith('wasm://') ? 'wasm ' : '';
    const name = prefix + (frame.functionName || '(unnamed)');
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return {samples: profile.samples.length, packLeafSamples, kernelLeafSamples: source ? kernelLeaves : null,
    erofsZstdSamples: source ? unpack : null,
    top: [...counts].sort((a, b) => b[1] - a[1]).slice(0, 12)};
}
