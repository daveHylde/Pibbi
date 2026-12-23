# herr-nilsson: standing orders and the ledger

A part of [herr-nilsson's skill](./SKILL.md): read it before you change the standing orders, and before you shorten the ledger. A section named in brackets that is not here is in the file the core's table gives.

## Standing orders

The user's rules and a pause go in `<agent dir>/herr-nilsson/<owner_repo>.orders.md`, one `- rule: …` or `- pause: …` line each, never relayed one by one in a mail. You are its only writer: the dispatcher starts no new work while a `- pause:` line stands; the dispatcher's kickoff tells each session it starts or restarts to read the file first. A pause also parks each session you pause with it (`parked add`, Board commands). Resume by deleting the pause line and running `parked drop` for each; a rule the user withdraws, delete too.

To hold one spec, add `- hold-spec: #<n> <why>`, on the user's word: the dispatcher skips it and starts the next in the order, and a session already running is not stopped, but one that dies is not restarted while the line is there. One line per spec; delete the line to let it start. Never write it as `- hold:`, which stops PRs.

To freeze paths, add `- hold: <path globs> <reason>`, e.g. `- hold: infra/** k8s/** no applies before the prod release`: the ready gate then refuses to queue a PR that touches them and prints the line. The globs come first, separated by spaces, each with a `/`, a `*` or a file extension (`infra/`, not `infra`; `**/.env`, not `.env`; no `{a,b}` or `[0-9]`; `package.json` is only the one at the root, `**/package.json` every one), and the reason's first word has none of these; a hold with no glob holds every PR. Only the user's word passes one: `e` on the board, or `ready-gate.sh --yes` on their yes to that PR. It does not stop a PR already queued: `x` takes that off the queue. When you lift a hold, delete its line and mail each session that reported a held PR `instruction: run the ready gate again, because the hold on <paths> is lifted`.

To land PRs in an order, add `- order: #A #B #C <reason>`, only when they touch the same files or the same live system; for a live system, `- order: #A #B live: <system> <reason>` (`<system>` one word). PR numbers lead the line. The ready gate reads it: a later PR waits only for an earlier one that can still land (a held one only once queued) and shares a file, or on a `live:` line, and the merge train tells its owner when its turn comes. The line is the whole order: every session runs the gate as soon as its PR is green, and code holds a later PR until its turn, so send no mail to set the order or to make a session wait. Delete the line once its PRs have merged.

Every merge order and hold (`- order:`, `- hold:`, `- hold-spec:`) says why: a merge order or hold without one is reported by `pages.sh check`, and code still follows it. Changing a merge order follows **Sequence** in work.md.

## Short pages

You reread the ledger and the standing orders after every compaction, so `<skill dir>/pages.sh` keeps both short. `<board base>` is `<agent dir>/herr-nilsson/<owner_repo>`.

- **Limits**: each file at most 8192 bytes; in the orders one line per rule, each at most 500 bytes, and nothing but `- rule:`, `- pause:`, `- hold:`, `- hold-spec:` and `- order:` lines. `<skill dir>/pages.sh check <board base>` prints what is wrong, a merge order or hold without a reason included. Pibbi's guard runs it after each `edit` or `write` of either file and the reminder after a compaction runs it too: put right what they print in the same turn.
- **A temporary rule has an end date**: it ends in `(until YYYY-MM-DD)` or `(until YYYY-MM-DD, or <event>)`. The check reports it from the day after; it binds until you drop it. Drop it, or ask the user for a new date when it is still needed.
- **To add a line**, `edit` the file. **To drop or reword lines**, write the whole new text to `<agent dir>/herr-nilsson/tmp/<name>.md` and run `<skill dir>/pages.sh put <board base> ledger <draft>`, or `orders` for the orders: it moves each dropped line to the archive first (`<owner_repo>.archive.md`, `<owner_repo>.orders.archive.md`), checks that nothing is lost, then replaces the file. A ledger from before the limit goes the same way: write the page of what still holds, and `put` moves the rest.
- **The archives** are only searched (`grep`), never read whole, and never edited.
- **The user approves a shortened orders list**: when you reword rules, or drop ones that code or this skill now enforces, show them the whole draft in a card (Questions no session owns) before you `put` it. An expired rule, one the user withdrew and a pause that is over need no card.
