// Part 4 of 4 of ci-watch.test.ts: see parts.ts.
import { runPart } from "./parts.ts";

runPart(4);
await import("./ci-watch.test.ts");
export {}; // a module, for the await
