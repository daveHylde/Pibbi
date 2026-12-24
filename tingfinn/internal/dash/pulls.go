package dash

import (
	"cmp"
	"fmt"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/charmbracelet/lipgloss"
	"github.com/charmbracelet/x/ansi"

	"github.com/daveHylde/Pibbi/tingfinn/internal/gh"
	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
)

// Pull requests: the merge train's status in one line of counts, then every
// open PR on a line of its own: its place in the train, how far it has come,
// what it waits for and for how long.

const (
	pullKey      = "pull:"
	pullsMin     = 56      // narrowest column beside the cards; below that it goes under them
	pullsLeftMax = 36      // widest the cards beside it get
	heldSep      = " · ⏸ " // before a hold's reason, after what else a PR waits for
)

// pullStage is how far a PR has come. The order is the list's: closest to
// merging first.
type pullStage int

const (
	stMerging pullStage = iota // queued, and GitHub can merge it now
	stQueued
	stReady  // only queueing is left
	stHeld   // only a hold is left
	stCI     // checks run
	stReview // a person has to look or answer
	stFix    // checks failed or it conflicts
	stDraft
)

var stageNames = [...]string{"merging", "queued", "ready", "held", "CI", "review", "fix", "draft"}

func (s pullStage) style() lipgloss.Style {
	switch s {
	case stMerging, stReady:
		return okSt
	case stQueued:
		return doneSt
	case stCI, stReview:
		return warnSt
	case stFix:
		return errSt
	}
	return dim
}

// pullLine is one PR of the list before layout.
type pullLine struct {
	p     gh.OpenPR
	stage pullStage
	place int    // its place in the train's queue, 0 = not in it
	held  bool   // a hold covers it, whatever its stage
	waits string // what it waits for now
	warn  bool   // waits is something wrong
	// unowned: nobody on the board files has it, so nobody moves it on.
	unowned bool
	age     time.Duration // how long it has waited in this stage; 0 = unknown
}

// pullHold is the reason of the first hold that covers p; "" when none does.
func (m *Model) pullHold(p gh.OpenPR) string {
	maybe := ""
	for _, h := range m.ov.holds {
		reason := h.Reason
		if reason == "" {
			reason = "a hold in the standing orders"
		}
		if h.Covers(p.Files) {
			return reason
		}
		if p.MoreFiles && maybe == "" {
			maybe = "maybe (too many files to tell): " + reason
		}
	}
	return maybe
}

// forgeName names the host of repo's PRs: a Gitea repo's name starts with its
// host.
func forgeName(repo string) string {
	if strings.Count(repo, "/") >= 2 {
		return "Gitea"
	}
	return "GitHub"
}

func (m *Model) forge() string { return forgeName(m.repo) }

// pullLine reads where p stands. place is its place in the train's queue.
func (m *Model) pullLine(p gh.OpenPR, place int) pullLine {
	l := pullLine{p: p, place: place}
	hold := m.pullHold(p)
	l.held = hold != ""
	t := m.ov.train
	verify := ""
	switch {
	case p.HasLabel(gh.NeedsHuman):
		verify = "you to verify it"
	case p.VerifyIssue != "":
		verify = "you to verify issue " + p.VerifyIssue
	}
	ci := "CI"
	if p.ChecksTotal > 0 {
		ci = fmt.Sprintf("CI %d/%d", p.ChecksDone, p.ChecksTotal)
	}
	since := p.Moved
	switch {
	case p.AutoMerge || place > 0:
		l.stage = stQueued
		if !p.QueuedAt.IsZero() {
			since = p.QueuedAt
		}
		switch {
		case m.ov.trainErr != "":
			l.waits, l.warn = "the train: its state cannot be read", true
		case t == nil || !t.Running:
			l.waits, l.warn = "the train: it is not running", true
		case place == 0:
			l.waits, l.warn = "the train: not in its queue", true
		case p.MergeState == "DIRTY":
			l.waits, l.warn = "conflicts with main", true
		case p.ChecksState == "fail":
			l.waits, l.warn = "failed CI", true
		case p.HasLabel(gh.NeedsHuman): // the train pulls it
			l.waits, l.warn = verify, true
		case p.MergeState == "CLEAN" || p.MergeState == "HAS_HOOKS":
			l.stage, l.waits = stMerging, m.forge()+" to merge it"
			if p.VerifyIssue != "" { // the train does not look at issues: nothing stops it
				l.waits, l.warn = m.forge()+" to merge it, unverified: issue "+p.VerifyIssue, true
			}
		case verify != "":
			l.waits, l.warn = verify, true
		case p.OpenThreads > 0:
			l.waits, l.warn = plural(p.OpenThreads, "open thread"), true
		case p.ReviewDecision == "CHANGES_REQUESTED":
			l.waits, l.warn = "requested changes", true
		case p.ReviewDecision == "REVIEW_REQUIRED":
			l.waits, l.warn = "a review", true
		case p.MergeState == "BEHIND":
			l.waits = "an update from main"
		case p.ChecksState == "pending":
			l.waits = ci
		case p.ChecksState == "":
			l.waits = "checks to start"
		case p.MergeState == "BLOCKED":
			l.waits, l.warn = m.forge()+": it blocks the merge", true
		default:
			l.waits = m.forge() + " to say if it can merge"
		}
	case p.IsDraft:
		l.stage, l.waits = stDraft, "its session to finish"
		if p.ChecksState == "fail" {
			l.waits = "its session: CI failed"
		}
	case p.MergeState == "DIRTY":
		l.stage, l.waits, l.warn = stFix, "conflicts with main", true
	case p.ChecksState == "fail":
		l.stage, l.waits, l.warn = stFix, "failed CI", true
	case p.OpenThreads > 0:
		l.stage, l.waits = stReview, plural(p.OpenThreads, "open thread")
	case p.ReviewDecision == "CHANGES_REQUESTED":
		l.stage, l.waits = stReview, "requested changes"
	case p.ChecksState == "pending":
		l.stage, l.waits = stCI, "checks to finish"
	case p.ReviewDecision == "REVIEW_REQUIRED":
		l.stage, l.waits = stReview, "a review"
	case verify != "":
		l.stage, l.waits = stReview, verify
	case l.held:
		l.stage, l.waits = stHeld, hold
	default:
		l.stage, l.waits = stReady, "to be queued"
		if d := m.ov.doc; d != nil {
			switch d.MergeMode.Mode { // as ready-gate.sh reads it
			case "all":
			case "safe-only":
				l.waits = "the ready gate: safe-only"
			default:
				l.waits = "your yes: merge mode " + cmp.Or(d.MergeMode.Mode, "none")
			}
		}
	}
	// The train's reason for pulling it stands until it moves again.
	if t != nil && t.LastPulled != nil && t.LastPulled.PR == p.Number && !t.LastPulled.At.Before(p.Moved) &&
		(l.stage == stFix || l.stage == stReady) && t.LastPulled.Reason != "" {
		l.waits, l.warn = "pulled: "+t.LastPulled.Reason, true
	}
	if l.held && l.stage != stHeld {
		l.waits += heldSep + hold
	}
	if !since.IsZero() {
		l.age = max(0, m.now().Sub(since))
	}
	return l
}

// pullLines is every open PR: the train's queue in its order, then the rest,
// closest to merging first and the longest waiting first within a stage.
func (m *Model) pullLines() []pullLine {
	place := map[int]int{}
	if t := m.ov.train; t != nil {
		for i, c := range t.Queue {
			place[c.PR] = i + 1
		}
	}
	var out []pullLine
	for _, p := range m.ov.prs {
		n := place[p.Number]
		if !m.onTrain(p) {
			n = 0
		}
		out = append(out, m.pullLine(p, n))
	}
	rank := func(l pullLine) int {
		switch {
		case l.place > 0:
			return l.place - 1
		case l.stage == stQueued: // auto-merge on, unknown to the train
			return len(place)
		}
		return len(place) + int(l.stage)
	}
	sort.SliceStable(out, func(i, j int) bool {
		if a, b := rank(out[i]), rank(out[j]); a != b {
			return a < b
		}
		return out[i].age > out[j].age
	})
	return out
}

// bottleneck is the stage whose PRs have waited longest in all, that time, and
// the PR that has waited longest in it; n = 0 when nothing waits.
func bottleneck(lines []pullLine) (stage pullStage, total time.Duration, n int) {
	var sum, longest [len(stageNames)]time.Duration
	var pr [len(stageNames)]int
	for _, l := range lines {
		sum[l.stage] += l.age
		if l.age > longest[l.stage] {
			longest[l.stage], pr[l.stage] = l.age, l.p.Number
		}
	}
	for s := range sum {
		if sum[s] > total {
			stage, total, n = pullStage(s), sum[s], pr[s]
		}
	}
	return stage, total, n
}

// waited is a wait in its largest unit: 40m, 5h, 3d.
func waited(d time.Duration) string {
	switch {
	case d < time.Hour:
		return strconv.Itoa(int(d.Minutes())) + "m"
	case d < 48*time.Hour:
		return strconv.Itoa(int(d.Hours())) + "h"
	}
	return strconv.Itoa(int(d.Hours()/24)) + "d"
}

// pullsHead is the heading with the train's state and merge mode, and the line
// of counts: queued, in CI, failed, held, merged today, and the bottleneck.
func (m *Model) pullsHead(lines []pullLine) []string {
	t := m.ov.train
	state := okSt.Render("● train")
	why, _ := m.downWhy()
	switch {
	case m.ov.trainErr != "":
		state = errSt.Render("✘ train: " + m.ov.trainErr)
	case t == nil && why == "":
		state = dim.Render("○ no train yet")
	case t == nil || !t.Running:
		state = warnSt.Render("■ train stopped")
	}
	if d := m.ov.doc; d != nil {
		st := dim
		switch d.MergeMode.Mode {
		case "all":
			st = okSt
		case "safe-only":
			st = warnSt
		case "none":
			st = errSt
		}
		state += dim.Render(" · ") + st.Render(orDash(clean1(d.MergeMode.Mode)))
	}
	out := []string{cardTitle(strings.TrimSpace("pull requests "+m.pullCount()), state)}
	if !m.ov.prsRead {
		return out
	}
	var queued, ci, failed, held, today int
	for _, l := range lines {
		if l.stage == stQueued || l.stage == stMerging {
			queued++
		}
		if l.p.ChecksState == "pending" {
			ci++
		}
		if l.p.ChecksState == "fail" {
			failed++
		}
		if l.held {
			held++
		}
	}
	y, mo, day := m.now().Date()
	midnight := time.Date(y, mo, day, 0, 0, 0, 0, m.now().Location())
	for _, at := range m.ov.merged {
		if !at.Before(midnight) {
			today++
		}
	}
	count := func(mark string, n int, st lipgloss.Style) string {
		if n == 0 {
			st = dim
		}
		return st.Render(mark + strconv.Itoa(n))
	}
	s := strings.Join([]string{count("⇶", queued, doneSt), count("◐", ci, warnSt), count("✘", failed, errSt),
		count("⏸", held, warnSt), count("✔", today, okSt) + dim.Render(" today")}, "  ")
	if stage, total, n := bottleneck(lines); n != 0 {
		s += "  " + warnSt.Render("⧗ "+stageNames[stage]+" "+waited(total))
	}
	return append(out, s)
}

// pullCount is how many PRs are open, "" until they are read.
func (m *Model) pullCount() string {
	if !m.ov.prsRead {
		return ""
	}
	return strconv.Itoa(len(m.ov.prs))
}

// pullTab is the tab of the session that owns PR n: its owner's on the board
// files, else the tab that works on it, else that of a waiting item about it.
func (m *Model) pullTab(p gh.OpenPR, ps *prSet, act []actLine) (*nilsson.Tab, string) {
	d, n := m.ov.doc, p.Number
	if owner := m.prSession(p, ps); owner != "" {
		if owner == "herr-nilsson" {
			owner = m.nilssonAgent()
		}
		for _, l := range act {
			if l.r.tab != nil && strings.EqualFold(l.r.agent, owner) {
				return l.r.tab, l.r.machine
			}
		}
		if t := nilsson.FindTab(m.ov.tabs[""], owner); t != nil {
			return t, ""
		}
	}
	for _, l := range act {
		if l.r.tab != nil && l.pr == n {
			return l.r.tab, l.r.machine
		}
	}
	if d != nil {
		for _, w := range d.Waiting {
			if w.PR != n {
				continue
			}
			if t, _ := m.waitTab(w); t != nil {
				return t, w.Machine
			}
		}
	}
	return nil, ""
}

// pullRows is the column at width w: the status lines, then a row per open PR.
func (m *Model) pullRows(w int, ps *prSet, act []actLine) []ovRow {
	lines := m.pullLines()
	var rows []ovRow
	add := func(key, s string) {
		rows = append(rows, ovRow{key: key, lines: []string{ansi.Truncate(s, w, "…")}})
	}
	for i, s := range m.pullsHead(lines) {
		add("pulls-head:"+strconv.Itoa(i), s)
	}
	why, next := m.downWhy()
	for i, s := range []string{why, next} {
		if s == "" {
			continue
		}
		for j, l := range wrapLines(s, w, "", "  ", warnSt) {
			add(fmt.Sprintf("train-down:%d.%d", i, j), l)
		}
	}
	if m.ov.holdsErr != "" {
		add("holds-err", errSt.Render("holds: "+m.ov.holdsErr))
	}
	switch {
	case m.ov.prsErr != "":
		add("pulls-err", errSt.Render("PRs: "+m.ov.prsErr))
	case !m.ov.prsRead:
		add("pulls-wait", dim.Render("loading…"))
	case len(lines) == 0:
		add("pulls-none", dim.Render("no open PRs"))
	}
	_, _, slowest := bottleneck(lines)

	stageText := func(l pullLine) string {
		if l.stage == stCI && l.p.ChecksTotal > 0 {
			return fmt.Sprintf("CI %d/%d", l.p.ChecksDone, l.p.ChecksTotal)
		}
		return stageNames[l.stage]
	}
	title := func(p gh.OpenPR) string {
		s := clean1(p.Title)
		if kind, rest, ok := strings.Cut(s, ": "); ok && !strings.Contains(strings.SplitN(kind, "(", 2)[0], " ") {
			s = rest // feat(scope): says little in a narrow column
		}
		if cut := strings.TrimSpace(strings.TrimSuffix(s, refsTail(s))); cut != "" {
			s = cut
		}
		return s
	}
	for i := range lines {
		l := &lines[i]
		if m.ov.doc == nil || m.prOwner(l.p, ps) != "" ||
			slices.ContainsFunc(act, func(a actLine) bool { return a.kid && a.pr == l.p.Number }) {
			continue
		}
		l.unowned, l.waits = true, "needs an owner"
		if l.held {
			l.waits += heldSep + m.pullHold(l.p)
		}
	}
	markW, numW, titleW, stageW, waitW, ageW := 1, 0, 0, 0, 0, 0
	for _, l := range lines {
		if l.place > 0 {
			markW = max(markW, len(strconv.Itoa(l.place)))
		}
		numW = max(numW, len(strconv.Itoa(l.p.Number))+1)
		titleW = max(titleW, ansi.StringWidth(title(l.p)))
		stageW = max(stageW, ansi.StringWidth(stageText(l)))
		waitW = max(waitW, ansi.StringWidth(clean1(l.waits)))
		ageW = max(ageW, len(waited(l.age)))
	}
	// The title and what it waits for share what the fixed columns leave.
	free := max(2, w-(markW+1+numW+1+2+stageW+2+1+ageW+2))
	if titleW+waitW > free {
		waitW = min(waitW, max(free/2, free-titleW))
		titleW = max(1, free-waitW)
	}
	cut := func(s string, w int) string {
		s = ansi.Truncate(s, w, "…")
		return s + strings.Repeat(" ", max(0, w-ansi.StringWidth(s)))
	}
	for _, l := range lines {
		n := l.p.Number
		mark, markSt := "", dim
		switch {
		case l.place > 0:
			mark, markSt = strconv.Itoa(l.place), doneSt
		case l.unowned:
			mark, markSt = "!", errSt
		case l.held:
			mark = "⏸"
		}
		numSt, titleStyle, stageSt, waitSt, ageSt := titleSt, plain, l.stage.style(), plain, dim
		if l.warn {
			waitSt = l.stage.style()
			if l.stage == stQueued {
				waitSt = warnSt
			}
		}
		if l.held || l.stage == stDraft {
			numSt, titleStyle = dim, dim
			if !l.warn {
				waitSt = dim
			}
		}
		if l.unowned {
			waitSt = errSt
		}
		age, slow := "", " "
		if l.age > 0 {
			age = waited(l.age)
		}
		if n == slowest {
			slow, ageSt = "⧗", warnSt.Bold(true)
		}
		waitText := waitSt.Render(cut(clean1(l.waits), waitW))
		if why, hold, ok := strings.Cut(clean1(l.waits), heldSep); ok { // both stay in sight; only what is wrong is in colour
			sepW := ansi.StringWidth(heldSep)
			why = ansi.Truncate(why, max(waitW/2, waitW-sepW-ansi.StringWidth(hold)), "…")
			waitText = waitSt.Render(why) + dim.Render(cut(heldSep+hold, max(0, waitW-ansi.StringWidth(why))))
		}
		s := markSt.Render(cut(mark, markW)) + " " + numSt.Render(cut("#"+strconv.Itoa(n), numW)) + " " +
			titleStyle.Render(cut(title(l.p), titleW)) + "  " + stageSt.Render(cut(stageText(l), stageW)) + "  " +
			waitText + " " + ageSt.Render(slow+strings.Repeat(" ", max(0, ageW-len(age)))+age)
		r := ovRow{key: pullKey + strconv.Itoa(n), sel: true, pr: n, queued: ps.queued[n], lines: []string{ansi.Truncate(s, w, "…")}}
		if r.tab, r.machine = m.pullTab(l.p, ps, act); r.tab != nil && len(r.tab.Agents) > 0 {
			r.agent = r.tab.Agents[len(r.tab.Agents)-1]
		}
		rows = append(rows, r)
	}
	return rows
}

// pullsBeside adds the column to the right of the cards stacked in left, which
// is lw wide: each row is a line of both, selected from the column on.
func (m *Model) pullsBeside(b *ovBuilder, left []string, lw int, ps *prSet, act []actLine) {
	rows := m.pullRows(b.w-lw-cardGap, ps, act)
	for len(rows) < len(left) {
		rows = append(rows, ovRow{key: "dash:" + strconv.Itoa(len(rows)), lines: []string{""}})
	}
	for i := range rows {
		l := ""
		if i < len(left) {
			l = ansi.Truncate(left[i], lw, "…")
		}
		l += strings.Repeat(" ", max(0, lw-ansi.StringWidth(l)))
		rows[i].from = lw + cardGap
		rows[i].lines[0] = l + cardGapSt.Render(" │ ") + rows[i].lines[0]
	}
	b.rows = append(b.rows, rows...)
}
