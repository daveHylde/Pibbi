// Part 3 of 3 of ci-watch.test.ts: see parts.ts.
import { runPart } from "./parts.ts";

runPart(3);
await import("./ci-watch.test.ts");
export {}; // a module, for the await
