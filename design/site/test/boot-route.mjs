// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";

// Run inside a disposable tab. Change only the first boot in setup.
export function watchSetupBoot(useGolden) {
	const app = window.bunix, begin = app.begin.bind(app);
	window.setupBoots = [];
	app.begin = (record, release, fresh, options) => {
		if (fresh) {
			if (!options?.cold || !release.systems[record.system].golden || record.setup?.recipe.features.length !== 0)
				throw Error("This trial needs text setup with a cold first boot and published prepared memory.");
			if (useGolden) options = { ...options, cold: false };
		}
		const session = begin(record, release, fresh, options);
		const start = session.start.bind(session);
		session.start = async (...args) => {
			const result = await start(...args);
			window.setupBoots.push({ fresh, how: session.how });
			return result;
		};
		return session;
	};
}

export function bootResult(boots, expected, paths, release) {
	assert.equal(boots.filter(s => s.fresh).length, 1, "expected one new machine");
	assert.equal(boots.find(s => s.fresh).how, expected, "the first boot must take the selected route");
	const byRole = {};
	for (const role of ["golden", "image"]) {
		const seen = new Set();
		for (const [phase, path] of paths) {
			const [, directory, digest, file] = path.split("/");
			if (phase !== "address" && directory === "c" && release.parts[digest]?.role === role)
				seen.add(digest + "/" + file);
		}
		byRole[role] = seen.size;
	}
	assert.ok(byRole.image > 0, "missing base image requests");
	assert.equal(byRole.golden > 0, expected === "source", "prepared memory requests disagree with the guest");
	return { boots, distinctPiecesSinceClick: byRole };
}
