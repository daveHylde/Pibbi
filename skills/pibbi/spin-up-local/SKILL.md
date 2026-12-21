---
name: spin-up-local
description: "Run the current branch locally for the user to test (deps, backends, frontend). Use on spin up, start or run locally."
---

If the repo has its own `spin-up-local` skill (`.agents/skills/` or `.<harness>/skills/`), follow that instead.

The deliverable is **a running stack built from this branch's worktree**, left up for the user, plus its URLs and logs. You start it; the user tests it; `stop-local` tears it down.

## 1. Find the recipe

The **checkout** is `git rev-parse --show-toplevel`. Every command runs from it, never from the main checkout.

The **recipe** is the repo's documented way to run locally. Read until you have containers, services, start commands and URLs: `AGENTS.md` pointers, a local-dev doc (`docs/dev/local-dev.md`, `CONTRIBUTING.md`, `README.md`), then the files themselves (compose, `Makefile`/`justfile`, `package.json` scripts, `launchSettings.json`, an Aspire AppHost, `Procfile`). Docs beat guesses on ports, profiles, env vars and project names.

Start the docs' core set (API, frontend, worker). Add an optional service only when `git diff --stat origin/<default>...HEAD` touches it.

## 2. Dependencies

1. `docker info` fails → `systemctl start docker`; needs a password → have the user run `! sudo systemctl start docker`.
2. `docker compose up -d` with the documented files, directory and project name. Containers already up are shared with other worktrees: reuse them.
3. Wait until each container is `healthy`, or its port answers, timing out after a few minutes.
4. Run the recipe's fresh-branch setup: install, migrations, seed, codegen. Skip what the app does on startup.

Containers stay up; `down` is the user's call.

## 3. Ports

Check each port first: `ss -ltnp "sport = :<port>"`.

- **Free** → start.
- **This branch's earlier run** (its pid in the state dir) → stop it as `stop-local` does, start fresh.
- **Anything else** → ask: stop it, or skip this service. It is not yours to kill.

## 4. Start the services

The **state dir** is `${XDG_STATE_HOME:-$HOME/.local/state}/spin-up-local/<repo>/<branch>` (`/` → `-`). Start each service detached, in its own process group:

```bash
checkout=$(git rev-parse --show-toplevel); state=${XDG_STATE_HOME:-$HOME/.local/state}/spin-up-local/<repo>/<branch>; mkdir -p "$state"
cd "$checkout/<dir>" && setsid nohup <cmd> > "$state/<svc>.log" 2>&1 < /dev/null &
echo $! > "$state/<svc>.pid"
```

Backends before frontend. Wait for each to be **ready**, with a timeout near its expected startup (a cold .NET or JVM build: minutes): an HTTP service answers `curl`; a worker logs its startup line and passes `kill -0`.

Not ready, or dead → read the log tail, fix what is local and obvious, retry. Three failed tries: stop and report with the log excerpt.

## 5. Check and report

Each service runs this branch's code: `readlink /proc/<pid>/cwd` is inside the checkout (children: `pgrep -g <pgid>`). Open no browser unless asked.

Report URLs (plus any login note from the docs), log paths, what you skipped and why, and `/stop-local` to tear down.
