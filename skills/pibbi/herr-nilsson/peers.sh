#!/bin/bash
# Which herr-nilsson has which repo, on this machine and every enabled `herdr machine list` one (#456). Each keeps
# `<agent dir>/herr-nilsson/<its agent name>.repos`, one owner/name a line, on its own machine.
#
#   peers.sh list [--json]     every other live herr-nilsson: name, machine, pane, inbox, repos
#   peers.sh take <owner/name> records it for the caller; exit 3, naming the holder, when a live peer holds it
#   peers.sh drop <owner/name>
#
# The caller is the herr-nilsson agent in $HERDR_PANE_ID, or `--as <name>`: before the rename, and after a pane move
# into another workspace, which leaves that variable naming the old pane. A live peer also holds the repo its name
# carries; one that is not live holds nothing. An unreachable machine is warned about and skipped. Old names
# (hr-nilson-, daddy-) count as herr-nilssons.
set -uo pipefail

die() { echo "peers.sh: $*" >&2; exit 1; }
warn() { echo "peers.sh: $*" >&2; }
usage() { echo "usage: peers.sh list [--json] | take <owner/name> | drop <owner/name>  [--as <herr-nilsson name>]" >&2; exit 2; }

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
  list) [ ${#args[@]} = 1 ] ;;
  take | drop) [ ${#args[@]} = 2 ] && [[ $repo =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] ;;
  *) false ;;
esac || usage
nilsson='^(herr-nilsson|hr-nilson|daddy)-([a-z0-9_-]+)$'
[ -z "$as" ] || [[ $as =~ $nilsson ]] || usage

dir="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/herr-nilsson"
agents() { jq -r '.result.agents[] | [.pane_id, .name // ""] | @tsv'; }
listed=$(herdr agent list 2>/dev/null) && here=$(agents <<<"$listed") || die "herdr agent list failed"

# Who calls: self is its pane here, so it is not taken for a peer.
self='' me=$as
while IFS=$'\t' read -r pane name; do
  [ "$pane" != "${HERDR_PANE_ID-}" ] || { self=$pane; me=${as:-$name}; }
done <<<"$here"
if [ -z "$self" ] && [ -n "$as" ]; then
  while IFS=$'\t' read -r pane name; do [ "$name" != "$as" ] || self=$pane; done <<<"$here"
fi
mine=''
if [ "$cmd" != list ]; then
  [[ $me =~ $nilsson ]] || die "no herr-nilsson agent in pane ${HERDR_PANE_ID:-(none)}: pass --as herr-nilsson-<repo>"
  mine=${BASH_REMATCH[2]} file="$dir/$me.repos"
fi

if [ "$cmd" = drop ]; then
  [ -f "$file" ] || exit 0
  grep -vixF -- "$repo" "$file" >"$file.tmp"
  [ $? -le 1 ] && mv "$file.tmp" "$file" || die "cannot write $file"
  exit 0
fi

peers=() # name, machine, pane, repos (space separated); tab separated
# The peers among one machine's agents: add <machine> <ssh target, empty here> <agent rows>
add() {
  local machine=$1 target=$2 pane name suffix lines line repos carried read
  while IFS=$'\t' read -r pane name; do
    [[ $name =~ $nilsson ]] || continue
    suffix=${BASH_REMATCH[2]}
    [ -n "$target" ] || [ "$pane" != "$self" ] || continue
    # A missing file is a herr-nilsson from before these files; only a failed read is worth a warning.
    read='[ ! -e "$f" ] || cat -- "$f"'
    if [ -z "$target" ]; then
      lines=$(f="$dir/$name.repos"; eval "$read" 2>/dev/null)
    else
      lines=$(timeout 60 ssh -o BatchMode=yes -o ConnectTimeout=10 -- "$target" \
        "f=\"\${PI_CODING_AGENT_DIR:-\$HOME/.pi/agent}/herr-nilsson/$name.repos\"; $read" 2>/dev/null </dev/null)
    fi || { warn "cannot read the repos of $name on $machine: counting only the one its name carries"; lines=''; }
    repos='' carried=''
    while read -r line; do
      [[ $line =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || continue
      repos+="${repos:+ }$line"
      line=${line#*/}
      [ "${line,,}" != "$suffix" ] || carried=1
    done <<<"$lines"
    [ -n "$carried" ] || repos+="${repos:+ }$suffix"
    peers+=("$name"$'\t'"$machine"$'\t'"$pane"$'\t'"$repos")
  done <<<"$3"
}

add here '' "$here"
machines=$(herdr machine list --json 2>/dev/null) &&
  machines=$(jq -r '.[] | select(.enabled) | [.label, .target] | @tsv' <<<"$machines") ||
  { warn "cannot list the machines: checking only this one"; machines=''; }
while IFS=$'\t' read -r label target; do
  [ -n "$label" ] || continue
  if listed=$(timeout 30 herdr --machine "$label" agent list 2>/dev/null </dev/null) && rows=$(agents <<<"$listed" 2>/dev/null); then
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
