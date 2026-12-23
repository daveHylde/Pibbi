# #582 Blocked and pending work has an icon on the Priority board

Work that cannot start says why with an icon where its place in the order would stand: `⊘` blocked by another issue, `◷` pending. Planned work without an issue gets a line under No issue.

- [ ] The order command's JSON says for each waiting item whether an issue blocks it; its other output is unchanged
- [ ] An issue the order says is blocked by an issue, also one in another repo, shows `⊘`; so does one whose upcoming item waits for a merge or an apply that is not over
- [ ] Every other wait shows `◷`: a gate, a date, a hold, a lock, a missing Priority, the limit on unfinished specs, no free slot
- [ ] An issue both blocked and pending shows `⊘`, and `i` gives both reasons
- [ ] A ticket's own wait is only in its spec's `i`: it changes neither the spec's place nor adds a line
- [ ] `–` is gone from the screen; numbers, the yellow place of an issue marked next and the Next group stay
- [ ] An upcoming item with no line for its issue, or no issue, is a `◷` line under No issue, with its short title, and its wait in `i`; it goes when the item is dropped or moved to `waiting`
- [ ] The numbers line up with the icons, with one- and two-digit places
- [ ] `snapshot` is unchanged
- [ ] tingfinn's README, the `?` help (what each new icon means), code comments and a CHANGELOG entry match; tests of what is removed are moved to what replaces it
