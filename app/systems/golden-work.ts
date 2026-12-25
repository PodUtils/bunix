// SPDX-License-Identifier: 0BSD
import { SetupWork as Base, type WorkOptions } from "../src/setup/work.ts";
import { forGolden, setupGolden } from "./golden-choice.ts";

/** Setup streams the selected golden once, when it makes the writable disk. */
export class SetupWork extends Base {
	constructor(o: WorkOptions) {
		super({ ...o, begin(record, release, fresh, options) {
			const copy = fresh && record.setup && setupGolden(release, record.system, record.setup.recipe.features, record);
			return copy ? o.begin(record, forGolden(release, record.system, copy.memory), fresh, { ...options, cold: false })
				: o.begin(record, release, fresh, options);
		} });
	}
}
export type { WorkOptions } from "../src/setup/work.ts";
