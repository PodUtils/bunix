// SPDX-License-Identifier: 0BSD
// What the page asks of the scene beside the text (app/src/look.ts). The
// scene itself is being made: it will be a class Stage in a file stage.js,
// new Stage(facts, options), that listens to app/src/scene.ts.

export interface StageOptions {
	/** Draw on a 2D canvas, as in a browser without WebGL. */
	flat?: boolean;
	/** False: only the end of each way, for the time when Linux needs the CPU. */
	steps?: boolean;
}

export interface Stage {
	/** The scene goes over into the window. When the promise ends, show Linux, and call away(). */
	cover(): Promise<void>;
	/** Linux has the window: the scene gives back its memory and the WebGL context. */
	away(): void;
	/** Linux sleeps: the scene comes back from the window. */
	back(): Promise<void>;
	end(): void;
}
