# Releasing Pibbi

Pibbi releases are one commit on `main` plus one tag. Nothing publishes on its
own; the package is installed from git, so a release is the tag and the version
Pi reads out of `package.json` on a user's checkout.

## Every change

1. Land the change on a ticket branch with its tests. The package-load smoke
   (`npm run smoke`) and the unit suite (`npm test`) must pass against the
   pinned Pi release and `latest` — CI runs both on every push.
2. Bump `version` in `package.json`. Pibbi ships `1.0.0`-style versions; the
   minor number is the feature line, the patch number is the fix.
3. Add a `## [<version>] - <YYYY-MM-DD>` section at the top of `CHANGELOG.md`,
   with `### New Features` and/or `### Improvements` as Pi's own changelog does.
   Write it for a user reading "Extension Updates", not out of commits: what
   changed in behaviour, what they now have to do (usually nothing), and how it
   was verified.

Version and changelog go in the same commit as the change, so the changelog can
never describe a version that was never written.

## Tagging

```bash
git switch main && git pull --ff-only
npm test && npm run smoke
git tag -a v1.0.0 -m "Pibbi v1.0.0"
git push origin v1.0.0
```

Tag the release commit — the one whose `package.json` carries that version. A
user can then pin it: `pi install git:github.com/daveHylde/Pibbi@v1.0.0`.

## Gallery listing

The pi.dev package gallery discovers packages through the `pi-package` keyword
in `package.json`; `pi.image` adds the preview card. Pibbi keeps its preview at
`assets/preview.png`, referenced by a raw GitHub URL on `main`, so the asset has
to be on the default branch for the card to render. An entry appears once the
package is on npm; until then `pi install git:github.com/daveHylde/Pibbi` is the
install path, and the manifest is already gallery-shaped (`pi-package` keyword,
preview image, `repository`, one-sentence description).

If Pibbi is ever published to npm, keep the two install paths compatible: no
version pinning in the manifest, and the same resource lists, so `git:` and
`npm:` users load the same package.

## Verify the update path

Every release repeats the check the smoke covers:

1. Install the previous version in a scratch agent directory
   (`PI_CODING_AGENT_DIR=/tmp/pibbi-check pi install git:github.com/daveHylde/Pibbi@<previous>`).
2. Edit a Pibbi setting there (`pibbi.role`, a disabled rule) — the kind of edit
   a user makes.
3. Update (`pi update --extensions`) and start a fresh session.
4. Expect the "Extension Updates" block with the new entry, and a settings file
   unchanged apart from Pi's own bookkeeping (`extensionChangelogVersions`).
5. Expect every piece still load: `/pibbi role`, `/pibbi profile`,
   `/pibbi doctor`, and the bundled LSP/DAP tools.

`npm run smoke` automates steps 3–4 against a temporary agent directory: it
declares the package, rewinds the recorded changelog version to the previous
release, launches Pi in a pty and asserts both the rendered "Extension Updates"
block and the intact settings.
