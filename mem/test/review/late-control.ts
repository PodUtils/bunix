// SPDX-License-Identifier: 0BSD
// Model a cold guest that does not listen on the control port until after login.
import { VsockError, VsockHost } from "unkernel-sdk/core/vsock.ts";
import { Vm } from "../../src/vm.ts";
import "../../../app/src/vm-worker.ts";

const start = Vm.start;
Vm.start = async (cfg, ...rest) => start({ ...cfg, noSource: true }, ...rest);
const connect = VsockHost.prototype.connect;
const late = location.search === "?late";
let first: number | undefined;
VsockHost.prototype.connect = function (port, opts) {
	if (port === 1022) {
		first ??= performance.now();
		if (!late || performance.now() - first < 65_000) return Promise.reject(new VsockError("ECONNREFUSED", "the service is starting"));
	}
	return connect.call(this, port, opts);
};
