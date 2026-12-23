package dash

// The machine's room for heavy jobs and the jobs in it, as `slots.ts status
// --json` gives them. An older command, or a machine file without a room, gives
// none: then the count of heavy slots is shown.

import (
	"fmt"
	"path"
	"strings"
)

// jobsMax is how many jobs the card lists; the rest show as
// "+n more" with their sizes.
const jobsMax = 6

type roomUse struct {
	Used         int
	Total, Small *int // nil without a room
}

type heavyJob struct {
	State, Size   string // running or waiting
	Command, Repo string // "" when unknown
	CI            bool
}

// room is the taken room; known is false when the status gives none.
func (s *slotStatus) room() (cores, memory roomUse, known bool) {
	r := s.Room
	if r == nil || r.Cores.Total == nil || r.Cores.Small == nil || r.MemoryGb.Total == nil || r.MemoryGb.Small == nil {
		return roomUse{}, roomUse{}, false
	}
	return r.Cores, r.MemoryGb, true
}

func smallPart(cores, memory roomUse) string {
	return fmt.Sprintf("S only %d cores %dG", *cores.Small, *memory.Small)
}

// jobLines lists the running and waiting jobs with their sizes.
func jobLines(jobs []heavyJob) []string {
	var out []string
	for _, j := range jobs[:min(len(jobs), jobsMax)] {
		mark, st := "●", okSt
		if j.State == "waiting" {
			mark, st = "◌", dim
		}
		what := []string{}
		if j.CI {
			what = append(what, "CI") // its command is the runner's own
		}
		if j.Repo != "" {
			what = append(what, path.Base(j.Repo))
		}
		if !j.CI && j.Command != "" {
			what = append(what, j.Command)
		}
		if len(what) == 0 {
			what = []string{"?"}
		}
		out = append(out, st.Render(fmt.Sprintf("%s %-3s", mark, clean1(j.Size)))+" "+clean1(strings.Join(what, " ")))
	}
	if n := len(jobs) - jobsMax; n > 0 {
		var sizes []string
		for _, j := range jobs[jobsMax:] {
			sizes = append(sizes, clean1(j.Size))
		}
		out = append(out, dim.Render(fmt.Sprintf("+%d more: %s", n, strings.Join(sizes, " "))))
	}
	return out
}

// jobSizes is the snapshot's part on the jobs: the sizes running and waiting.
func jobSizes(jobs []heavyJob) string {
	var out string
	for _, state := range []string{"running", "waiting"} {
		var sizes []string
		for _, j := range jobs {
			if j.State == state {
				sizes = append(sizes, j.Size)
			}
		}
		if len(sizes) > 0 {
			out += " · " + state + " " + strings.Join(sizes, " ")
		}
	}
	return out
}
