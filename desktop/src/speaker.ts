// SPDX-License-Identifier: 0BSD
// The guest's sound on the page. The audio context is made at the first
// sound: a silent guest costs nothing.

import type { SoundEvent, SoundFormat, SoundState } from "unkernel-sdk/core/sound.ts";
import { createAudioOut, type AudioOut, type AudioOutState } from "unkernel-sdk/web/audio.ts";

export class Speaker {
	#out: AudioOut | null = null;
	/** "waiting": the browser wants a click or a key before it plays. */
	onChange: (s: AudioOutState) => void = () => {};
	#muted = false;

	#audio(): AudioOut {
		return (this.#out ??= createAudioOut({ muted: this.#muted, onChange: (s) => this.onChange(s) }));
	}

	get muted(): boolean {
		return this.#muted;
	}

	set muted(v: boolean) {
		this.#muted = v;
		if (this.#out) this.#out.muted = v;
	}

	get playing(): boolean {
		return this.#out?.playing ?? false;
	}

	/** For the tests. */
	stats(): ReturnType<AudioOut["stats"]> | null {
		return this.#out?.stats() ?? null;
	}

	state(state: SoundState, event: SoundEvent): void {
		if (this.#out || state.playing) this.#audio().onState?.(state, event);
	}

	chunk(data: Uint8Array, format: SoundFormat, _state: SoundState): void {
		this.#audio().onChunk?.({ data, format, frames: data.length / format.frameBytes });
	}

	async close(): Promise<void> {
		await this.#out?.close();
		this.#out = null;
	}
}
