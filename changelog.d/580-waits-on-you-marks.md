### Changed

- **What waits on you is on the Priority board (#580, spec #579).** The **Waiting on you** and **Off board** sections are gone from tingfinn's screen. A ready item is `▶<n>` in its urgency's colour on its issue's line, `tab` walks the numbers, and what has no issue is under **No issue**, above the levels. The screen lists specs, not their tickets: what is about a ticket is on its spec's line. `snapshot` is unchanged. Verified by `tingfinn/internal/dash/waitboard_test.go`.
