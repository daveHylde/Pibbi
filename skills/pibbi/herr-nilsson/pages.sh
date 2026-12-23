#!/bin/bash
# pages.sh: keeps the two files herr-nilsson rereads after every compaction short: the ledger and the standing orders.
# What leaves either goes to an archive beside it, which is searched (grep), never read whole.
#
#   pages.sh check <board base>                          print each problem, one a line; exit 1 when there is one
#   pages.sh put <board base> ledger|orders <draft>      make <draft> the live file, its dropped lines archived first
#
# <board base> is `<agent dir>/herr-nilsson/<owner_repo>`: the ledger is `<board base>.md`, its archive
# `<board base>.archive.md`; the orders are `<board base>.orders.md`, their archive `<board base>.orders.archive.md`.
#
# Limits, in bytes: each file 8192, a `- rule:` line 500. The orders hold one `- rule:`, `- pause:`, `- hold:`,
# `- hold-spec:` or `- order:` line each and nothing else. A temporary rule ends in `(until YYYY-MM-DD)` or
# `(until YYYY-MM-DD, or <event>)`; words before `until` are fine. A line past its end date is reported as expired by
# both commands and binds until it is dropped: nothing is removed by itself. A merge order or hold without a reason is
# reported by both too, and binds as it is.
#
# put refuses a draft over a limit (an expired line is no reason to). It then writes the archive with the dropped lines
# added (dated, each under the heading it stood under), checks that every old line is in the draft or the archive, and
# only then replaces the live file; both by rename. Stopped halfway or run twice, it loses nothing and archives nothing
# twice. Exit 1: refused or failed, the live file as it was; exit 2: bad arguments. Test seam: PAGES_TODAY (YYYY-MM-DD).
set -uo pipefail
export LC_ALL=C

max=8192 rule_max=500
today=${PAGES_TODAY:-$(date +%F)}

usage() {
  sed -n '5,6p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 2
}
die() { echo "pages.sh: $*; nothing was changed" >&2; exit 1; }

# end_date LINE: sets `end` to the line's end date, "" without one, "bad" when it has one that cannot be read
end_date() {
  local tail='\(([^()]*[^()[:alnum:]])?until ([^()]*)\)[[:space:].]*$' form='^([0-9]{4}-[0-9]{2}-[0-9]{2})(, or .+)?$'
  end=""
  if [[ $1 =~ $tail ]]; then
    end=bad
    [[ ${BASH_REMATCH[2]} =~ $form ]] && date -d "${BASH_REMATCH[1]}" >/dev/null 2>&1 && end=${BASH_REMATCH[1]}
  elif [[ $1 == *"(until "* ]]; then
    end=bad
  fi
}

# unreasoned FILE: each `- hold:`, `- hold-spec:` or `- order:` line without a reason. What comes first is skipped: a
# hold's globs (as held_by in ../merge-train/pr-lib.sh reads them), the spec, the PRs and `live: <system>`, an end date.
# Only reported: put takes such a line and the ready gate and order.sh read it as ever.
unreasoned() {
  local n=0 line kind words i form='^[-*] *(hold|hold-spec|order): *(.*)' end='\(until [^()]*\)'
  while IFS= read -r line || [ -n "$line" ]; do
    n=$((n + 1))
    [[ $line =~ $form ]] || continue
    kind=${BASH_REMATCH[1]} words=${BASH_REMATCH[2]//\`/}
    [[ ! $words =~ $end ]] || words=${words//"${BASH_REMATCH[0]}"/}
    [ "$kind" != order ] || words=${words//,/ }
    read -ra words <<<"$words"
    i=0
    case $kind in
      hold) while [[ ${words[i]:-} =~ (/|\*|[^.]\.[^.]) ]]; do i=$((i + 1)); done ;;
      *) while [[ ${words[i]:-} =~ ^#[0-9]+$ ]]; do i=$((i + 1)); done
        [ "${words[i]:-}" != live: ] || i=$((i + 2)) ;;
    esac
    # A hold with no glob holds every PR: all of it is its reason.
    [[ ${words[*]:i} =~ [[:alnum:]] ]] || echo "${1##*/} line $n: a merge order or hold without a reason: $line"
  done <"$1"
}

# limits KIND FILE: each limit FILE breaks
limits() {
  local size n=0 line name=${2##*/} end form='^[-*] *(rule|pause|hold|hold-spec|order):'
  size=$(stat -Lc %s "$2")
  [ "$size" -le $max ] || echo "$name is $size bytes, over $max"
  [ "$1" = orders ] || return 0
  while IFS= read -r line || [ -n "$line" ]; do
    n=$((n + 1))
    [[ $line =~ [^[:space:]] ]] || continue
    [[ $line =~ $form ]] || { echo "$name line $n: not a \`- rule:\`, \`- pause:\`, \`- hold:\`, \`- hold-spec:\` or \`- order:\` line"; continue; }
    [ "${BASH_REMATCH[1]}" = rule ] || continue # code reads the others as they are
    [ ${#line} -le $rule_max ] || echo "$name line $n: ${#line} bytes, over $rule_max for a rule"
    end_date "$line"
    [ "$end" != bad ] || echo "$name line $n: end it in \`(until YYYY-MM-DD)\` or \`(until YYYY-MM-DD, or <event>)\`"
  done <"$2"
}

# expired FILE: each line past its end date
expired() {
  local n=0 line end
  while IFS= read -r line || [ -n "$line" ]; do
    n=$((n + 1))
    end_date "$line"
    [ -n "$end" ] && [ "$end" != bad ] && [[ $end < $today ]] && echo "${1##*/} line $n expired on $end: $line"
  done <"$1"
}

[ $# -ge 2 ] || usage
cmd=$1 base=$2
case $cmd in
  check)
    [ $# -eq 2 ] || usage
    out=$(
      [ ! -f "$base.md" ] || limits ledger "$base.md"
      [ ! -f "$base.orders.md" ] || { limits orders "$base.orders.md"; unreasoned "$base.orders.md"; expired "$base.orders.md"; }
    )
    [ -n "$out" ] || exit 0
    printf '%s\n' "$out"
    exit 1
    ;;
  put)
    [ $# -eq 4 ] || usage
    kind=$3 draft=$4
    case $kind in
      ledger) live=$base.md archive=$base.archive.md ;;
      orders) live=$base.orders.md archive=$base.orders.archive.md ;;
      *) usage ;;
    esac
    [ -f "$draft" ] && [ -s "$draft" ] || die "$draft is missing or empty"
    bad=$(limits "$kind" "$draft")
    [ -z "$bad" ] || die "$bad"
    exec 8<"$(dirname "$base")" && flock 8 || die "could not lock $(dirname "$base")"
    if cmp -s "$draft" "$live"; then
      echo "${live##*/}: unchanged"
      exit 0
    fi
    dropped=$archive.dropped.$$ next=$archive.tmp.$$ page=$live.tmp.$$
    trap 'rm -f "$dropped" "$next" "$page"' EXIT
    cat "$draft" >"$page" || die "could not write $page"
    moved=""
    if [ -f "$live" ]; then
      # `-` marks a dropped line, a blank one a kept line: a kept heading is repeated above the lines dropped under it.
      diff --text --old-line-format='-%L' --unchanged-line-format=' %L' --new-line-format='' "$live" "$page" | awk '
        { mark = substr($0, 1, 1); line = substr($0, 2) }
        line ~ /^#+ / { head = mark == " " ? line : "" }
        mark == "-" { if (head != "") print head; head = ""; print line }' >"$dropped"
      if grep -q '[^[:space:]]' "$dropped"; then
        [ ! -e "$archive" ] || [ -f "$archive" ] || die "$archive is not a file"
        moved="; what it dropped is in ${archive##*/}"
        : >"$next" || die "could not write $next"
        [ ! -f "$archive" ] || cat "$archive" >"$next" || die "could not copy $archive"
        # The archive already ends in these lines: an earlier run stopped before it replaced the page.
        tail -c "$(stat -c %s "$dropped")" "$next" | cmp -s - "$dropped" ||
          { echo "# Archived $(date '+%F %H:%M') from ${live##*/}" && cat "$dropped"; } >>"$next" || die "could not write $next"
        [ ! -f "$archive" ] || cmp -s -n "$(stat -c %s "$archive")" "$archive" "$next" || die "the archive copy differs from $archive"
      fi
      kept=("$page")
      [ -z "$moved" ] || kept+=("$next")
      lost=$(sort -u "$live" | comm -23 - <(sort -u "${kept[@]}") | grep -c '[^[:space:]]')
      [ "$lost" = 0 ] || die "$lost lines of ${live##*/} did not reach the archive"
      [ -z "$moved" ] || { sync "$next" && mv -T "$next" "$archive"; } || die "could not write $archive"
    fi
    sync "$page" && mv -T "$page" "$live" || { echo "pages.sh: could not replace $live; it is as it was" >&2; exit 1; }
    echo "${live##*/}: $(stat -c %s "$live") of $max bytes$moved"
    [ "$kind" = ledger ] || { unreasoned "$live"; expired "$live"; }
    exit 0
    ;;
  *) usage ;;
esac
