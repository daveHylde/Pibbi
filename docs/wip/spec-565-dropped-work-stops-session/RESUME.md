# RESUME: spec #565, dropped work stops its session

- Issue: https://github.com/daveHylde/Pibbi/issues/565 (a lone ticket, its own spec; no footprint, no PR yet)
- Worktree: /home/david/repos/Pibbi.spec-565-dropped-work-stops-session
- Session: spec565-owner, reports to herr-nilsson-pibbi

## State

- In progress: #565 (stopped before any code or test, on herr-nilsson's instruction i731250: David wants fewer sessions at once)

Only this file is on the branch. No subagent or job runs. Start nothing until herr-nilsson mails.

## Next

1. On herr-nilsson's mail: merge origin/main in, start one fresh `Implementer` on this worktree with this file as its brief.
2. Then the draft PR (closes #565), one verify_gate, CI, ready gate. Delete docs/wip/ in the finishing commit.

## Design (decided)

1. `mail.sh`: new mail `withdraw all: <reason>`, only from code (MAIL_FROM_CODE=1 or PIBBI_MAIL_FORWARDED), else exit 4; also
   refused without a reason.
   - Takes back every question open with the receiver: each `q` id in mail-ids/issued or passed that the receiver asked, or
     that was sent to it as `ask the user`, not yet in `withdrawn`. Each gets a `withdrawn` line and is cut from unread mail
     in the receiver's box and the other parties' boxes.
   - The mail itself is always delivered. A failed delivery undoes the records (`record`/`unrecord`).
   - `item`, `inline` and `check_withdrawn` must know it. `forward` needs no change: the far end accepts PIBBI_MAIL_FORWARDED.
2. `extensions/nilsson-inbox.ts`: it closes every open card, with any id or none, through the event path of `withdraw q<n>`
   (event id `all`, emitted until refused); the first closed card carries the whole mail. No card open: ordinary mail.
3. `vendor/rpiv-ask-user-question`: event id `all` matches any unsettled card; the result text reads right without an id;
   patch note P14 in THIRD-PARTY.md.
4. `extensions/wizard`: event id `all` holds the open wizard, with or without a question id, as a withdrawal of its own id
   does. Mind `plan.withdrawn.question` where there was no id (texts, and the card-id comparison near index.ts line 490).
   Remember the mail's `requestId`: the inbox announces an unread mail each second, and a repeat must not hold a newly
   approved plan again.
5. `tingfinn/internal/sessions/questions.go`: a received `withdraw all:` closes all of the session's open questions.
6. `dispatch.sh`: look for dropped work in each cycle and every 60 s between rounds (seam DISPATCH_DROPPED_S; SIGUSR1 still
   ends the wait at once), whether or not the round succeeded.
   - Sessions: `kids` with role implementation and an issue, and `adopted` with an issue; alive here, or with a `machine`.
   - One GraphQL query per repo, an alias per issue: state, stateReason, subIssues(first:100){number state stateReason
     closedAt}. An unreadable alias is skipped (idiom: merge-train/pr-lib.sh work_issues).
   - Dropped: the issue is closed NOT_PLANNED, or a sub-issue is, closed within the last hour.
   - Mail `inbox` (else `name`) with MAIL_FROM_CODE=1, once per session and issue, kept in `$state/$notify.dropped`. Failed
     send: logged, retried. Reopened: forgotten. Unreadable: nothing forgotten. Two lines:
     `from dispatcher: urgent: withdraw all: #565 was closed as not planned`
     `instruction: stop all work on #565, because it was closed as not planned: run no further step of it, stop its subagents and background jobs, leave its branch and PR as they are, and mail <notify> done: #565 dropped: <what had already run on a live system, else nothing>`
     For a sub-issue: names that ticket and adds to go on with the rest of the spec and ask again only what is about that.
     Another repo's issue is `owner/repo#n`.
   - In the round: a dead session whose issue is closed NOT_PLANNED is dropped, not restarted, even with an open spec PR.
7. Docs: mail.md (Withdrawing), work.md (To cancel work), SKILL.md of herr-nilsson (the `done:` forms), wizard SKILL.md,
   GLOSSARY.md, tingfinn/README.md, file headers, changelog with "Verified by". Search for every claim this makes wrong.

Accepted: a dropped sub-issue closes all of the session's cards, since code cannot tell which one is about it.

Tests (red commit first; existing files): mail-ids, withdraw-card, wizard-withdraw, dispatch, tingfinn/internal/sessions.
Cover: card with and without id, two cards, wizard with and without id between steps and mid-step, non-code sender refused,
answer to a swept question refused, told once, reopened then dropped again, sub-issue recent and old, completed close does
nothing, failed send retried, dead session with open PR not restarted, a check before the interval ends.
