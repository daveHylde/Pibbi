---
name: spin-up-local
description: "Run the current branch locally for the user to test (deps, backends, frontend). Use on spin up, start or run locally."
---

The **deliverable** is a running stack built from the current branch's worktree, left running for the user, plus a report of URLs and logs. The `stop-local` skill tears it down. You start it; the user tests it.

**Local wins:** if the repo has its own `spin-up-local` skill (`.agents/skills/` or a harness's own `.<harness>/skills/`), follow that instead.

## 1. Find the recipe

The **checkout** is `git rev-parse --show-toplevel` from the current directory: the worktree of the branch to test. Every command runs from it, never from the main checkout or another worktree.

The **recipe** is the repo's documented way to run locally. Read, in order, until you have the containers, the services, their start commands and their URLs: `AGENTS.md` pointers (or a harness's own twin of it), a local-dev doc (`docs/dev/local-dev.md`, `CONTRIBUTING.md`, `README.md`), then the environment itself (compose files, `Makefile`/`justfile`/`Taskfile`, `package.json` scripts, `Properties/launchSettings.json`, an Aspire AppHost, `Procfile`). The docs beat your guesses on ports, profiles, env vars and project names.

Pick the **set** to start: the dependencies plus the services a user needs to exercise the branch's change. Default to the docs' core set (API, frontend, background worker); add an optional service only when `git diff --stat origin/<default>...HEAD` touches it.

## 2. Dependencies (Docker)

1. `docker info` fails → `systemctl start docker`; when that needs a password, have the user run `! sudo systemctl start docker`, then continue.
2. `docker compose up -d` the documented files, from the documented directory, with the documented project name (its `.env` often sets it). Containers already up are shared with other worktrees: reuse them as they are.
3. Wait until every container is `healthy` or, without a healthcheck, its port accepts connections (`docker compose ps`), with a timeout of a few minutes.
4. Run the setup the recipe lists for a fresh or changed branch: dependency install (`bun install`, `npm ci`, …), migrations, seed data, codegen. Skip what the app does itself on startup.

Containers stay up afterwards; `down` is the user's call.

## 3. Ports

Before starting each service, check its port: `ss -ltnp "sport = :<port>"`.

- Free → start it.
- Held by this branch's earlier run (its PID in the state dir) → stop that service as the `stop-local` skill does, then start fresh so the latest code runs.
- Held by anything else (another worktree, another session, the user's IDE) → ask the user: stop it, or skip this service. Its process is not yours to kill unasked.

## 4. Start the services

The **state dir** is `${XDG_STATE_HOME:-$HOME/.local/state}/spin-up-local/<repo>/<branch>` (`/` in the branch → `-`). Start each service detached in its own process group, so it outlives the tool call and stops as a unit:

```bash
cd "$checkout/<dir>" && setsid nohup <cmd> > "$state/<svc>.log" 2>&1 < /dev/null &
echo $! > "$state/<svc>.pid"
```

Start backends before the frontend. Then wait for each to be **ready**, with a timeout near its expected startup (a cold .NET or JVM build: a few minutes):

- HTTP service → `curl` its URL or health/version endpoint until it answers.
- Worker without a port → its log shows the startup line and the process is alive (`kill -0`).

Not ready by the timeout, or the process died → read the tail of its log, fix what is local and obvious (missing install, unapplied migration, stale port), and retry. After three failed tries, stop and report the error with the log excerpt.

## 5. Check and report

Each service runs this branch's code: `readlink /proc/<pid>/cwd` sits inside the checkout (follow child processes: `pgrep -g <pgid>`). Open nothing in the browser yourself unless asked.

Report:

- URLs per service, and any login or auth-bypass note from the docs.
- Log paths: `$state/*.log`.
- Tear down with `/stop-local`.
- What you skipped or could not start, and why.
