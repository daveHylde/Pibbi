---
name: stop-local
description: "Tear down what spin-up-local started, keeping data. Use when asked to stop, tear down or shut down the local run."
---

If the repo has its own `stop-local` skill (`.agents/skills/` or `.<harness>/skills/`), follow that instead.

Teardown stops processes and containers. **It never deletes what they hold.**

## 1. Stop the services

The **state dir** is `spin-up-local`'s: `${XDG_STATE_HOME:-$HOME/.local/state}/spin-up-local/<repo>/<branch>`, for the current branch unless the user names another, or "all".

For each `<svc>.pid` there (`<repo>` and `<branch>` as `spin-up-local` names them):

```bash
for f in "${XDG_STATE_HOME:-$HOME/.local/state}"/spin-up-local/<repo>/<branch>/*.pid; do
  pgid=$(cat "$f"); kill -- -"$pgid" 2>/dev/null
  timeout 30 bash -c "while kill -0 -- -$pgid 2>/dev/null; do sleep 1; done" || kill -9 -- -"$pgid"
  rm -f "$f"
done
```

Then close the tunnel, if any: `$state/tunnel` holds `<label> <tab id>`; `herdr --machine <label> tab close <tab id>`, remove the file.

Only pids in the state dir are yours. A port still held afterwards is someone else's: report it, leave it.

## 2. Stop the containers

Containers are shared across worktrees. Another state dir under the repo with a live pid (`kill -0`) means another run holds them: leave them up and say which. Otherwise `docker compose stop` with the project `spin-up-local` started. Leave the Docker daemon running.

## 3. Report

What stopped, what stayed up and why, and the kept log paths (`$state/*.log`).

**Removing data is the user's call.** A stale database, broken volume, `docker compose down` or old logs: ask, naming exactly what goes and what it costs to recreate. No yes, it stays.
