// SPDX-License-Identifier: 0BSD
// A boolean cannot distinguish a proved older checkpoint from a write in
// progress. Retain the worker's status cell so the test knows which it saw.
export const recordCloseResult = `;(() => {
	const send = Worker.prototype.postMessage;
	Worker.prototype.postMessage = function(m, ...rest) {
		if (m?.t === "save-now") globalThis.reviewCloseResult = m.done;
		return send.call(this, m, ...rest);
	};
})()`;
