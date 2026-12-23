// SPDX-License-Identifier: 0BSD
// The kernel's worker of the test page: the real disk, the plain image.

import { hooks } from "../../app/src/disks.ts";
import { serveVm } from "../../mem/src/serve-vm.ts";
import { desktopHooks } from "../src/hooks.ts";

serveVm({ openData: hooks.openData, ...desktopHooks });
