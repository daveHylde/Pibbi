### Removed

- **Breaking: OpenCode support is gone.** The vendored key rotation, its `/opencode` command, the shipped `opencode-go` profile and the footer glyphs for `opencode` and `opencode-go` no longer ship. Pi's own `opencode-go` provider still works with one key: define a profile under `pibbi.profiles` if you want one, or install `npm:@lnilluv/pi-opencode-go-rotation` for the rotation.
- **Breaking: the `jev` classifier tool is gone.** Pibbi no longer ships the tool, its lazy group, its role id or its setup step, nor the vendored pi-typesafe client. A `jev` entry left in `pibbi-host.json` or in a role's `extensions` does nothing and can be deleted.
