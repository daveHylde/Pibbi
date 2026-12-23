### Changed

- **The board and the slot status show cores, memory and job sizes (#645, spec #640).** With a room in the machine file, `slots.ts status`, tingfinn's Slots card and its `slots:` line give the taken and total cores and memory and the part for S in place of the count of heavy slots; the card lists each running and waiting job with its size (6, then `+n more` with their sizes), the line their sizes. An older slot command, or a machine file without a room, shows the count as before. Verified by `test/slots.test.ts` and `tingfinn/internal/dash/slots_test.go`.
