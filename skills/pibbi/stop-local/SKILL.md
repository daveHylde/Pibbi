---
name: stop-local
description: "Tear down what spin-up-local started, keeping data. Use when asked to stop, tear down or shut down the local run."
---

**Local wins:** if the repo has its own `stop-local` skill (`.agents/skills/` or a harness's own `.<harness>/skills/`), follow that instead.

The counterpart of the `spin-up-local` skill. **Data is kept**: volumes, databases, logs and files survive every step here. Teardown stops processes and containers; it never deletes what they hold.

## 1. Stop the services

The **state dir** is the one `spin-up-local` uses: `${XDG_STATE_HOME:-$HOME/.local/state}/spin-up-local/<repo>/<branch>` for the current checkout's branch. The user may name another branch, or "all" (every branch dir under the repo).

For each `<svc>.pid` there, stop its process group and wait for it to exit:

```bash
pgid=$(cat "$f"); kill -- -"$pgid" 2>/dev/null
timeout 30 bash -c "while kill -0 -- -$pgid 2>/dev/null; do sleep 1; done" || kill -9 -- -"$pgid"
rm -f "$f"
```

Only processes recorded in the state dir are yours. A port still held afterwards belongs to someone else: report it, leave it running.

## 2. Stop the containers

Find the compose project the recipe uses (the same files, directory and project name `spin-up-local` started). Containers are shared across worktrees, so first check for live runs: any other state dir under the repo with a pid that answers `kill -0`.

- No other live run → `docker compose stop` from the documented directory. Stopped containers keep their data and restart fast.
- Another branch still runs → leave the containers up and say which run holds them.

Leave the Docker daemon running.

## 3. Report

What stopped, what was left running and why, and the log paths (`$state/*.log`, kept).

**Removing data is the user's call.** When removing something looks worthwhile (a database left on this branch's migrations that `main` cannot run, a broken or half-initialised volume, `docker compose down` to drop stale containers, a disk nearly full of old logs), ask through the ask-user tool, naming exactly what would be deleted and what it costs to recreate. Without a yes, it stays.
