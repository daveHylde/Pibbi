### Added

- **The footer names the active profile, and `/pibbi profile` completes profile names.** The list shows each profile's model and marks the active one. The name is the status `pibbi-profile`; with your own `pi-starship.toml`, give it an icon under `[extension_status.icons]` and raise `max_statuses` or place `${extension_status.pibbi-profile}` in `format`. Verified by `test/profile.test.ts` and `test/doctor.test.ts`.
