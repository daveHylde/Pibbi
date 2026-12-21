package dash

import (
	"fmt"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/charmbracelet/lipgloss"
	"github.com/charmbracelet/x/ansi"

	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
)

// The screen's own layout, apart from the snapshot's Markdown: a stats
// dashboard of cards at the top (capacity, merge mode, merge train, work), tabs
// as one line each, and plan lines with their trailing references dimmed.

const (
	cardMin = 22 // narrowest card; fewer columns below this
	cardGap = 3
)

var cardGapSt = lipgloss.NewStyle().Faint(true)

// dashRows adds the dashboard: its cards in as many columns as the width holds,
// wrapping to further rows of cards on a narrow pane.
func (m *Model) dashRows(b *ovBuilder) {
	var cards [][]string
	if c := m.capacityCard(); c != nil {
		cards = append(cards, c)
	}
	if c := m.modeCard(); c != nil {
		cards = append(cards, c)
	}
	cards = append(cards, m.trainCard(), m.workCard())
	b.rows = append(b.rows, ovRow{key: "dash", lines: layoutCards(cards, b.w)})
}

// layoutCards lays cards side by side, n to a row, each padded to its column.
func layoutCards(cards [][]string, w int) []string {
	n := clamp((w+cardGap)/(cardMin+cardGap), 1, len(cards))
	cw := (w - cardGap*(n-1)) / n
	var out []string
	for i := 0; i < len(cards); i += n {
		row := cards[i:min(i+n, len(cards))]
		h := 0
		for _, c := range row {
			h = max(h, len(c))
		}
		if i > 0 {
			out = append(out, "")
		}
		for y := 0; y < h; y++ {
			var parts []string
			for _, c := range row {
				l := ""
				if y < len(c) {
					l = ansi.Truncate(c[y], cw, "…")
				}
				parts = append(parts, l+strings.Repeat(" ", max(0, cw-ansi.StringWidth(l))))
			}
			out = append(out, strings.TrimRight(strings.Join(parts, cardGapSt.Render(" │ ")), " "))
		}
	}
	return out
}

// cardTitle is a card's first line: its name, then its headline state.
func cardTitle(name, state string) string {
	s := titleSt.Render(strings.ToUpper(name))
	if state != "" {
		s += "  " + state
	}
	return s
}

// bar is a progress bar of n cells, frac of them filled in st.
func bar(frac float64, n int, st lipgloss.Style) string {
	f := clamp(int(frac*float64(n)+0.5), 0, n)
	if frac > 0 && f == 0 {
		f = 1 // anything above nothing shows
	}
	return st.Render(strings.Repeat("█", f)) + dim.Render(strings.Repeat("░", n-f))
}

// meter is a labelled bar: label, bar, value.
func meter(label string, frac float64, st lipgloss.Style, value string) string {
	return fmt.Sprintf("%-6s", label) + bar(frac, 7, st) + " " + st.Render(value)
}

// level colours a load: green under warn, yellow under hold, red at or past it.
func level(v, warn, hold float64) lipgloss.Style {
	switch {
	case v >= hold:
		return errSt
	case v >= warn:
		return warnSt
	}
	return okSt
}

// capacityLine is capacity.sh's line, parsed; ok false when it matches none of its parts.
type capacityLine struct {
	busy, slots, waiting, wait int
	hasHeavy, hasWait          bool
	psi                        int
	hasPSI                     bool
	memGB, agentsGB            int
	hasMem, hasAgents          bool
	sessions, sessionsMax      int
	hasSessions                bool
	verdict                    string // "go" or "hold (…)"
}

var (
	capHeavyRe   = regexp.MustCompile(`heavy (\d+)/(\d+) busy, (\d+) waiting`)
	capWaitRe    = regexp.MustCompile(`recent wait (\d+)s`)
	capPSIRe     = regexp.MustCompile(`cpu psi some avg60 (\d+)%`)
	capMemRe     = regexp.MustCompile(`mem avail (\d+)G`)
	capAgentsRe  = regexp.MustCompile(`agents\.slice (\d+)G`)
	capSessRe    = regexp.MustCompile(`sessions (\d+)/(\d+)`)
	capVerdictRe = regexp.MustCompile(`verdict: (.*)$`)
)

func parseCapacity(s string) (c capacityLine, ok bool) {
	num := func(re *regexp.Regexp, i int) (int, bool) {
		g := re.FindStringSubmatch(s)
		if g == nil {
			return 0, false
		}
		v, _ := strconv.Atoi(g[i])
		return v, true
	}
	if g := capHeavyRe.FindStringSubmatch(s); g != nil {
		c.hasHeavy = true
		c.busy, _ = strconv.Atoi(g[1])
		c.slots, _ = strconv.Atoi(g[2])
		c.waiting, _ = strconv.Atoi(g[3])
	}
	c.wait, c.hasWait = num(capWaitRe, 1)
	c.psi, c.hasPSI = num(capPSIRe, 1)
	c.memGB, c.hasMem = num(capMemRe, 1)
	c.agentsGB, c.hasAgents = num(capAgentsRe, 1)
	c.sessions, c.hasSessions = num(capSessRe, 1)
	c.sessionsMax, _ = num(capSessRe, 2)
	if g := capVerdictRe.FindStringSubmatch(s); g != nil {
		c.verdict = g[1]
	}
	return c, c.hasHeavy || c.hasPSI || c.hasMem || c.hasSessions
}

// memTotalGB is this machine's memory in GB, 0 when unknown.
var memTotalGB = func() int {
	b, _ := os.ReadFile("/proc/meminfo")
	return memTotal(string(b))
}

// memTotal is MemTotal in GB from a /proc/meminfo text, 0 when it has none.
func memTotal(meminfo string) int {
	for _, l := range strings.Split(meminfo, "\n") {
		if f := strings.Fields(l); len(f) >= 2 && f[0] == "MemTotal:" {
			kb, _ := strconv.Atoi(f[1])
			return kb / 1048576
		}
	}
	return 0
}

// capacityCard shows capacity.sh's verdict and its loads as bars; nil without --capacity.
func (m *Model) capacityCard() []string {
	switch {
	case m.CapacityScript == "":
		return nil
	case m.ov.capErr != "":
		return []string{cardTitle("capacity", errSt.Render("✘ error")), errSt.Render(m.ov.capErr)}
	case m.ov.capLine == "":
		return []string{cardTitle("capacity", dim.Render("checking…"))}
	}
	c, ok := parseCapacity(m.ov.capLine)
	head := okSt.Render("● go")
	if m.ov.capHold {
		head = errSt.Render("▲ hold")
	}
	lines := []string{cardTitle("capacity", head)}
	if !ok {
		return append(lines, wrapLines(m.ov.capLine, cardMin, "", "", dim)...)
	}
	if c.hasHeavy {
		st := okSt
		switch {
		case c.waiting > 0:
			st = errSt
		case c.busy >= c.slots:
			st = warnSt
		}
		v := fmt.Sprintf("%d/%d", c.busy, c.slots)
		if c.waiting > 0 {
			v += fmt.Sprintf(" +%d", c.waiting)
		}
		lines = append(lines, meter("heavy", float64(c.busy)/float64(max(1, c.slots)), st, v))
	}
	if c.hasPSI {
		lines = append(lines, meter("cpu", float64(c.psi)/100, level(float64(c.psi), 30, 60), fmt.Sprintf("%d%%", c.psi)))
	}
	if c.hasMem {
		v := fmt.Sprintf("%dG free", c.memGB)
		st := level(-float64(c.memGB), -16, -8)
		if t := memTotalGB(); t > 0 {
			lines = append(lines, meter("mem", float64(t-c.memGB)/float64(t), st, v))
		} else {
			lines = append(lines, fmt.Sprintf("%-6s", "mem")+st.Render(v))
		}
	}
	if c.hasSessions {
		st := level(float64(c.sessions), float64(c.sessionsMax-1), float64(c.sessionsMax))
		lines = append(lines, meter("specs", float64(c.sessions)/float64(max(1, c.sessionsMax)), st, fmt.Sprintf("%d/%d", c.sessions, c.sessionsMax)))
	}
	var extra []string
	if c.hasAgents {
		extra = append(extra, fmt.Sprintf("agents %dG", c.agentsGB))
	}
	if c.hasWait {
		extra = append(extra, fmt.Sprintf("wait %ds", c.wait))
	}
	if len(extra) > 0 {
		lines = append(lines, dim.Render(strings.Join(extra, " · ")))
	}
	if m.ov.capHold && strings.HasPrefix(c.verdict, "hold") {
		lines = append(lines, errSt.Render(c.verdict))
	}
	return lines
}

// modeCard shows the merge mode in its colour and what it means; nil without the board files.
func (m *Model) modeCard() []string {
	d := m.ov.doc
	if d == nil {
		return nil
	}
	mode := d.MergeMode.Mode
	var st lipgloss.Style
	var means string
	switch mode {
	case "all":
		st, means = okSt, "queues every ready PR"
	case "safe-only":
		st, means = warnSt, "queues low-risk only"
	case "none":
		st, means = errSt, "every PR comes to you"
	default:
		st = dim
	}
	lines := []string{cardTitle("merge mode", ""), st.Bold(true).Render("■ " + orDash(mode))}
	if means != "" {
		lines = append(lines, dim.Render(means))
	}
	if d.MergeMode.SetAt != "" {
		lines = append(lines, dim.Render("set "+d.MergeMode.SetAt))
	}
	return lines
}

// trainCard shows the merge train: running or not, its window as a bar, its
// queue and what it last merged and pulled.
func (m *Model) trainCard() []string {
	t := m.ov.train
	var lines []string
	switch {
	case m.ov.trainErr != "":
		lines = []string{cardTitle("merge train", errSt.Render("✘ error")), errSt.Render(m.ov.trainErr)}
	case t == nil:
		lines = []string{cardTitle("merge train", dim.Render("○ never run"))}
	case t.Running:
		lines = []string{cardTitle("merge train", okSt.Render("● running"))}
		if !t.StartedAt.IsZero() && !t.StopsAt.IsZero() {
			span := t.StopsAt.Sub(t.StartedAt)
			frac := float64(m.now().Sub(t.StartedAt)) / float64(max(span, time.Second))
			lines = append(lines, t.StartedAt.Local().Format("15:04")+" "+bar(frac, 7, doneSt)+" "+t.StopsAt.Local().Format("15:04"))
		} else if !t.StartedAt.IsZero() {
			lines = append(lines, dim.Render("since "+t.StartedAt.Local().Format("15:04")))
		}
	default:
		lines = []string{cardTitle("merge train", warnSt.Render("■ stopped"))}
	}
	if t != nil {
		q := fmt.Sprintf("%d queued", len(t.Queue))
		st := dim
		if len(t.Queue) > 0 {
			st = doneSt
		}
		if t.Next != 0 {
			q += fmt.Sprintf(" · next #%d", t.Next)
		}
		lines = append(lines, st.Render("⇶ "+q))
		if e := t.LastMerged; e != nil {
			lines = append(lines, okSt.Render("✔")+dim.Render(fmt.Sprintf(" merged #%d · %s", e.PR, relTime(e.At))))
		}
		if e := t.LastPulled; e != nil {
			s := fmt.Sprintf(" pulled #%d · %s", e.PR, relTime(e.At))
			if e.Reason != "" {
				s += ": " + e.Reason
			}
			lines = append(lines, errSt.Render("✘")+dim.Render(clean1(s)))
		}
		if !t.UpdatedAt.IsZero() {
			lines = append(lines, dim.Render("updated "+relTime(t.UpdatedAt)))
		}
	}
	why := "train not running"
	if t != nil && t.Running {
		why = "not in its queue"
	}
	for _, p := range m.ov.prs {
		if p.AutoMerge && !m.onTrain(p.Number) {
			lines = append(lines, warnSt.Render(fmt.Sprintf("⚠ #%d queued, %s", p.Number, why)))
		}
	}
	return lines
}

// workCard counts the tabs by agent state and the open PRs by their mark.
func (m *Model) workCard() []string {
	lines := []string{cardTitle("work", "")}
	counts := map[string]int{}
	for _, tabs := range m.ov.tabs {
		for _, t := range tabs {
			counts[t.Status]++
		}
	}
	var tabParts []string
	for _, s := range []string{"blocked", "working", "idle", "done"} {
		if n := counts[s]; n > 0 {
			g := agentGlyph(s)
			tabParts = append(tabParts, g.st.Render(fmt.Sprintf("%s %d %s", g.mark, n, s)))
		}
	}
	if len(tabParts) == 0 {
		tabParts = []string{dim.Render("no agents")}
	}
	lines = append(lines, strings.Join(tabParts, "  "))
	switch {
	case m.ov.prs == nil:
		lines = append(lines, dim.Render("PRs loading…"))
	case len(m.ov.prs) == 0:
		lines = append(lines, dim.Render("no open PRs"))
	default:
		var order []string
		marks := map[string]glyph{}
		n := map[string]int{}
		for _, p := range m.ov.prs {
			g := prGlyph(p, p.AutoMerge || m.onTrain(p.Number))
			if n[g.mark] == 0 {
				order = append(order, g.mark)
				marks[g.mark] = g
			}
			n[g.mark]++
		}
		parts := []string{fmt.Sprintf("%d PRs", len(m.ov.prs))}
		for _, mk := range order {
			parts = append(parts, marks[mk].st.Render(fmt.Sprintf("%s%d", mk, n[mk])))
		}
		lines = append(lines, strings.Join(parts, " "))
	}
	if d := m.ov.doc; d != nil && len(d.Plan) > 0 {
		lines = append(lines, dim.Render(plural(len(d.Plan), "step")+" planned"))
	}
	return lines
}

// tabLine adds a tab as one line: its mark, place and label, then the kid's
// title dimmed. The kid's state, PR and next step are the snapshot's.
func (b *ovBuilder) tabLine(r ovRow, g glyph, place string, k *nilsson.Kid) {
	r.sel = true
	avail := max(4, b.w-2)
	head := ansi.Truncate(clean1(place), avail, "…")
	line := head
	if desc := kidDesc(k); desc != "" && ansi.StringWidth(head)+4 < avail {
		line += dim.Render(ansi.Truncate(" · "+clean1(desc), avail-ansi.StringWidth(head), "…"))
	}
	mark := " "
	if g.mark != "" {
		mark = g.st.Render(g.mark)
	}
	r.lines = []string{mark + " " + line}
	b.rows = append(b.rows, r)
}

// kidDesc is a kid's short description: what it works on, without refs.
func kidDesc(k *nilsson.Kid) string {
	if k == nil {
		return ""
	}
	t := k.Title
	if t == "" && k.Issue != 0 {
		t = fmt.Sprintf("#%d", k.Issue)
	}
	if k.Role == "spec" {
		t = strings.TrimSpace("spec: " + t)
	}
	return t
}

// planLine adds a plan step: its number and prose, the trailing parenthesised
// references dimmed.
func (b *ovBuilder) planLine(key string, i int, p nilsson.Plan) {
	item := clean1(p.Item)
	cut := refsStart(item)
	body, refs := strings.TrimRight(item[:cut], " "), item[cut:]
	if len(p.ParallelWith) > 0 {
		refs = strings.TrimSpace(refs + " (parallel with " + strings.Join(p.ParallelWith, ", ") + ")")
	}
	n := fmt.Sprintf("%d. ", i+1)
	segs := []seg{{n, doneSt}, {body, plain}}
	if refs != "" {
		segs = append(segs, seg{" " + clean1(refs), dim})
	}
	b.rows = append(b.rows, ovRow{key: key, lines: wrapSegs(segs, b.w, strings.Repeat(" ", len(n)))})
}

// refsStart is where s's trailing parenthesised groups begin; len(s) when it
// has none, and 0 never: a step that is all references stays as it is.
func refsStart(s string) int {
	end := len(strings.TrimRight(s, " "))
	cut := len(s)
	for end > 0 && s[end-1] == ')' {
		depth, open := 0, -1
		for j := end - 1; j >= 0; j-- {
			switch s[j] {
			case ')':
				depth++
			case '(':
				depth--
			}
			if depth == 0 {
				open = j
				break
			}
		}
		if open <= 0 {
			break
		}
		cut = open
		end = len(strings.TrimRight(s[:open], " "))
	}
	return cut
}

type seg struct {
	text string
	st   lipgloss.Style
}

// wrapSegs wraps the segments' text to w columns, rest indenting the lines
// after the first, each piece keeping its segment's style on every line.
func wrapSegs(segs []seg, w int, rest string) []string {
	var full strings.Builder
	var ends []int
	for _, s := range segs {
		full.WriteString(s.text)
		ends = append(ends, full.Len())
	}
	text := full.String()
	ww := max(4, w-len(rest))
	var out []string
	pos := 0
	for i, l := range strings.Split(ansi.Wrap(text, ww, ""), "\n") {
		at := strings.Index(text[pos:], l)
		if at < 0 {
			at = 0
		}
		start := pos + at
		pos = start + len(l)
		var b strings.Builder
		if i > 0 {
			b.WriteString(rest)
		}
		from := start
		for k, e := range ends {
			if e <= from || from >= pos {
				continue
			}
			to := min(e, pos)
			b.WriteString(segs[k].st.Render(text[from:to]))
			from = to
		}
		out = append(out, b.String())
	}
	return out
}

// plural is n and noun, with an s unless n is 1.
func plural(n int, noun string) string {
	if n == 1 {
		return "1 " + noun
	}
	return fmt.Sprintf("%d %ss", n, noun)
}

// leadRefs is a leading run of ticket refs: "#3174", "#2987 #2871".
var leadRefs = regexp.MustCompile(`^#(\d+)(?:[\s,+/]+#\d+)*(?:\s|$)`)

// upcomingRows adds the Upcoming section: its count in the heading, then one
// selectable line per item, never wrapped: the item's leading ticket refs in
// the accent and its title bold, padded to a shared column, then what it waits
// for dimmed after an arrow.
func (b *ovBuilder) upcomingRows(us []nilsson.Upcoming) {
	b.head(fmt.Sprintf("Upcoming · %d", len(us)))
	avail := max(4, b.w-2)
	col := 0
	for _, u := range us {
		col = max(col, ansi.StringWidth(clean1(u.What)))
	}
	col = min(col, avail/2)
	for i, u := range us {
		what := strings.TrimSpace(clean1(u.What))
		r := ovRow{key: fmt.Sprintf("upcoming:%d", i), sel: true}
		var line string
		if m := leadRefs.FindStringSubmatch(what); m != nil {
			r.issue, _ = strconv.Atoi(m[1])
			line = titleSt.Render(strings.TrimSpace(m[0]))
			if title := strings.TrimSpace(what[len(m[0]):]); title != "" {
				line += " " + bold.Render(title)
			}
		} else {
			line = bold.Render(what)
		}
		if wf := strings.TrimSpace(clean1(u.WaitsFor)); wf != "" {
			line += strings.Repeat(" ", max(0, col-ansi.StringWidth(line))) + "  " + dim.Render("← "+wf)
		}
		r.lines = []string{" " + ansi.Truncate(line, avail, "…")}
		b.rows = append(b.rows, r)
	}
}
