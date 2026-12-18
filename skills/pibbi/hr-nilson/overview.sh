#!/usr/bin/env bash
# Live view of hr-nilson's overview file, run in the overview pane beside hr-nilson.
#   overview.sh <overview.md>
# Redraws whenever the file or the pane width changes; says it waits while the file does not exist yet.
# Renders with glow when installed, else highlights the raw text with bat, else wraps it with fold.
set -u
f=${1:?usage: overview.sh <overview.md>}
last=
while :; do
  cols=$(tput cols 2>/dev/null || echo 80)
  key="$(stat -c '%.9Y %s' "$f" 2>/dev/null || echo none) $cols"
  if [ "$key" != "$last" ]; then
    last=$key
    clear
    if [ ! -f "$f" ]; then
      echo "waiting for $f"
    elif command -v glow >/dev/null; then
      glow -s dark -w "$cols" "$f"
    elif command -v bat >/dev/null; then
      bat --paging=never --style=plain --color=always --language=md --terminal-width="$cols" "$f"
    else
      fold -s -w "$cols" "$f"
    fi
  fi
  sleep 1
done
