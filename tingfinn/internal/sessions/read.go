package sessions

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
)

// tailBytes is the most of one log a round reads: what is older than that is
// skipped, so a session first seen late costs no more than this.
const tailBytes = 512 << 10

// machineTimeout is how long one machine may take, so an unreachable one does
// not hold up the others.
const machineTimeout = 40 * time.Second

// Session is one agent session of the repo, as herdr, git and its log show it.
type Session struct {
	Machine string // herdr machine label; "" = this machine
	Name    string // herdr agent name; "" = none
	Pane    string // herdr pane ID
	TabID   string // herdr tab ID
	Tab     string // its tab's label, without the "[N] "
	Status  string // herdr's agent_status
	Branch  string // the branch its commits land on: the board files', else its checkout's
	Head    string // that branch's commit; a spec's: its newest, ticket branches too (see collect)
	Kid     *nilsson.Kid
	Unread  time.Time // when the oldest mail in its inbox came; zero = none
	Log     Log
	LogRead bool // its log was found and read
}

// Key identifies the session from round to round.
func (s Session) Key() string { return s.Machine + "/" + s.Who() }

// Who is its agent name, else its pane.
func (s Session) Who() string {
	if s.Name != "" {
		return s.Name
	}
	return s.Pane
}

// Round is one look at every session of the repo.
type Round struct {
	Sessions []Session
	Down     map[string]string // machine → why herdr there did not answer; "machines" = the machine list
	NoLogs   map[string]string // machine → why its logs could not be read
}

// Reader reads the repo's sessions. Shell runs a bash script on an ssh target
// ("" = this machine) with in on its stdin; it is swapped in tests.
type Reader struct {
	Herdr nilsson.Herdr
	Shell func(ctx context.Context, target, script, in string) ([]byte, error)
}

// Shell runs script with bash on target, over ssh unless it is "".
func Shell(ctx context.Context, target, script, in string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, "bash", "-c", script)
	if target != "" { // coverage-ignore: needs another machine; tests swap Shell
		cmd = exec.CommandContext(ctx, "ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "--", target, // coverage-ignore: needs another machine
			"bash -c '"+script+"'") // coverage-ignore: needs another machine; collect holds no single quote
	} // coverage-ignore: needs another machine
	var out, errb bytes.Buffer
	cmd.Stdin, cmd.Stdout, cmd.Stderr = strings.NewReader(in), &out, &errb
	if err := cmd.Run(); err != nil {
		return nil, fmt.Errorf("read the session logs: %w: %s", err, strings.TrimSpace(errb.String()))
	}
	return out.Bytes(), nil
}

// us separates the fields of a line to and from collect.
const us = "\x1f"

// collect reads one line per session: its number, its directory, its branch
// ("" = the checkout's), its log (a path, or a session ID), the log
// read last and how far. It prints per session a line with the number, the
// checkout's origin, branch and head, the log, where the read starts and when
// a subagent of it last wrote within the hour (Unix seconds; pi: a log beside it
// naming it as parentSession, its sessions root scanned once for all of them;
// the ID shape: one in its subagents directory),
// then what the log holds from there, ended by a NUL. Last come the mailboxes with
// unread mail: "mail", the name, its reader's pane and its oldest message. It
// goes to other machines inside single quotes, so it holds none; and no "\\".
//
// The head is the branch's own tip, except on a spec/* branch: there it is the
// newest, by committer date, of that tip and the local branches that contain its
// first own commit (first parent, not on origin/HEAD), other spec/* branches
// left out: its ticket branches, so their commits are its session's movement.
// Git cannot tell a parent from a sibling, so only Pibbi's branch names can.
// Specs stacked on each other still count each other's ticket branches. Without
// origin/HEAD or an own commit, or on a git error, it is the branch's own tip.
var collect = `
max=` + strconv.Itoa(tailBytes) + `
s=$(printf "\037")
q=$(printf "\042")
if stat -c %Y / >/dev/null 2>&1; then opt=-c at=%Y name=%n; else opt=-f at=%m name=%N; fi
key=${q}parentSession${q}:${q}
scanned=$s subs=
while IFS="$s" read -r n dir branch log was from; do
  origin= head=
  if [ -n "$dir" ] && origin=$(git -C "$dir" remote get-url origin 2>/dev/null); then
    [ -n "$branch" ] || branch=$(git -C "$dir" branch --show-current 2>/dev/null)
    head=$(git -C "$dir" rev-parse -q --verify "refs/heads/$branch^{commit}" 2>/dev/null) || head=
    def=$(git -C "$dir" symbolic-ref -q refs/remotes/origin/HEAD 2>/dev/null)
    case "$branch" in spec/*)
      if [ -n "$head" ] && [ -n "$def" ]; then
        first=$(git -C "$dir" rev-list --first-parent "$def..refs/heads/$branch" 2>/dev/null | tail -n 1)
        if [ -n "$first" ] && new=$(git -C "$dir" for-each-ref --contains "$first" --sort=-committerdate --format="%(refname) %(objectname)" refs/heads 2>/dev/null); then
          while read -r ref oid; do
            case "$ref" in
              "refs/heads/$branch") ;;
              refs/heads/spec/*) continue ;;
            esac
            head=${oid:-$head}
            break
          done <<REFS
$new
REFS
        fi
      fi ;;
    esac
  fi
  case "$log" in
    ""|/*) ;;
    *) id=$log; log=
      for f in "$HOME"/.[!.]*/projects/*/"$id.jsonl"; do
        if [ -f "$f" ] && { [ -z "$log" ] || [ "$f" -nt "$log" ]; }; then log=$f; fi
      done ;;
  esac
  size=-1
  if [ -n "$log" ] && [ -r "$log" ]; then size=$(($(wc -c <"$log"))); fi
  [ "$log" = "$was" ] && [ "$from" -le "$size" ] || from=0
  [ "$((size - from))" -le "$max" ] || from=$((size - max))
  [ "$size" -ge 0 ] || from=-1
  child=
  if [ "$size" -ge 0 ]; then
    root=${log%/*/*}
    case $scanned in
      *"$s$root$s"*) ;;
      *) scanned=$scanned$root$s
        found=$(find "$root" -mindepth 2 -maxdepth 2 -name "*.jsonl" -mmin -61 -exec stat "$opt" "$at $name" {} + 2>/dev/null)
        while read -r t f; do
          l=
          [ -n "$f" ] && IFS= read -r l 2>/dev/null <"$f"
          case $l in *"$key"*) l=${l#*"$key"}; subs="$subs$t$s${l%%"$q"*}
" ;; esac
        done <<<"$found" ;;
    esac
    while IFS="$s" read -r t p; do
      [ "$p" = "$log" ] && [ "$t" -gt "${child:-0}" ] && child=$t
    done <<<"$subs"
    for t in $(find "${log%.jsonl}/subagents" -name "*.jsonl" -mmin -61 -exec stat "$opt" "$at" {} + 2>/dev/null); do
      [ "$t" -gt "${child:-0}" ] && child=$t
    done
  fi
  printf "%s$s%s$s%s$s%s$s%s$s%s$s%s\n" "$n" "$origin" "$branch" "$head" "$log" "$from" "$child"
  if [ "$size" -gt "$from" ] && [ "$from" -ge 0 ]; then
    tail -c "+$((from + 1))" "$log" | head -c "$((size - from))"
  fi
  printf "\0"
done
root=${XDG_STATE_HOME:-$HOME/.local/state}/herr-nilsson/mail
for p in "$root"/*/pane; do
  [ -f "$p" ] || continue
  box=${p%/pane}
  for f in "$box"/new/*; do
    if [ -f "$f" ]; then printf "mail$s%s$s%s$s%s\n" "${box##*/}" "$(cat "$p")" "${f##*/}"; fi
    break
  done
done
exit 0
`

type herdrAgent struct {
	Name          string `json:"name"`
	PaneID        string `json:"pane_id"`
	TabID         string `json:"tab_id"`
	Status        string `json:"agent_status"`
	Cwd           string `json:"cwd"`
	ForegroundCwd string `json:"foreground_cwd"`
	Session       struct {
		Kind  string `json:"kind"` // path or id
		Value string `json:"value"`
	} `json:"agent_session"`
}

// Read finds every session of repo ("owner/name") by agent name, by kids (the
// sessions file's and the adopted ones) and by checkout, in any workspace of
// any machine, and reads what each log gained since prev, by session key.
func (r *Reader) Read(ctx context.Context, repo string, kids []nilsson.Kid, prev map[string]Log) Round {
	round := Round{Down: map[string]string{}, NoLogs: map[string]string{}}
	var ms []struct {
		Label   string `json:"label"`
		Target  string `json:"target"`
		Enabled bool   `json:"enabled"`
	}
	if err := r.herdr(ctx, "", &ms, "machine", "list", "--json"); err != nil {
		round.Down["machines"] = err.Error()
	}
	r.machine(ctx, "", "", repo, kids, prev, &round)
	for _, m := range ms {
		if m.Enabled {
			r.machine(ctx, m.Label, m.Target, repo, kids, prev, &round)
		}
	}
	return round
}

func (r *Reader) herdr(ctx context.Context, machine string, out any, args ...string) error {
	if machine != "" {
		args = append([]string{"--machine", machine}, args...)
	}
	b, err := r.Herdr.Run(ctx, args...)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(b, out); err != nil {
		return fmt.Errorf("herdr %s: parse: %w", strings.Join(args, " "), err)
	}
	return nil
}

// sessionID is how herdr names a session whose log has no path: it goes into a glob.
var sessionID = regexp.MustCompile(`^[A-Za-z0-9-]+$`)

// machine adds the repo's sessions on the machine labelled label to round.
func (r *Reader) machine(ctx context.Context, label, target, repo string, kids []nilsson.Kid, prev map[string]Log, round *Round) {
	ctx, cancel := context.WithTimeout(ctx, machineTimeout)
	defer cancel()
	var al struct {
		Result struct {
			Agents []herdrAgent `json:"agents"`
		} `json:"result"`
	}
	if err := r.herdr(ctx, label, &al, "agent", "list"); err != nil {
		round.Down[label] = err.Error()
		return
	}
	if len(al.Result.Agents) == 0 {
		return
	}
	var tl struct {
		Result struct {
			Tabs []struct {
				ID    string `json:"tab_id"`
				Label string `json:"label"`
			} `json:"tabs"`
		} `json:"result"`
	}
	if err := r.herdr(ctx, label, &tl, "tab", "list"); err != nil {
		round.Down[label] = err.Error()
		return
	}
	tabs := map[string]string{}
	for _, t := range tl.Result.Tabs {
		tabs[t.ID] = nilsson.TabLabel(t.Label)
	}

	var all []Session
	var in strings.Builder
	for i, a := range al.Result.Agents {
		s := Session{Machine: label, Name: a.Name, Pane: a.PaneID, TabID: a.TabID, Tab: tabs[a.TabID], Status: a.Status}
		for _, k := range kids {
			if k.Machine == label && a.Name != "" && strings.EqualFold(k.Name, a.Name) {
				s.Kid, s.Branch = &k, k.Branch
				break
			}
		}
		s.Log = prev[s.Key()].clone()
		dir := a.ForegroundCwd
		if dir == "" {
			dir = a.Cwd
		}
		log := a.Session.Value
		if a.Session.Kind == "path" && !strings.HasPrefix(log, "/") || a.Session.Kind == "id" && !sessionID.MatchString(log) || a.Session.Kind == "" {
			log = ""
		}
		all = append(all, s)
		line := []string{strconv.Itoa(i), dir, s.Branch, log, s.Log.Source, strconv.FormatInt(s.Log.Offset, 10)}
		for j := range line {
			line[j] = strings.NewReplacer("\n", " ", us, " ").Replace(line[j])
		}
		in.WriteString(strings.Join(line, us) + "\n")
	}
	out, err := r.Shell(ctx, target, collect, in.String())
	origins := map[int]string{}
	if err == nil {
		origins, err = parse(out, all)
	}
	if err != nil {
		round.NoLogs[label] = err.Error()
	}
	for i, s := range all {
		_, known := prev[s.Key()]
		if s.Kid != nil || strings.EqualFold(s.Name, nilsson.NilssonAgent(repo)) || sameRepo(originRepo(origins[i]), repo) || err != nil && known {
			round.Sessions = append(round.Sessions, s)
		}
	}
}

// parse reads collect's output into all and returns each one's origin URL.
func parse(out []byte, all []Session) (map[int]string, error) {
	origins := map[int]string{}
	for range all {
		head, rest, ok := bytes.Cut(out, []byte("\n"))
		f := strings.Split(string(head), us)
		body, rest, ended := bytes.Cut(rest, []byte{0})
		if !ok || !ended || len(f) != 7 {
			return origins, errors.New("read the session logs: the answer was cut short")
		}
		out = rest
		i, err := strconv.Atoi(f[0])
		from, err2 := strconv.ParseInt(f[5], 10, 64)
		if err != nil || err2 != nil || i < 0 || i >= len(all) {
			return origins, fmt.Errorf("read the session logs: %q", head)
		}
		s := &all[i]
		origins[i], s.Branch, s.Head = f[1], f[2], f[3]
		if from < 0 {
			continue
		}
		s.LogRead = true
		if f[4] != s.Log.Source || from < s.Log.Offset {
			s.Log = Log{Source: f[4]} // another session in the same place, or the log was rewritten
		}
		// A line still being written is left for the next round.
		whole := bytes.LastIndexByte(body, '\n') + 1
		if sec, err := strconv.ParseInt(f[6], 10, 64); err == nil && time.Unix(sec, 0).After(s.Log.ChildAt) {
			s.Log.ChildAt = time.Unix(sec, 0).UTC()
		}
		s.Log.Read(body[:whole])
		s.Log.Offset = from + int64(whole)
	}
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		f := strings.Split(line, us)
		if len(f) != 4 || f[0] != "mail" {
			continue
		}
		at := mailTime(f[3])
		for i := range all {
			s := &all[i]
			if s.Pane == f[2] || s.Name == f[1] || s.Kid != nil && s.Kid.Inbox == f[1] {
				if !at.IsZero() && (s.Unread.IsZero() || at.Before(s.Unread)) {
					s.Unread = at
				}
			}
		}
	}
	return origins, nil
}

// mailTime is when a message came: its file name starts with the time, in
// nanoseconds, or in seconds where date knows no finer.
func mailTime(file string) time.Time {
	digits := file[:len(file)-len(strings.TrimLeft(file, "0123456789"))]
	n, err := strconv.ParseInt(digits, 10, 64)
	switch {
	case err != nil:
		return time.Time{}
	case len(digits) <= 10:
		return time.Unix(n, 0)
	}
	return time.Unix(0, n)
}

// originRepo is the owner/name a git remote URL ends in.
func originRepo(url string) string {
	parts := strings.FieldsFunc(strings.TrimSuffix(strings.TrimSuffix(url, "/"), ".git"), func(r rune) bool { return r == '/' || r == ':' })
	if len(parts) < 2 {
		return ""
	}
	return strings.Join(parts[len(parts)-2:], "/")
}

// sameRepo says whether origin ("owner/name") is repo, which a Gitea repo's
// host comes before.
func sameRepo(origin, repo string) bool {
	return origin != "" && strings.HasSuffix(strings.ToLower("/"+repo), strings.ToLower("/"+origin))
}

func sum(b []byte) string {
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:8])
}
