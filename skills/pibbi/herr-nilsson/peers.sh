#!/bin/bash
# Which herr-nilsson has which repo, on this machine and every enabled `herdr machine list` one (#456). Each keeps
# `<agent dir>/herr-nilsson/<its agent name>.repos`, one owner/name a line, on its own machine.
#
#   peers.sh list [--json]     every other live herr-nilsson: name, machine, pane, inbox, repos
#   peers.sh hello             mails each live peer, once, that this one exists; told ones kept in <its name>.told
#   peers.sh take <owner/name> records it for the caller; exit 3, naming the holder, when a live peer holds it
#   peers.sh drop <owner/name>
#   peers.sh wizards           the sessions on this machine with a wizard open, by their published state; exit 3 if any.
#                              rollout.sh holds while there is one. A state that cannot be read counts as none.
#
# The caller is the herr-nilsson agent in $HERDR_PANE_ID, or `--as <name>`: before the rename, and after a pane move
# into another workspace, which leaves that variable naming the old pane. A live peer also holds the repo its name
# carries; one that is not live holds nothing. An unreachable machine is warned about and skipped. Old names
# (hr-nilson-, daddy-) count as herr-nilssons.
set -uo pipefail

die() { echo "peers.sh: $*" >&2; exit 1; }
warn() { echo "peers.sh: $*" >&2; }
usage() { echo "usage: peers.sh list [--json] | hello | take <owner/name> | drop <owner/name> | wizards  [--as <herr-nilsson name>]" >&2; exit 2; }

as='' json='' args=()
while [ $# -gt 0 ]; do
  case $1 in
    --as) [ $# -ge 2 ] || usage; as=$2; shift 2 ;;
    --json) json=1; shift ;;
    *) args+=("$1"); shift ;;
  esac
done
cmd=${args[0]-} repo=${args[1]-}
case $cmd in
  list | hello | wizards) [ ${#args[@]} = 1 ] ;;
  take | drop) [ ${#args[@]} = 2 ] && [[ $repo =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] ;;
  *) false ;;
esac || usage
nilsson='^(herr-nilsson|hr-nilson|daddy)-([a-z0-9_-]+)$'
[ -z "$as" ] || [[ $as =~ $nilsson ]] || usage

if [ "$cmd" = wizards ]; then
  found=0
  for file in "${XDG_STATE_HOME:-$HOME/.local/state}"/pibbi/sessions/*.json; do
    IFS=$'\t' read -r pid started who pane < <(jq -r 'select(.reasons | index("a wizard is open"))
      | [.pid, .started, .name // "pid \(.pid)", .pane // "none"] | @tsv' "$file" 2>/dev/null) || continue
    # A file left by a dead process is no session: its pid may run something else by now.
    stat=$(cat "/proc/$pid/stat" 2>/dev/null) || continue
    read -ra fields <<<"${stat##*) }"
    [ "${fields[19]}" = "$started" ] || continue
    echo "$who, pane $pane"
    found=3
  done
  exit "$found"
fi

dir="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/herr-nilsson"
agents() { jq -r '.result.agents[] | [.pane_id, .name // ""] | @tsv'; }
listed=$(timeout 5 herdr agent list 2>/dev/null) && here=$(agents <<<"$listed") || die "herdr agent list failed"

# Who calls: self is its pane here, so it is not taken for a peer.
self='' me=$as
while IFS=$'\t' read -r pane name; do
  [ "$pane" != "${HERDR_PANE_ID-}" ] || { self=$pane; me=${as:-$name}; }
done <<<"$here"
if [ -z "$self" ] && [ -n "$as" ]; then
  while IFS=$'\t' read -r pane name; do [ "$name" != "$as" ] || self=$pane; done <<<"$here"
fi
mine=''
if [ "$cmd" = list ]; then
  [[ $me =~ $nilsson ]] || warn "cannot tell which herr-nilsson calls (pane ${HERDR_PANE_ID:-(none)}), so it may be listed as a peer: pass --as herr-nilsson-<repo>"
else
  [[ $me =~ $nilsson ]] || die "no herr-nilsson agent in pane ${HERDR_PANE_ID:-(none)}: pass --as herr-nilsson-<repo>"
  mine=${BASH_REMATCH[2]} file="$dir/$me.repos"
fi

# <list of repos> <suffix>: the valid ones, plus the one the name carries, space separated.
held_by() {
  local line repos='' carried=''
  while read -r line; do
    [[ $line =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || continue
    repos+="${repos:+ }$line"
    line=${line#*/}
    [ "${line,,}" != "$2" ] || carried=1
  done <<<"$1"
  [ -n "$carried" ] || repos+="${repos:+ }$2"
  echo "$repos"
}

if [ "$cmd" = drop ]; then
  [ -f "$file" ] || exit 0
  grep -vixF -- "$repo" "$file" >"$file.tmp"
  [ $? -le 1 ] && mv "$file.tmp" "$file" || die "cannot write $file"
  exit 0
fi

peers=() # name, machine, pane, repos (space separated); tab separated
# The peers among one machine's agents: add <machine> <ssh target, empty here> <agent rows>
add() {
  local machine=$1 target=$2 pane name suffix lines read
  while IFS=$'\t' read -r pane name; do
    [[ $name =~ $nilsson ]] || continue
    suffix=${BASH_REMATCH[2]}
    [ -n "$target" ] || [ "$pane" != "$self" ] || continue
    # A missing file is a herr-nilsson from before these files; only a failed read is worth a warning.
    read='[ ! -e "$f" ] || cat -- "$f"'
    if [ -z "$target" ]; then
      lines=$(f="$dir/$name.repos"; eval "$read" 2>/dev/null)
    else
      lines=$(timeout 10 ssh -o BatchMode=yes -o ConnectTimeout=5 -- "$target" \
        "f=\"\${PI_CODING_AGENT_DIR:-\$HOME/.pi/agent}/herr-nilsson/$name.repos\"; $read" 2>/dev/null </dev/null)
    fi || { warn "cannot read the repos of $name on $machine: counting only the one its name carries"; lines=''; }
    peers+=("$name"$'\t'"$machine"$'\t'"$pane"$'\t'"$(held_by "$lines" "$suffix")")
  done <<<"$3"
}

add here '' "$here"
machines=$(timeout 5 herdr machine list --json 2>/dev/null) &&
  machines=$(jq -r '.[] | select(.enabled) | [.label, .target] | @tsv' <<<"$machines") ||
  { warn "cannot list the machines: checking only this one"; machines=''; }
while IFS=$'\t' read -r label target; do
  [ -n "$label" ] || continue
  if listed=$(timeout 5 herdr --machine "$label" agent list 2>/dev/null </dev/null) && rows=$(agents <<<"$listed" 2>/dev/null); then
    add "$label" "$target" "$rows"
  else
    warn "$label is unreachable: its herr-nilssons are not checked"
  fi
done <<<"$machines"

if [ "$cmd" = list ]; then
  for peer in "${peers[@]}"; do
    IFS=$'\t' read -r name machine pane repos <<<"$peer"
    if [ -n "$json" ]; then
      jq -nc --arg name "$name" --arg machine "$machine" --arg pane "$pane" --arg repos "$repos" \
        '{name: $name, machine: $machine, pane: $pane, inbox: $name, repos: ($repos / " ")}'
    else
      echo "$name on $machine, pane $pane, inbox $name: $repos"
    fi
  done | if [ -n "$json" ]; then jq -s .; else cat; fi
  exit 0
fi

if [ "$cmd" = hello ]; then
  here_dir=$(dirname "${BASH_SOURCE[0]}")
  repos=$(held_by "$(cat "$file" 2>/dev/null)" "$mine")
  text="from $me: hello: $me on $HOSTNAME, repos $repos, inbox $me. Record it, send no reply."
  told="$dir/$me.told" failed=0
  mkdir -p "$dir" || die "cannot make $dir"
  for peer in "${peers[@]}"; do
    IFS=$'\t' read -r name machine pane repos <<<"$peer"
    ! grep -qxF -- "$name $machine" "$told" 2>/dev/null || continue
    if bash "$here_dir/mail.sh" send "$name" "$text" </dev/null; then
      echo "$name $machine" >>"$told" || die "cannot write $told"
    else
      warn "could not mail $name on $machine"
      failed=1
    fi
  done
  exit "$failed"
fi

wanted=${repo,,}
for peer in "${peers[@]}"; do
  IFS=$'\t' read -r name machine pane repos <<<"$peer"
  [[ $name =~ $nilsson ]]
  suffix=${BASH_REMATCH[2]}
  held=''
  [ "$suffix" != "${wanted#*/}" ] || held=1
  for r in $repos; do [ "${r,,}" != "$wanted" ] || held=1; done
  [ -z "$held" ] || { warn "$repo is held by $name on $machine, pane $pane"; exit 3; }
  [ "$suffix" != "$mine" ] || { warn "another herr-nilsson of your name runs: $name on $machine, pane $pane"; exit 3; }
done
mkdir -p "$dir" || die "cannot make $dir"
grep -qixF -- "$repo" "$file" 2>/dev/null || echo "$repo" >>"$file" || die "cannot write $file"
