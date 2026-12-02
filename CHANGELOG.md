# Changelog

## [0.1.0] - 2026-12-02

### New Features

- **Package skeleton:** Pibbi installs as a native Pi package (`pi install git:github.com/daveHylde/Pibbi`) with conventional resource directories (`extensions/`, `skills/`, `prompts/`, `themes/`) and no resources yet.
- **Load smoke CI:** CI runs a package-load smoke on every push — once against the pinned upstream pi release and once against the latest — so an upstream release that breaks the manifest is caught immediately.
