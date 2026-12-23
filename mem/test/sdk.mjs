// SPDX-License-Identifier: 0BSD
// Lets Node find the SDK that the build patched (app/build.sh sdk), for
// modules that import it by its name. A test imports this file first.
import { registerHooks } from "node:module";

const sdk = new URL("../../app/.work/sdk/js/", import.meta.url).href;
registerHooks({ resolve: (name, context, next) => (name.startsWith("unkernel-sdk/") ? { url: sdk + name.slice(13), shortCircuit: true } : next(name, context)) });
