// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";

// Browser request events can include cache hits. Count requests at the test server.
export function observeProbe(origin, release) {
	const port = Number(new URL(origin).port);
	const system = release.systems[release.system];
	const image = release.parts[system.image];
	assert.ok(image.piece > 0 && image.files.length > 2, "the speed check needs two full pieces");
	const paths = image.files.slice(0, 2).map(file => "/c/" + system.image + "/" + file);
	const counts = paths.map(() => ({ beforeClick: 0, afterClick: 0, finished: 0 }));
	const starts = channel("http.server.request.start"), ends = channel("http.server.response.finish");
	let phase = "beforeClick";
	function index(request) {
		return request.socket.localPort === port ? paths.indexOf(request.url) : -1;
	}
	function start({ request }) {
		const i = index(request);
		if (i >= 0) counts[i][phase]++;
	}
	function finish({ request, response }) {
		const i = index(request);
		if (i >= 0 && response.statusCode === 200) counts[i].finished++;
	}
	starts.subscribe(start);
	ends.subscribe(finish);
	return {
		click() { phase = "afterClick"; },
		result() { return { image: system.image, pieceBytes: image.piece, counts }; },
		close() {
			starts.unsubscribe(start);
			ends.unsubscribe(finish);
		},
	};
}
