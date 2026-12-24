package dash

import (
	"fmt"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/charmbracelet/lipgloss"

	"github.com/daveHylde/Pibbi/tingfinn/internal/gh"
)

// The Actions card: the repo's GitHub Actions runs worth a look, from the one
// runs call each GitHub refresh makes (WorkflowRuns, the 50 newest).

const (
	actionsMax   = 6                // runs listed; the rest count as "+n more"
	failedWithin = 24 * time.Hour   // older failures drop off
	queuedSlow   = 5 * time.Minute  // queued this long shows yellow
	slowFloor    = 5 * time.Minute  // a run is never slow before this
	slowNoRef    = 30 * time.Minute // slow without a finished run of its workflow to compare
)

// runKey is what a later run supersedes a failure by: the workflow on the same PR, else branch.
func runKey(r gh.Run) string {
	if r.PR != 0 {
		return fmt.Sprintf("%s\x00#%d", r.Workflow, r.PR)
	}
	return r.Workflow + "\x00" + r.Branch
}

// runRef is a run's PR, else its branch.
func runRef(r gh.Run) string {
	if r.PR != 0 {
		return fmt.Sprintf("#%d", r.PR)
	}
	return r.Branch
}

// failed reports whether a completed run failed.
func failed(r gh.Run) bool {
	switch r.Conclusion {
	case "failure", "timed_out", "startup_failure":
		return true
	}
	return false
}

// dur is a short duration: 45s, 12m, 1h05m.
func dur(d time.Duration) string {
	switch {
	case d < time.Minute:
		return fmt.Sprintf("%ds", max(0, int(d.Seconds())))
	case d < time.Hour:
		return fmt.Sprintf("%dm", int(d.Minutes()))
	}
	return fmt.Sprintf("%dh%02dm", int(d.Hours()), int(d.Minutes())%60)
}

// slowAfter is how long a run of workflow wf may take before it is slow: twice
// the median of its successful runs in runs, at least slowFloor; slowNoRef
// when none finished.
func slowAfter(runs []gh.Run, wf string) time.Duration {
	var ds []time.Duration
	for _, r := range runs {
		if r.Workflow == wf && r.Conclusion == "success" {
			ds = append(ds, r.Updated.Sub(r.Started))
		}
	}
	if len(ds) == 0 {
		return slowNoRef
	}
	slices.Sort(ds)
	return max(2*ds[len(ds)/2], slowFloor)
}

// actionsCard shows the runs failing (not since fixed), slow, queued and
// running, with counts of each in its title. When the last read failed, the
// runs read before it stay, under the error.
func (m *Model) actionsCard() []string {
	var lines []string
	switch {
	case m.ov.runs != nil:
		lines = m.runLines()
	case m.ov.runsErr == "":
		return []string{cardTitle("actions", dim.Render("checking…"))}
	default:
		lines = []string{""}
	}
	if m.ov.runsErr != "" {
		lines[0] = cardTitle("actions", errSt.Render("✘ error"))
		lines = slices.Insert(lines, 1, errSt.Render(m.ov.runsErr))
	}
	return lines
}

// runLines is the card of the runs last read.
func (m *Model) runLines() []string {
	now := m.now()
	type item struct {
		r     gh.Run
		mark  string
		st    lipgloss.Style
		word  string
		d     time.Duration
		start time.Time
	}
	var fail, slow, queued, running []item
	seen := map[string]bool{} // runs come newest first: a key's first completed run is its latest result
	for _, r := range m.ov.runs {
		k := runKey(r)
		switch r.Status {
		case "completed":
			if !seen[k] && failed(r) && now.Sub(r.Updated) < failedWithin {
				word := "failed "
				if r.PR == 0 && r.Branch == "main" { // said as a run on main: not the merge train's state
					word = "run on main failed: "
				}
				fail = append(fail, item{r, "✘", errSt, word, r.Updated.Sub(r.Started), r.Started})
			}
			seen[k] = true
		case "in_progress":
			it := item{r, "●", okSt, "", now.Sub(r.Started), r.Started}
			if it.d > slowAfter(m.ov.runs, r.Workflow) {
				it.mark, it.st = "▲", warnSt
				slow = append(slow, it)
			} else {
				running = append(running, it)
			}
		default: // queued, waiting, requested, pending
			it := item{r, "◌", dim, "queued ", now.Sub(r.Created), r.Created}
			if it.d >= queuedSlow {
				it.st = warnSt
			}
			queued = append(queued, it)
		}
	}
	oldestFirst := func(its []item) {
		sort.SliceStable(its, func(i, j int) bool { return its[i].start.Before(its[j].start) })
	}
	oldestFirst(slow)
	oldestFirst(queued)
	oldestFirst(running)
	var counts []string
	for _, c := range []struct {
		mark string
		st   lipgloss.Style
		n    int
	}{{"✘", errSt, len(fail)}, {"▲", warnSt, len(slow)}, {"◌", dim, len(queued)}, {"●", okSt, len(running)}} {
		if c.n > 0 {
			counts = append(counts, c.st.Render(fmt.Sprintf("%s%d", c.mark, c.n)))
		}
	}
	if len(counts) == 0 {
		return []string{cardTitle("actions", okSt.Render("✔ quiet")), dim.Render("nothing running or failing")}
	}
	lines := []string{cardTitle("actions", strings.Join(counts, " "))}
	all := slices.Concat(fail, slow, queued, running)
	for _, it := range all[:min(len(all), actionsMax)] {
		what := it.r.Workflow + " " + runRef(it.r)
		if it.word == "run on main failed: " {
			what = it.r.Workflow
		}
		lines = append(lines, it.st.Render(it.mark+" "+dur(it.d))+dim.Render(" "+it.start.Local().Format("15:04")+" "+it.word)+
			clean1(what))
	}
	if n := len(all) - actionsMax; n > 0 {
		lines = append(lines, dim.Render(fmt.Sprintf("+%d more", n)))
	}
	return lines
}
