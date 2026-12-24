// SPDX-License-Identifier: 0BSD
// Lab: one program of the guest in a browser window of its own. The page of
// the desktop opened it, and answers its port (lab.ts, open()).

import { makePainter } from "../src/painter.ts";
import { Pane } from "../src/pane.ts";
import type { FromPane, ToPane } from "../src/pane-messages.ts";
import { PanePort } from "../src/pane-port.ts";

export type ToViewer = { t: "pane"; m: ToPane } | { t: "pictures"; port: MessagePort } | { t: "title"; title: string } | { t: "gone"; why: string };

const c = new MessageChannel(), q = new URLSearchParams(location.search);
const out = (m: FromPane) => {
	if (!pictures?.out(m)) c.port1.postMessage(m);
};
const drawn: number[] = [];
let pictures: PanePort | null = null;
const pane: Pane = new Pane(document.getElementById("desk")!, { display: Number(q.get("display") ?? 1), label: "program", painter: (q.get("paint") ?? "auto") as Parameters<typeof makePainter>[0], out, onDraw: (_, at) => void drawn.push(at) });
pictures = new PanePort(pane);
c.port1.onmessage = ({ data: d }: MessageEvent<ToViewer>) => {
	if (d.t === "pane") pane.take(d.m);
	else if (d.t === "pictures") pictures!.connect(d.port);
	else if (d.t === "title") document.title = d.title;
	else document.title = `gone: ${d.why}`;
};
Object.assign(window, { pane, pictures, drawn });
opener.postMessage({ t: "viewer", window: Number(q.get("window")) }, location.origin, [c.port2]);
pane.box.focus();
