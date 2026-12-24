### Changed

- **tingfinn's screen is the cards and the Priority board (#583, spec #579).** The Needs triage, Parked and Messages sections left the screen: every open `needs-triage` issue has a line with `◇`, a parked session has `⏸` with its reason in `i` (a No issue line only when its issue is unknown or has no line), messages that do not fit beside the field are No issue lines, and red error lines stand under the board's heading. herr-nilsson reads the triage list and parked sessions in `snapshot`, which is unchanged. Verified by `tingfinn/internal/dash/{screen,triage,parked}_test.go`.
