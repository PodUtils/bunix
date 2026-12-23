// SPDX-License-Identifier: 0BSD
// The entry of the kernel's worker.

import { serveVm } from "../../mem/src/serve-vm.ts";
import { hooks } from "./disks.ts";

serveVm(hooks);
