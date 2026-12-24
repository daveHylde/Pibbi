# published.sh: the state files pi sessions publish (extensions/session-state.ts). Sourced by rollout.sh and dispatch.sh.

# When the process PID started, as the state files have it.
started_at() {
  local stat
  stat=$(cat "/proc/$1/stat" 2>/dev/null) || return 1
  stat=${stat##*) }
  # shellcheck disable=SC2086
  set -- $stat
  echo "${20}"
}

# The state files in ROOT/sessions of processes that still run, one to a line: a file counts only when its pid still
# runs the process that started at `started`. One that is not a JSON object is passed over.
live_states() { # live_states ROOT
  local file state_json pid started
  for file in "$1"/sessions/*.json; do
    state_json=$(jq -c objects "$file" 2>/dev/null) || continue
    pid=$(jq -r .pid <<<"$state_json")
    started=$(started_at "$pid") && [ "$started" = "$(jq -r .started <<<"$state_json")" ] || continue
    echo "$state_json"
  done
}
