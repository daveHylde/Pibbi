# #583 Triage, parked sessions and messages show on the Priority board, and no other section is left

The last sections leave the screen: Needs triage, Parked and Messages. After this the screen has the three cards, the Priority board, the input field and the status line.

- [ ] Every open issue labelled `needs-triage` has a line with `◇` where its place would stand: under its Priority when on the project, only in the `i` of its parent's line when it is a sub-issue whose parent has a line, else under No priority after the others
- [ ] One that has a place in the order shows its number
- [ ] An issue is listed once, also when it is on the project and in the triage list
- [ ] When there may be more than GitHub returned, a dimmed last line says so
- [ ] In the designer role only those labelled `design` show
- [ ] A parked session has `⏸` instead of its status mark, and its reason in `i`; one without an issue or a tab is a No issue line
- [ ] Messages stand under their line and beside the field as before; those that do not fit there are lines under No issue
- [ ] Red error lines (board files, project board, PRs, messages) stand directly under the board's heading
- [ ] A test draws a board with everything on it at once and finds no heading but the cards, Priority board, No issue, Next and the Priority levels
- [ ] herr-nilsson's instructions name the snapshot, not the screen, for the Needs triage list and the parked sessions
- [ ] tingfinn's README describes the screen as the cards and the Priority board, read top to bottom, with nothing left about the removed sections except for `snapshot`
- [ ] `snapshot` is unchanged
- [ ] tingfinn's README, the `?` help (what each new icon means), code comments and a CHANGELOG entry match; tests of what is removed are moved to what replaces it
