// What scripts/bin/forge runs: forge.ts, also from under node_modules (lib/strip-types.mjs).
import "./lib/strip-types.mjs";

await import("./forge.ts");
