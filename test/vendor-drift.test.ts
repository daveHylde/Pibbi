/**
 * scripts/vendor-drift.ts: THIRD-PARTY.md parsing, version comparison and the
 * "Vendor drift" issue body, against fixture text and a stub upstream.
 */
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import { expect } from "./expect.ts";
import {
	checkDrift,
	compareVersions,
	parseThirdParty,
	readVendored,
	renderIssue,
	type Upstream,
	type UpstreamRef,
} from "../scripts/vendor-drift.ts";

const FIXTURE = `# Third-party notices

## Someone's npm-pkg

- Source: <https://github.com/someone/mono>, directory
  \`packages/npm-pkg\` (npm
  [\`@someone/npm-pkg\`](https://www.npmjs.com/package/@someone/npm-pkg) 1.2.3)
- License: MIT
- Vendored commit: \`abc\` (2026-12-01, upstream
  v1.2.3, npm published 2026-12-02)
- Vendored into: \`vendor/npm-pkg/\`

Upstream issue: [someone/mono#7](https://github.com/someone/mono/issues/7), and
the fix PR <https://github.com/someone/mono/pull/8>.

## Other's suite

- Source: <https://github.com/other/suite>
- Vendored commit: \`def\` (2026-11-30, upstream v2.0.0)
- Vendored into: \`suite/\`

## Porter's port

- Source: <https://github.com/porter/port> (npm
  [\`port\`](https://www.npmjs.com/package/port) 0.5.4)
- Ported into: \`extensions/port.ts\`
`;

test("parses each vendored section: npm version, release tag, links", () => {
	const pkgs = parseThirdParty(FIXTURE, { "vendor/npm-pkg": "See https://github.com/someone/mono/issues/9 too." });
	expect(pkgs.map((p) => p.name)).toEqual(["Someone's npm-pkg", "Other's suite"]);
	const [npm, suite] = pkgs;
	expect(npm).toMatchObject({ dir: "vendor/npm-pkg", npm: "@someone/npm-pkg", version: "1.2.3", repo: "someone/mono" });
	expect(npm.refs.map((r) => `${r.kind}/${r.number}`)).toEqual(["issues/7", "pull/8", "issues/9"]);
	expect(suite).toMatchObject({ dir: "suite", version: "2.0.0", repo: "other/suite", refs: [] });
	expect(suite.npm).toBe(undefined);
});

test("a vendored section with no version fails loudly", () => {
	expect(() => parseThirdParty("## X\n\n- Source: <https://github.com/a/b>\n- Vendored into: `vendor/x/`\n")).toThrow(/no npm version/);
});

test("compares versions numerically, prerelease before release", () => {
	expect(compareVersions("0.9.1", "0.19.0")).toBe(-1);
	expect(compareVersions("1.2.3", "1.2.3")).toBe(0);
	expect(compareVersions("2.0.0", "1.99.0")).toBe(1);
	expect(compareVersions("1.0.0-rc.1", "1.0.0")).toBe(-1);
	expect(compareVersions("v1.3.2", "1.3.2")).toBe(0);
});

function stub(latest: Record<string, string>, fixed: number[]): Upstream {
	return {
		latestNpm: async (pkg) => latest[pkg],
		latestRelease: async (repo) => latest[repo],
		fixed: async (ref: UpstreamRef) => fixed.includes(ref.number),
	};
}

test("lists packages behind upstream and patches whose fix shipped", async () => {
	const pkgs = parseThirdParty(FIXTURE);
	const drifts = await checkDrift(pkgs, stub({ "@someone/npm-pkg": "1.2.3", "other/suite": "2.1.0" }, [8]));
	const body = renderIssue(drifts) ?? "";
	expect(body).toContain("- [ ] **Other's suite** (`suite`): 2.0.0 → 2.1.0 — [changelog](https://github.com/other/suite/releases)");
	expect(body).toContain("- [ ] **Someone's npm-pkg** (`vendor/npm-pkg`): 1.2.3, up to date");
	expect(body).toContain("  - patch for [someone/mono#8](https://github.com/someone/mono/pull/8) can be dropped: upstream merged it");
	expect(body).not.toContain("#7");
});

test("nothing drifted renders no body", async () => {
	const drifts = await checkDrift(parseThirdParty(FIXTURE), stub({ "@someone/npm-pkg": "1.2.3", "other/suite": "2.0.0" }, []));
	expect(renderIssue(drifts)).toBe(null);
});

test("the real THIRD-PARTY.md parses: every vendor/ package with a version", () => {
	const root = dirname(dirname(fileURLToPath(import.meta.url)));
	const pkgs = readVendored(root);
	for (const dir of ["vendor/pi-starship", "vendor/rpiv-ask-user-question", "vendor/pi-opencode-go-rotation", "vendor/remote-pi", "vendor/pi-typesafe/dist"]) {
		expect(pkgs.some((p) => p.dir === dir && p.npm && p.version)).toBe(true);
	}
	expect(pkgs.find((p) => p.dir === "vendor/remote-pi")?.refs.map((r) => r.number)).toContain(363);
});
