// SPDX-License-Identifier: 0BSD
// Exit code 0 when the registry answers.
const ok = await fetch("http://127.0.0.1:4873/express").then((r) => r.ok, () => false);
process.exit(ok ? 0 : 1);
