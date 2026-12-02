# 5-bundle-pi-lsp-pi-dap

- Issue: https://github.com/daveHylde/Pibbi/issues/5 (ticket of spec #1) — source of truth for scope.
- Spec: https://github.com/daveHylde/Pibbi/issues/1 (design decisions).
- Worktree: /home/david/repos/Pibbi.5-bundle-pi-lsp-pi-dap; work only there. Base branch: origin/spec/1-pibbi.
- State: implemented and landed as one commit on `spec/1-pibbi` (subject `feat: bundle pi-lsp and pi-dap`, `Ticket: #5` trailer). `pi-lsp` and `pi-dap` copied verbatim into `vendor/`, loaded through a new root `pi` manifest, `vendor` in `files`, host packages declared in `peerDependencies`, version 0.4.0 + CHANGELOG entry, README section. Smoke green.
- Deviation from the spec's wording: the bundles are referenced from the root manifest (`./vendor/pi-lsp/index.ts`) rather than literal `node_modules/` paths, because a git/npm install runs a package-manager install that prunes unmanaged `node_modules` entries; `vendor/` is published in the tarball either way and both packages share Pi's module root (no duplicate Pi classes).
- Verified: `npm run typecheck`; `npm run smoke` (45 checks, ALL PASS) — including the new bundled checks (`/lsp` + `/dbg` register from `vendor/`, all 16 tools reach the model in a real stub-provider turn, plus `npm pack --dry-run` proving every packaged file publishes) and the missing-dep probe (gopls and lldb-dap absent → `spawn gopls ENOENT` / `spawn lldb-dap ENOENT`, Pi survives); published tarball (`npm pack`) extracted and `pi install <dir>` into an isolated `PI_CODING_AGENT_DIR` → both bundles and 40 skills load with no `-e`.
- Next step: none for this ticket; the spec PR to `main` carries it.
