// What scripts/bin/pibbi-update runs: update.ts, also from under node_modules (lib/strip-types.mjs).
import "./lib/strip-types.mjs";

const { update } = await import("./update.ts");
process.exitCode = update();
