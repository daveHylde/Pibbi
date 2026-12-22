# shellcheck shell=bash
# Sourced by start.sh and restart.sh: how they read the agent in $pane, and when it is ready and has its name.
# rollout.sh takes the clock from here.
agent() { herdr agent get "$pane" 2>/dev/null | jq -c '.result.agent // empty'; }
field() { jq -r "$1 // empty" <<<"$2"; }
# wait_for <seconds> <command…>: until the command succeeds.
wait_for() {
  local end=$((SECONDS + $1))
  shift
  until "$@"; do
    [ "$SECONDS" -ge "$end" ] && return 1
    sleep 0.2
  done
}
# agent_ready <agent json> <statuses>: a pi agent in one of them that herdr does not call unready for input.
agent_ready() {
  jq -e --arg statuses "$2" '.agent == "pi" and .interactive_ready != false and (.agent_status | IN($statuses | split(" ")[]))' <<<"${1:-null}" >/dev/null
}
has_name() { [ "$(field .name "${1:-null}")" = "$2" ]; } # <agent json> <name, empty for none>

# Epoch ms. Not `date +%s%3N`: the Rust coreutils of Ubuntu 26.04 print 7 ms as 700, up to 0.9 s in the future.
now_ms() {
  local t=${EPOCHREALTIME/[.,]/}
  echo "${t%???}"
}
