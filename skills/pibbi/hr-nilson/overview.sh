#!/usr/bin/env bash
# Live view of hr-nilson's overview file, run in the overview pane beside hr-nilson.
#   overview.sh <overview.md>
# Redraws whenever the file, the pane width or the glow style file changes; says it waits while the file does not exist yet.
# Renders with glow when installed, else highlights the raw text with bat, else wraps it with fold.
# glow's style: $PIBBI_GLOW_STYLE (a style name or a JSON style file), else the current Omarchy theme's glow.json
# (rendered from a ~/.config/omarchy/themed/glow.json.tpl template on theme switch), else dark.
set -u
f=${1:?usage: overview.sh <overview.md>}
last=
while :; do
  cols=$(tput cols 2>/dev/null || echo 80)
  style=${PIBBI_GLOW_STYLE:-${XDG_STATE_HOME:-${HOME:-}/.local/state}/omarchy/current/theme/glow.json}
  [ -n "${PIBBI_GLOW_STYLE:-}" ] || [ -f "$style" ] || style=dark
  key="$(stat -c '%.9Y %s' "$f" 2>/dev/null || echo none) $cols $style $(stat -c '%.9Y' "$style" 2>/dev/null)"
  if [ "$key" != "$last" ]; then
    last=$key
    clear
    if [ ! -f "$f" ]; then
      echo "waiting for $f"
    elif command -v glow >/dev/null; then
      glow -s "$style" -w "$cols" "$f"
    elif command -v bat >/dev/null; then
      bat --paging=never --style=plain --color=always --language=md --terminal-width="$cols" "$f"
    else
      fold -s -w "$cols" "$f"
    fi
  fi
  sleep 1
done
