### Added
- **Quiet hours hold the board's pings (#586).** With `"pibbi": { "quietHours": "23:00-08:00" }` in `settings.json`, tingfinn sends no popup or sound between those local times, and one ping for all that still waits when they end; only a production incident pings meanwhile. A change applies without a restart; without the setting nothing changes. Verified by `tingfinn/internal/dash/pings_test.go`.
- **A production incident pings also during quiet hours (#587).** herr-nilsson marks a waiting item with `waiting add --production-incident` or `waiting move --production-incident` (`=false` takes it off). During quiet hours a marked, ready item is pinged within about 2 minutes and reminded about every 15 minutes (a shorter `--remind` applies, `0` turns reminders off), wherever it stands in the list; outside them the mark changes nothing. Verified by `tingfinn/internal/dash/pings_test.go` and `tingfinn/internal/dash/commands_test.go`.

### Changed
- **A shared ping names three items (#586).** A notification about several waiting items names the first three and ends with `and <n> more`, also in the daytime. Verified by `tingfinn/internal/dash/pings_test.go`.
