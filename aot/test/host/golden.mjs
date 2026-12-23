// SPDX-License-Identifier: 0BSD
// Install the golden snapshot of web/image/golden.mjs on another store: the
// snapshot names the disk that it was made with, and the import of the same
// bytes gives a disk with another id. The caller has just imported
// golden.disk.gz, so the bytes are the same: then the state of the new disk
// takes the place of the old one. Never do this for a disk that a guest has
// written: the check of the generation is what protects its data.
export function bindGolden(snapshot, state) {
	const i = snapshot.disks.findIndex((d) => !d.identity.startsWith("distro "));
	if (i !== 1 || snapshot.disks.length !== 2) throw new Error("the golden snapshot needs the image and one data disk");
	const disks = [...snapshot.disks];
	disks[i] = { name: state.name, identity: state.identity, gen: state.gen, ...(state.stamp === undefined ? {} : { stamp: state.stamp }) };
	return { ...snapshot, disks };
}
