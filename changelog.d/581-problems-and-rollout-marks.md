### Changed

- **Problems and the rollout are on the Priority board (#581, spec #579).** The **Incidents** and **Rollout** sections are gone from tingfinn's screen. A red `!` marks the line an incident, a tab without an owner or a stopped rollout is about, a `↻` a session on old code (yellow while it waits or restarts, red where the rollout stopped), and `i` says what each is; what is about no line is a line under **No issue**. The watch file keeps what each problem is about. `snapshot` is unchanged. Verified by `tingfinn/internal/dash/marks_test.go` and `snapshotpin_test.go`.
