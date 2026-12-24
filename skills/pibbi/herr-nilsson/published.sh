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
# runs the process that started at `started`. A file holds one line; a line that is not a JSON object is passed over.
# Ended sessions leave hundreds of files behind, so one jq reads them all, and only a live pid costs a subprocess.
live_states() { # live_states ROOT
  local state_json pid started
  while read -r pid started state_json; do
    [ -e "/proc/$pid" ] && [ "$(started_at "$pid")" = "$started" ] || continue
    echo "$state_json"
    # grep ends an unterminated last line, so a broken file takes no other with it, and skips one removed meanwhile.
  done < <(grep -hsa '' "$1"/sessions/*.json |
    jq -Rr 'fromjson? | objects | "\(.pid) \(.started)" as $key | select($key | test("^[0-9]+ [0-9]+$")) | "\($key) \(tojson)"')
}
