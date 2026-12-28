### Changed

- **The board and the slot status show cores, memory and job sizes (#645, spec #640).** With a room in the machine file, `slots.ts status` gives the taken and total cores and memory and the part for S in place of the count of heavy slots. An older slot command, or a machine file without a room, shows the count as before. Verified by `test/slots.test.ts`.
