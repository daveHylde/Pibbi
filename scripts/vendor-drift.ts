/**
 * Vendor drift: which vendored packages are behind upstream, and which local
 * patches an upstream fix has made droppable.
 *
 * Reads every `THIRD-PARTY.md` section with a `Vendored into:` line, plus that
 * package's `vendor/<dir>/PATCHES.md` when present. The current version is the
 * npm version the section's Source line names, else the `upstream vX` of its
 * `Vendored commit:` line (compared with the repo's latest GitHub release).
 * Every GitHub issue or PR the section or PATCHES.md links is a patch's
 * upstream report: closed as completed, or merged, means its patch can go.
 *
 * Prints the "Vendor drift" issue body on drift, nothing otherwise; a failed
 * lookup exits non-zero. `.github/workflows/vendor-drift.yml` runs it weekly.
 *
 *   node --experimental-strip-types scripts/vendor-drift.ts
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type UpstreamRef = { repo: string; kind: "issues" | "pull"; number: number; url: string };

export type Vendored = {
	name: string;
	dir: string;
	source: string;
	/** GitHub `owner/repo` of the Source URL, when it is on GitHub. */
	repo?: string;
	/** npm package name; absent when the section only records a release tag. */
	npm?: string;
	version: string;
	refs: UpstreamRef[];
};

export type Drift = { pkg: Vendored; latest: string; behind: boolean; droppable: UpstreamRef[] };

export interface Upstream {
	latestNpm(pkg: string): Promise<string>;
	/** Latest release tag of `owner/repo`, leading `v` stripped. */
	latestRelease(repo: string): Promise<string>;
	/** True when the issue closed as completed or the PR merged. */
	fixed(ref: UpstreamRef): Promise<boolean>;
}

const REF = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(issues|pull)\/(\d+)/g;

/** `patches` maps a package's top-level vendor dir (`vendor/x`) to its PATCHES.md text. */
export function parseThirdParty(md: string, patches: Record<string, string> = {}): Vendored[] {
	const out: Vendored[] = [];
	for (const section of md.split(/^## /m).slice(1)) {
		const into = section.match(/^- Vendored into: `([^`]+)`/m);
		if (!into) continue;
		const name = section.slice(0, section.indexOf("\n")).trim();
		const dir = into[1].replace(/\/$/, "");
		const source = section.match(/^- Source: <([^>]+)>/m)?.[1];
		if (!source) throw new Error(`${name}: no "- Source: <url>" line`);
		const npm = section.match(/npm\s+\[`([^`]+)`\]\([^)]*\)\s+v?(\d[\w.-]*)/);
		const tag = section.match(/^- Vendored commit:[^\n]*(?:\n {2}[^\n]*)*?upstream\s+v(\d[\w.-]*)/m);
		const version = npm?.[2] ?? tag?.[1];
		if (!version) throw new Error(`${name}: no npm version and no "upstream vX" in its Vendored commit line`);
		const vendorDir = dir.split("/").slice(0, 2).join("/");
		const refs = new Map<string, UpstreamRef>();
		for (const m of (section + "\n" + (patches[vendorDir] ?? "")).matchAll(REF)) {
			refs.set(m[0], { repo: m[1], kind: m[2] as UpstreamRef["kind"], number: Number(m[3]), url: m[0] });
		}
		out.push({
			name,
			dir,
			source,
			repo: source.match(/github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/)?.[1],
			npm: npm?.[1],
			version,
			refs: [...refs.values()],
		});
	}
	return out;
}

/** Numeric dot-segment compare; a prerelease suffix sorts before its release. */
export function compareVersions(a: string, b: string): number {
	const split = (v: string) => {
		const [core, pre] = v.replace(/^v/, "").split("-", 2);
		return { nums: core.split(".").map((n) => Number.parseInt(n, 10) || 0), pre };
	};
	const x = split(a);
	const y = split(b);
	for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
		const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
		if (d) return Math.sign(d);
	}
	if (x.pre === y.pre) return 0;
	if (x.pre === undefined) return 1;
	if (y.pre === undefined) return -1;
	return x.pre < y.pre ? -1 : 1;
}

export async function checkDrift(pkgs: Vendored[], up: Upstream): Promise<Drift[]> {
	return Promise.all(
		pkgs.map(async (pkg) => {
			let latest: string;
			if (pkg.npm) latest = await up.latestNpm(pkg.npm);
			else if (pkg.repo) latest = await up.latestRelease(pkg.repo);
			else throw new Error(`${pkg.name}: neither an npm package nor a GitHub source to compare with`);
			const fixed = await Promise.all(pkg.refs.map((r) => up.fixed(r)));
			return {
				pkg,
				latest,
				behind: compareVersions(pkg.version, latest) < 0,
				droppable: pkg.refs.filter((_, i) => fixed[i]),
			};
		}),
	);
}

/** The "Vendor drift" issue body, or null when nothing drifted. */
export function renderIssue(drifts: Drift[]): string | null {
	const lines: string[] = [];
	for (const d of drifts) {
		if (!d.behind && d.droppable.length === 0) continue;
		const where = `**${d.pkg.name}** (\`${d.pkg.dir}\`)`;
		const changelog = d.pkg.repo ? ` — [changelog](https://github.com/${d.pkg.repo}/releases)` : "";
		lines.push(
			d.behind
				? `- [ ] ${where}: ${d.pkg.version} → ${d.latest}${changelog}`
				: `- [ ] ${where}: ${d.pkg.version}, up to date`,
		);
		for (const r of d.droppable) {
			const what = r.kind === "pull" ? "merged" : "closed";
			lines.push(`  - patch for [${r.repo}#${r.number}](${r.url}) can be dropped: upstream ${what} it`);
		}
	}
	if (lines.length === 0) return null;
	return [
		"Vendored packages behind upstream, or carrying a patch upstream has fixed.",
		"Re-vendor each with the recipe in its `THIRD-PARTY.md` section (or `PATCHES.md`), drop the patches listed, and record the new version in the same commit.",
		"",
		...lines,
		"",
		"Updated weekly by `.github/workflows/vendor-drift.yml` (`scripts/vendor-drift.ts`); closed when nothing has drifted.",
		"",
	].join("\n");
}

export function readVendored(root: string): Vendored[] {
	const md = readFileSync(join(root, "THIRD-PARTY.md"), "utf8");
	const patches: Record<string, string> = {};
	for (const pkg of parseThirdParty(md)) {
		const vendorDir = pkg.dir.split("/").slice(0, 2).join("/");
		const file = join(root, vendorDir, "PATCHES.md");
		if (existsSync(file)) patches[vendorDir] = readFileSync(file, "utf8");
	}
	return parseThirdParty(md, patches);
}

async function getJson(url: string, headers: Record<string, string> = {}): Promise<any> {
	const res = await fetch(url, { headers });
	if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
	return res.json();
}

export function liveUpstream(token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN): Upstream {
	const gh: Record<string, string> = { Accept: "application/vnd.github+json", "User-Agent": "pibbi-vendor-drift" };
	if (token) gh.Authorization = `Bearer ${token}`;
	return {
		async latestNpm(pkg) {
			return (await getJson(`https://registry.npmjs.org/${pkg.replace("/", "%2f")}/latest`)).version;
		},
		async latestRelease(repo) {
			return String((await getJson(`https://api.github.com/repos/${repo}/releases/latest`, gh)).tag_name).replace(/^v/, "");
		},
		async fixed(ref) {
			if (ref.kind === "pull") return (await getJson(`https://api.github.com/repos/${ref.repo}/pulls/${ref.number}`, gh)).merged_at != null;
			const issue = await getJson(`https://api.github.com/repos/${ref.repo}/issues/${ref.number}`, gh);
			return issue.state === "closed" && issue.state_reason !== "not_planned";
		},
	};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const root = dirname(dirname(fileURLToPath(import.meta.url)));
	const body = renderIssue(await checkDrift(readVendored(root), liveUpstream()));
	if (body) process.stdout.write(body);
}
