### Fixed

- **Updating Pibbi no longer prints an npm install-scripts warning.** npm 11 warned on every update that the install script of `better-sqlite3` was not reviewed. `package.json` now says not to run it: the package ships its binaries, so nothing needs building. You have nothing to do. Verified by hand: a clean install without the warning, and a database opened after it.
