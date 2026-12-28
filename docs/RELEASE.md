# Releasing Pibbi

Pibbi releases are one commit on `main` plus one tag. The tag is the release:
pushing it publishes to npm (see Publishing); what a user's Pi reads out of
`package.json` on their checkout is the same version either way — `npm:pibbi`
and the `git:` source load the same package.

## Every change

1. Land the change on a ticket branch with its tests. The package-load smoke
   (`npm run smoke`) and the unit suites (`npm test`, and the Go tests and vet, `npm run test:go`) must pass against the
   pinned Pi release and `latest`. On a push CI runs the smoke on both and the
   unit suite on the pinned release only; its daily or hand-started run
   (`gh workflow run smoke.yml --ref <branch>`) runs the suite on both.
2. In the same change, write its changelog entry as a fragment,
   `changelog.d/<issue>-<slug>.md` ([format](../changelog.d/README.md)), not in
   `CHANGELOG.md`. Write it for a user reading "Extension Updates", not out of
   commits: what changed in behaviour, what they now have to do (usually
   nothing), and how it was verified.

## The release commit

1. Bump `version` in `package.json`. Pibbi ships `1.0.0`-style versions; the
   minor number is the feature line, the patch number is the fix.
2. Join the entries, from the repo root:

   ```bash
   node --experimental-strip-types scripts/changelog-join.ts <version> [YYYY-MM-DD]
   ```

   It moves what `[Unreleased]` holds and every fragment into a new
   `## [<version>] - <date>` section (the date defaults to today, UTC), grouped by
   heading, leaves `[Unreleased]` empty and deletes the fragments. It refuses,
   changing nothing, a malformed version, a malformed or impossible date, a
   version already there, a malformed fragment, a repeated entry title and a
   release with nothing in it. Read the section it wrote.

Version and joined changelog go in the same commit, so the changelog can never
describe a version that was never written.

## Tagging

Where there is a `heavy`, every test run here goes through it (`heavy npm test`).

```bash
git switch main && git pull --ff-only
npm test && npm run test:go && npm run smoke
git tag -a v1.0.0 -m "Pibbi v1.0.0"
git push origin v1.0.0
```

Tag the release commit — the one whose `package.json` carries that version. A
user can then pin it: `pi install git:github.com/daveHylde/Pibbi@v1.0.0`.

## Publishing

Pushing the tag is the release: the `publish` workflow publishes to npm from
the tag via trusted publishing — the job exchanges a short-lived OIDC token
minted from the workflow's identity for a registry session, so nothing is
stored (no `NPM_TOKEN` secret, no OTP) and each publish gets automatic
provenance. It runs `npm ci`, `npm test`, `npm run test:go`, refuses a version the registry
already has, then `npm publish`. The workflow must match the trusted publisher
configured in the package's settings on npmjs.com (user `daveHylde`, repo
`daveHylde/Pibbi`, file `publish.yml`); a configuration that never publishes
expires after 2 days. `workflow_dispatch` exists for publishing an already
tagged version by hand while the package is new.

## Gallery listing

The pi.dev package gallery discovers packages through the `pi-package` keyword
in `package.json`; `pi.image` adds the preview card. Pibbi keeps its preview at
`assets/preview.png`, referenced by a raw GitHub URL on `main`, so the asset has
to be on the default branch for the card to render. An entry appears once the
package is on npm; until then `pi install git:github.com/daveHylde/Pibbi` is the
install path, and the manifest is already gallery-shaped (`pi-package` keyword,
preview image, `repository`, one-sentence description).

Pibbi is on npm: `pi install npm:pibbi` is the primary install path. Keep the
two paths compatible: no version pinning in the manifest, and the same resource
lists, so `git:` and `npm:` users load the same package.

## Verify the update path

Every release repeats the check the smoke covers:

1. Install the previous version in a scratch agent directory
   (`PI_CODING_AGENT_DIR=/tmp/pibbi-check pi install git:github.com/daveHylde/Pibbi@<previous>`).
2. Edit a Pibbi setting there (`pibbi.role`, a disabled rule) — the kind of edit
   a user makes.
3. Update (`pi update --extensions`, not `pibbi-update`: the previous version may
   have none, and nothing links it for a scratch directory) and start a fresh session.
4. Expect the "Extension Updates" block with the new entry, and a settings file
   unchanged apart from Pi's own bookkeeping (`extensionChangelogVersions`).
5. Expect every piece still load: `/pibbi role`, `/pibbi profile`,
   `/pibbi doctor`, and the bundled LSP/DAP tools.

`npm run smoke` automates steps 3–4 against a temporary agent directory: it
declares the package, rewinds the recorded changelog version to the previous
release, launches Pi in a pty and asserts both the rendered "Extension Updates"
block and the intact settings.
