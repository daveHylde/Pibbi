package dash

import (
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
)

// parked is the parked entry of the session name on machine.
func (m *Model) parked(machine, name string) (nilsson.Parked, bool) {
	if m.ov.doc == nil {
		return nilsson.Parked{}, false
	}
	return m.ov.doc.ParkedSession(machine, name)
}

// parkedIn is the parked session the watch last saw in tab t on machine mc,
// whose agent is gone from it; "" with none.
func (m *Model) parkedIn(mc string, t nilsson.Tab) string {
	if m.ov.doc == nil {
		return ""
	}
	for _, p := range m.ov.doc.Parked {
		if p.Machine == mc && m.watch.parkedTabs[parkedKey(p)] == tabMark(t) {
			return p.Name
		}
	}
	return ""
}

func parkedKey(p nilsson.Parked) string { return p.Machine + "\x00" + strings.ToLower(p.Name) }

// tabMark tells a tab from one that took over its id.
func tabMark(t nilsson.Tab) string { return t.ID + "\x00" + t.Label }

// ownerName is a spec session of this repo, as the dispatcher names it.
var ownerName = regexp.MustCompile(`(?i)^spec(\d+)-owner$`)

// parkedWork is the issues of this repo whose session is parked.
func (m *Model) parkedWork() map[int]bool {
	out := map[int]bool{}
	if m.ov.doc == nil {
		return out
	}
	for _, p := range m.ov.doc.Parked {
		if s := ownerName.FindStringSubmatch(p.Name); s != nil {
			n, _ := strconv.Atoi(s[1])
			out[n] = true
		}
		for _, k := range m.ov.doc.Kids {
			if strings.EqualFold(k.Name, p.Name) && k.Machine == p.Machine && k.Repo == "" && k.Issue != 0 {
				out[k.Issue] = true
			}
		}
	}
	return out
}

// judgeParked tells herr-nilsson once of a parked session that is gone: nothing
// else does, as nothing restarts it. It keeps the tab each was seen in, which
// is all that names one in no file once its agent is gone.
func (m *Model) judgeParked(r *round, d *nilsson.Doc) {
	tabs := map[string]string{}
	defer func() { r.w.parkedTabs = tabs }()
	for _, p := range d.Parked {
		if mark := r.w.parkedTabs[parkedKey(p)]; mark != "" {
			tabs[parkedKey(p)] = mark
		}
		for _, t := range m.ov.tabs[p.Machine] {
			if hasAgent(t.Agents, p.Name) {
				tabs[parkedKey(p)] = tabMark(t)
			}
		}
		key := "parked\x00" + parkedKey(p)
		if unseen(r.w.round, p.Machine) || m.tabsUnread(p.Machine) {
			r.keep(key)
			continue
		}
		running := slices.ContainsFunc(m.ov.tabs[p.Machine], func(t nilsson.Tab) bool { return hasAgent(t.Agents, p.Name) })
		for _, s := range r.w.round.Sessions {
			running = running || s.Machine == p.Machine && strings.EqualFold(s.Name, p.Name) && s.Pane != ""
		}
		if running {
			continue
		}
		gone := r.begin(key)
		gone.About = &about{Machine: p.Machine, Session: p.Name}
		if gone.Told == 0 && r.now.Sub(gone.Since) >= idleGrace {
			r.raise(key, fmt.Sprintf("parked %s%s: its agent is gone, and nothing restarts it while it is parked (%s)", p.Name, onMachine(p.Machine), clean1(p.Reason)))
		}
	}
}

// parkedRows lists every parked session, also one in no file and no tab, so
// that it can be dropped.
func (b *ovBuilder) parkedRows(d *nilsson.Doc) {
	if d == nil || len(d.Parked) == 0 {
		return
	}
	b.rows = append(b.rows, ovRow{lines: []string{""}, key: "gap:Parked"})
	b.head(fmt.Sprintf("Parked · %d", len(d.Parked)))
	for _, p := range d.Parked {
		b.item(ovRow{key: "parked:" + p.Machine + "/" + p.Name, agent: p.Name, machine: p.Machine},
			clean1(p.Name)+onMachine(clean1(p.Machine)), clean1(p.Reason))
	}
}
