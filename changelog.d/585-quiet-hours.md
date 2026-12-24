### Added
- **Quiet hours hold the board's pings (#586).** With `"pibbi": { "quietHours": "23:00-08:00" }` in `settings.json`, tingfinn sends no popup or sound between those local times, and one ping for all that still waits when they end. A change applies without a restart; without the setting nothing changes. Verified by `tingfinn/internal/dash/pings_test.go`.

### Changed
- **A shared ping names three items (#586).** A notification about several waiting items names the first three and ends with `and <n> more`, also in the daytime. Verified by `tingfinn/internal/dash/pings_test.go`.
