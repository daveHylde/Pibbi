package dash

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"slices"
	"strings"
	"time"

	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
)

// An upcoming item's waits clear by themselves: a merge when GitHub shows it
// (gh.Landed), an apply when its stage is recorded (nilsson.Applied). The board
// docs keep only the waits left; the decisions file is not rewritten.

func (m *Model) appliedPath() string { return sidePath(m.ov.decisions, ".applied.jsonl") }

// applied records an apply done outside a wizard: `applied add`.
func (c Commands) applied(args []string) (string, error) {
	var decisions, stage, repo string
	var issue int
	fs := flag.NewFlagSet("applied add", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	strFlag(fs, &decisions, "decisions")
	strFlag(fs, &stage, "stage")
	intFlag(fs, &issue, "issue")
	strFlag(fs, &repo, "repo") // every board command takes it; the file's name says the repo here
	if len(args) == 0 || args[0] != "add" {
		return "", fmt.Errorf("usage: %s", CommandUsage)
	}
	err := fs.Parse(args[1:])
	switch {
	case err != nil:
	case fs.NArg() > 0:
		err = fmt.Errorf("unexpected %q", fs.Arg(0))
	case decisions == "":
		err = errors.New("needs --decisions <file>")
	case issue <= 0:
		err = errors.New("needs --issue")
	case stage == "":
		err = errors.New("--stage is staging or prod")
	case stage != nilsson.Staging && stage != nilsson.Prod:
		err = fmt.Errorf("--stage is staging or prod, not %q", stage)
	default:
		err = nilsson.AddApplied(sidePath(decisions, ".applied.jsonl"),
			nilsson.Applied{Issue: issue, Stage: stage, Time: c.Now().UTC().Truncate(time.Second), Source: "by hand"})
	}
	if err != nil {
		return "", fmt.Errorf("applied add: %w", err)
	}
	return "applied add: done", nil
}

// waitDone reports whether a is over; known is false while that cannot be told.
// A wait on anything but a merge or an apply never is.
func (m *Model) waitDone(a nilsson.After) (done, known bool) {
	stage := ""
	switch a.On {
	case "merge":
		done, known = m.ov.landed[a.Issue]
		return done, known
	case "apply":
		stage = nilsson.Prod
	case "apply:staging":
		stage = nilsson.Staging
	default:
		return false, true
	}
	return slices.ContainsFunc(m.ov.applied, func(r nilsson.Applied) bool { return r.Issue == a.Issue && r.Stage == stage }), !m.ov.appliedUnread
}

// clearWaits leaves each upcoming item of the board doc the waits not over.
func (m *Model) clearWaits() {
	if m.ov.doc == nil {
		return
	}
	for i := range m.ov.doc.Upcoming {
		u := &m.ov.doc.Upcoming[i]
		if u.Waits == nil {
			u.Waits = u.After
		}
		u.After = slices.DeleteFunc(slices.Clone(u.Waits), func(a nilsson.After) bool {
			done, _ := m.waitDone(a)
			return done
		})
	}
}

// mergeWaits is the issues the upcoming items wait on a merge of.
func (m *Model) mergeWaits() []int {
	if m.ov.doc == nil {
		return nil
	}
	var out []int
	for _, u := range m.ov.doc.Upcoming {
		for _, a := range append(u.Waits, u.After...) {
			if a.On == "merge" && a.Issue > 0 {
				out = append(out, a.Issue)
			}
		}
	}
	slices.Sort(out)
	return slices.Compact(out)
}

// waitsOver reports whether the last of u's afters is over.
func waitsOver(u nilsson.Upcoming) bool { return len(u.Waits) > 0 && len(u.After) == 0 }

// waitsFor is u's waits_for, which no longer counts once its afters are over.
func waitsFor(u nilsson.Upcoming) string {
	if waitsOver(u) {
		return ""
	}
	return strings.TrimSpace(clean1(u.WaitsFor))
}

// free reports whether u's last wait is over and it has no gate.
func free(u nilsson.Upcoming) bool { return waitsOver(u) && u.Gate == "" }
