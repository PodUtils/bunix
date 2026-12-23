// SPDX-License-Identifier: 0BSD
// The guest's sound on the page. The audio context is made at the first
// sound: a silent guest costs nothing.

import { SOUND_FORMAT_S16_LE, SOUND_FORMAT_U8, type SoundFormat } from "unkernel-sdk/core/sound.ts";
import { createAudioOut, type AudioOut, type AudioOutState } from "unkernel-sdk/web/audio.ts";
import type { Pcm, ToPage } from "./protocol.ts";

/** The form that the player of the SDK takes. */
const format = (p: Pcm): SoundFormat => ({
	rate: p.rate, channels: p.channels, format: p.sample === "u8" ? SOUND_FORMAT_U8 : SOUND_FORMAT_S16_LE, frameBytes: p.channels * (p.sample === "u8" ? 1 : 2),
});

export class Speaker {
	#out: AudioOut | null = null;
	/** "waiting": the browser wants a click or a key before it plays. */
	onChange: (s: AudioOutState) => void = () => {};
	#muted = false;
	#volume = 100;
	/** Frames that came from the guest. */
	frames = 0;

	#audio(): AudioOut {
		if (!this.#out) {
			this.#out = createAudioOut({ muted: this.#muted, onChange: (s) => this.onChange(s) });
			this.volume = this.#volume;
		}
		return this.#out;
	}

	/** 0 to 100, as the user hears it: half is half as loud. */
	get volume(): number {
		return this.#volume;
	}

	set volume(v: number) {
		this.#volume = Math.min(100, Math.max(0, Math.round(v)));
		if (this.#out) this.#out.volume = (this.#volume / 100) ** 2;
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

	event(event: (ToPage & { t: "sound" })["event"], pcm: Pcm | null): void {
		if (!this.#out && event !== "start") return;
		this.#audio().onState?.({ open: event !== "close", playing: event === "start", format: pcm && format(pcm) }, event === "format" ? "prepare" : event);
	}

	samples(data: Uint8Array, pcm: Pcm): void {
		const f = format(pcm), frames = data.length / f.frameBytes;
		this.frames += frames;
		this.#audio().onChunk?.({ data, format: f, frames });
	}

	async close(): Promise<void> {
		await this.#out?.close();
		this.#out = null;
	}
}
