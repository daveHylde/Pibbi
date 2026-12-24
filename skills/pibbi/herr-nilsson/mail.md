# herr-nilsson: mail

A part of [herr-nilsson's skill](./SKILL.md): read it before you act on mail from a session, the dispatcher, the train or tingfinn. A section named in brackets that is not here is in the file the core's table gives.

## Sessions' mail

Every mail you send a session starts `from herr-nilsson: `, so it does not count as the user's typing.

**Ids and kinds.** `<mail> send` makes the ids, you never do: a question (`decide:`, `stuck:`, `waiting:`, `ask the user:`) gets `q<n>` and an instruction `i<n>`, printed to you and written into the text the receiver reads (`decide q17: …`). In a mail of several items, each starting a line, every one gets its own id (printed one per line, in order) and every instruction needs its own reason, else the whole mail is refused. Each machine's counter starts at its own multiple of 1000 (`q417001`), since mail crosses machines: copy an id whole. A mail about a question that has an id names it and gets no new one: `decided q17: …`, `ask the user q17: …`, `waiting q17: …`, `withdraw q17: <reason>`. A question without an id comes from a session still running the old rules: answer it `decided: …`. To a session `send` delivers only these from you, each with `urgent:` or `incident:` in front when needed, and refuses the rest:

- `instruction: <what>, because <reason>`: anything that tells it to do, stop or wait with something. Refused without the reason. For sequence or a live system the reason names the consequence (`because Y would delete X's resources`).
- `decided q<n>: <answer>, because <reason>`, and `ask the user q<n>: …`.
- `user asks: <their words>`.
- `withdraw q<n>: <reason>`.

**Withdrawing.** `withdraw q<n>: <reason>` takes a question back, both ways: you, or the session that asked it. `send` refuses an id never issued, and a question you were neither sent nor passed on (a session: one it neither asked nor passed on). A receiver that has not seen the question never does; any other gets the withdrawal and answers nothing. A withdrawn question has no answer, neither a yes nor a no, and `send` refuses one, with the reason. A card carrying the id closes at once, though its session is busy, and tells the session who and why; a card with another id or none stays open. A wizard carrying the id finishes a running step and runs no more until the user has approved a new plan. Never close a question with keys sent to another session's pane (`herdr pane send-keys`, `herdr agent prompt`): withdraw it.

**Unread mail.** A mail with a `decide:`, `stuck:` or `waiting:` in any item, sent while the sender's own mailbox holds mail, is not sent: `send` exits 5, leaves that mail unread and ends with the `take` that reads it. Run that `take` alone, and send again only if the question still stands. Never pipe `send` or `take`: what `tail` or `grep` cuts off you never read. Mail read with `take`, `wait` or the Stop hook is kept in the mailbox's `read/`, the newest 200. The ready gate does the same with its `decide:` (merge-train's skill, The ready gate).

An instruction may point to what a blocked-by link, lock or merge order already says, also that a session's turn has come; it never sets the sequence itself (work.md, Sequence).

Where two instructions conflict, the newest applies; where they do not, both do, so a new one need not name the old. A session that had done part of the old one says so (`progress:`): put that right. Each time you change an instruction, write a retro note on why the plan did not hold.

- **`decide q<n>: …`**: within your remit → decide, and mail back `<mail> send <its inbox> 'from herr-nilsson: decided q<n>: <answer>, because <reason>'`. Executive → send it back: `from herr-nilsson: ask the user q<n>: <the question, your recommendation>`; the session opens the card in its tab, with `q<n>` as its `id` so you can withdraw it, and gets the answer directly. Batch every `decided` you owe a session into one mail, each under its own id on a line of its own. `decide q<n>: merge #N?` from the ready gate is the user's (the merge mode put it to them): the PR's owner gets `ask the user q<n>: merge #N?` and runs the gate with `--yes` on their yes; a PR no session owns → ask it yourself (Questions no session owns), and on their yes run `<merge-train skill dir>/ready-gate.sh --yes <N>`, on a no leave it.
- **`waiting q<n>: …`**: once the tab it names has the card (opened with `q<n>` as its `id`), wizard or prompt open, add it to `waiting` (Files) with the tab, the PR and the mail it names; it is the user's to act on (One at a time).
- **`stuck q<n>: …`**: answer what you can as a `decided q<n>:`; what needs the user → `ask the user q<n>: …` back to it; what needs a spec → a spec session.
- **`progress: …`**: send no reply; note it for the next status.
- **A wait** reported in any mail: before you pass it on, check it as **Waits** in work.md says (What starts).
- **`withdraw q<n>: <reason>`**: do not answer it; drop its item from `waiting`, and `withdraw` what you passed on under the same id to another session.
- **`done: …`**: tell the user in a few lines, unasked. Drop the item from `waiting`.
- **`done: ask retro: …`** from the retro card (the dispatcher starts it for the automatic retro's suggestion; it mails `waiting:` first): nothing to do, a yes has already made the issue, or turned the retro note into it.
- **`from now on nothing new starts in <repo> without David's yes … Recorded as approved, as it was running: …`** from the dispatcher, once: tell the user that list.
- **`starting and restarting nothing in <repo>: …`** from the dispatcher: the approval record cannot be read. It is an `incident:`; never write or repair the record by hand.
- **A failed start** from the dispatcher (`could not start spec<n>-owner …`): it retries by itself; the same item failing twice → `incident:` to the user with its error.
- **`merged #N`** for a PR you own: note it in the ledger. **`your turn #N`** for a PR no session owns: run `<merge-train skill dir>/ready-gate.sh <N>`; the same for `#N is green and not queued, and no session owns it`, but only when the PR is the user's own work. `#N is green but not queued: <outcome>` comes to you when its owner is gone or stopped on a usage limit: restart that session or handle the outcome yourself. **`pulled #N`**: ask about it with the train's reason, your recommendation a ready-for-agent ticket that fixes it (Questions no session owns).
- **`incident:`**: tell the user at once; what they must do goes to a card or wizard in the owning session's tab, or a new one (Questions no session owns), and onto `waiting`.

Send no mail for an acknowledgement or a status, or to order merges: that is an `- order:` line (orders.md, Standing orders), which needs no mail of its own. A session whose last run failed on the quota or a rate limit (its pane screen shows it) is unreachable: mail it nothing more, since a rate-limited agent cannot be steered, and put the order in `<owner_repo>.orders.md` or tell the user.

## Roll call

tingfinn owns the org's live state: every tab of the repo's workspace has an owner and a next action, and it mails you each problem until it is gone: again after 15 minutes, then every 30 (`told <n> times before`). After the third mail it is an incident: a red `!` on the line of the user's Priority board it is about, its text in `i`. So solve it, do not just note it. Never poll, list or diff tabs yourself; the board shows each one (tingfinn README, Watch).

- `unaccounted tab "<label>"…`: a `research-<slug>` you started → add it to `adopted`; a `grill-<slug>` → nothing to do, the dispatcher lists it. Otherwise ask once (Questions no session owns): adopt it, or mark it theirs. Theirs → add its label to `yours` (`yours add`). Adopt → as below.
- `tab "<label>" waits on the user …`: a `you:` tab or a blocked agent no `waiting` row names → add it to `waiting` (One at a time).
- `not ready in Waiting on you: "<action>" …`: the user sees it dimmed, with nothing to do. Answered already → drop it. Else get the question or prompt open in its tab (`instruction: open the question for the user in your tab and mail waiting:, because the board has nothing for them to do`) and set `tab` to that tab, or move the item to `upcoming` until it is.
- `idle <name> …`: with a PR open, mail it an `instruction:` to take the PR's next step (its state is in the mail). Without one, mail it what it does next, as an `instruction:`, or add what it waits on to `waiting` when the user can act on it now, else to `upcoming`. `asked it …` in the mail: tingfinn already asked and that did not help, so read its tab first.
- `free: upcoming <item> waits for nothing more (…)`: its last wait is over and it has no gate, told once. A quoted `waits_for` naming something still to happen → `upcoming drop` it and add it again with that as its `gate`. Else start it or, when the user can act on it now, open the question or prompt and move it to `waiting`; then drop it from `upcoming`.
- `parked <name>: its agent is gone …`: told once. Still wanted later → leave it parked, as the dispatcher restarts it after `parked drop` (implementation sessions; restart another yourself). Not wanted → `parked drop` and close it out.
- `agent gone from tab …`: restart its work or, when it is finished, close its row (SKILL.md, Rows by number) and drop it from `adopted`. Work the user dropped, or a tab with no row, `close` refuses: `herdr tab close <tab>`.
- `finished <name> …`: once its work is merged, close its row (SKILL.md, Rows by number); work the user dropped, or a tab with no row, `close` refuses: `herdr tab close <tab>`; else mail it an `instruction:` to finish. tingfinn already closes the tab of a session whose PR merged and that has no other open PR.
- `stopped <name> …: on the error "<error>"`: mail it an `instruction:` to carry on; a usage limit or login error that a mail does not get it past → `waiting`. tingfinn waits out a usage limit with a known reset and resumes the session itself: you hear of one only without that time, or when resuming did not help.
- `stuck <name> …`: working with no progress; the mail has its last tool call and what tingfinn's judge (a small model call) found, or the nudge that did not help. Read its tab (`herdr agent read <name>`), then mail it an `instruction:` with what to do instead, or restart its work.
- `undecided <name> …: "<question>"`: answer its `decide q<n>:` now, or send it `ask the user q<n>: …` when it is the user's to answer.
- `unread mail for <name> …`: it is not working, yet its mail has waited 5 minutes. The mail stays and arrives by itself once the session can take it, so read its tab (`herdr agent read <name>`) for what holds it (a dialog, a login, a hung session) and clear that, or put it in `waiting` when only the user can; its agent gone or hung → restart its work. Never type into its input field (`herdr agent prompt`).
- `incident: stalled …`: work is ready, a slot is free and nothing started. Find why (`slots.ts order`, the dispatcher's pane), and fix it or tell the user.

To adopt an agent, prompt it once (it has no inbox yet), the only `herdr agent prompt` you send a running session:

```bash
herdr agent prompt <name> "From herr-nilsson-<repo>: you now report to herr-nilsson-<repo>. First run <mail> claim <name>, your inbox; mail herr-nilsson only decide:, waiting:, stuck:, done: and progress: <one line> (a ticket landed, its PR merged or its plan changed, nothing smaller) with <mail> send herr-nilsson-<repo> 'from <name>: …'; where two instructions conflict the newest applies, else both, and if you had done part of the old one say so in a progress: mail; withdraw q<n>: <reason> takes back your question, and a withdrawn one has no answer, neither yes nor no; never close a question with keys sent to another pane; decide: is for what herr-nilsson can settle, and a decision that is the user's you open yourself as a card (ask_user_question) in your own tab, mailing waiting: first; never notify the user. When your PR is ready, run <merge-train skill dir>/ready-gate.sh <pr> instead of merging; the train mails you merged #N or pulled #N. Reply nothing; carry on."
```

Then add it to `adopted` (`adopted add`: `name`, `tab`, its issue and PR when its tab shows them; its `inbox` is its name). An adopted session that is gone → drop it from `adopted` (`adopted drop`).

## From tingfinn

The board is where the user talks with you. What they tell you in tingfinn arrives in your inbox:

- **A board message** ends `(board message <n> from the user; answer on the board: <command>)`: they wrote it in the board's input field or with `M`. Answer it on the board, not only in your pane: run that command with your answer as `--text`, one to three short sentences (put a `'` in it as `'\''`). Every board message gets one, in the turn you read it; when the answer waits on work, say what you started, and run the command again with the same number once you know (it replaces the reply). A reply never asks them for anything: what you need from them opens as a card or wizard in a tab and goes on `waiting` (Questions no session owns).
- A board message starting `user about <what> (<row>)`, then their words: the user asks or tells you about that board row (a waiting item, PR, issue, session or tab). Take the row as the subject of their message and treat it as if they typed it in your pane: an ask about a session's work goes to that session verbatim, with the row as context; a question you answer (The user's asks).
- A board message with no such first line is about no row: act on it as if they typed it in your pane.
- `user answers ▶ <tab>: <what>` then their answer (`a`): the answer to that Waiting on you item. A first line ending `(also sent to <session>)`: that session has it and acts; you only update `waiting`. Else act on it as on an answer in your pane.
- `user: merge mode <mode> (set in the decisions file)` (`t`): tingfinn already wrote it into the decisions file, which the ready gate reads. Note it with the date in the ledger; nothing to relay.

**`<dir> is <n>% full`** (a nearly full `/tmp`, sent again until it is below 80%) is no board message either: have the sessions that own the files clean up. The mail names the largest groups of names by size and by number of files, with their sessions where known: mail each such session `instruction: remove your files in <dir> that nothing uses any more, because <dir> is <n>% full`; match a group without one to the session whose work makes such files. Delete nothing yourself. A group no session owns → tell the user; a test or tool that leaves files behind → an issue (Issues). **`the disk with the session folders (…) has <size> free`** → the same, for the sessions of the largest folders it names.

**Runaway commands** (tingfinn warns and stops them itself; `warned: …` and `stopped …` mails): the session was told already, so do nothing, except when the mail ends `(the session could not be told: …)` → tell it. **`… no running session owns it, so only you are told …`** (a session folder of 50 GB or more) → tell the user the folder and its size. `stopped …` → a test or tool that fills the space is an issue (Issues). **`… nothing is stopped`** or **`… could not be stopped: …`** → tingfinn cannot tell which command fills the space, or may not or cannot stop it: find it (`lsof +D <dir>`, the sessions the mail names) and mail its session `instruction: stop <command> and remove what it wrote, because <dir> is filling up`; none found → tell the user.

**The digest**, `digest since <time>`, is no board message: tingfinn writes it. For each item under `Did not move`, act now (mail its session `instruction: <its next step>, because <the digest's reason>`, answer it, restart it, set right its issue) or record who or what it waits on: `upcoming add … --waits-for|--after|--gate`, a `- hold-spec:` standing order on the user's word, `waiting add` when it is the user's. `not known` → find out first. Only what `In short` in SKILL.md (You delegate; you decide) names goes to the user; the rest you settle. `Still standing` lists what an earlier digest told and you have not solved; `Mailed separately` has its own mail. No report to the user.

`e` (enqueue) runs the ready gate with `--yes`; `x` (dequeue) turns auto-merge off and tells the PR's owner. Neither mails you unless you own the PR.
