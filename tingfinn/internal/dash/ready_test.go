package dash

import (
	"slices"
	"strconv"
	"strings"
	"testing"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
	"github.com/charmbracelet/x/ansi"
	"github.com/muesli/termenv"

	"github.com/daveHylde/Pibbi/tingfinn/internal/forge"
)

// cell is one character of a drawn line and the SGR it stands in.
type cell struct {
	r        rune
	fg, bg   string
	bold     bool
	reversed bool
}

// cells reads a drawn line into its characters and their colours.
func cells(line string) []cell {
	var out []cell
	var now cell
	rs := []rune(line)
	for i := 0; i < len(rs); i++ {
		if rs[i] != '\x1b' {
			now.r = rs[i]
			out = append(out, now)
			continue
		}
		j := i + 2
		for j < len(rs) && (rs[j] == ';' || rs[j] >= '0' && rs[j] <= '9') {
			j++
		}
		p := strings.Split(string(rs[i+2:j]), ";")
		for k := 0; k < len(p); k++ {
			n, _ := strconv.Atoi(p[k])
			switch {
			case n == 0:
				now = cell{}
			case n == 1:
				now.bold = true
			case n == 7:
				now.reversed = true
			case n == 38 || n == 48:
				l := 3 // 38;5;n
				if p[k+1] == "2" {
					l = 5 // 38;2;r;g;b
				}
				c := strings.Join(p[k+1:k+l], ";")
				if n == 38 {
					now.fg = c
				} else {
					now.bg = c
				}
				k += l - 1
			case n >= 30 && n <= 37 || n >= 90 && n <= 97:
				now.fg = p[k]
			case n >= 40 && n <= 47 || n >= 100 && n <= 107:
				now.bg = p[k]
			}
		}
		i = j
	}
	return out
}

// paneLine is the inside of the drawn pane's line that holds text.
func paneLine(t *testing.T, m *Model, text string) []cell {
	t.Helper()
	for _, l := range strings.Split(m.View(), "\n") {
		if strings.Contains(ansi.Strip(l), text) {
			c := cells(l)
			from := slices.IndexFunc(c, func(c cell) bool { return c.r == '│' })
			to := len(c) - 1
			for to > from && c[to].r != '│' {
				to--
			}
			return c[from+1 : to]
		}
	}
	t.Fatalf("no drawn line with %q:\n%s", text, screenText(m))
	return nil
}

// colourCodes is the fg and bg SGR of the given colours in the current profile.
func colourCodes(fg, bg string) (string, string) {
	c := cells(lipgloss.NewStyle().Foreground(lipgloss.Color(fg)).Background(lipgloss.Color(bg)).Render("x"))[0]
	return c.fg, c.bg
}

type palette struct {
	bg, picked, ink, red, brown, grey string
}

var palettes = map[termenv.Profile]palette{
	termenv.TrueColor: {"#fff3a6", "#ffb000", "#111111", "#990000", "#663d00", "#555555"},
	termenv.ANSI256:   {"229", "214", "233", "88", "58", "240"},
	termenv.ANSI:      {"11", "3", "0", "1", "5", "4"},
}

// readyBoard has a ready item on an issue's line, one on a line nested under
// it, one under No issue, and one not ready.
func readyBoard(t *testing.T, w int) *Model {
	t.Helper()
	m, _ := boardWaitTest(t, w)
	m.Forge = fakeBoard{issues: []forge.Issue{
		{Number: 3317, Title: "Close staging checks", Priority: "High", Open: true, Total: 33},
		{Number: 3400, Title: "Untouched", Priority: "Low", Open: true},
	}}
	decide(t, m, `{"action":"Sign in","issue":3317,"tab":"[2] kid-a","urgency":"red"},`+
		`{"action":"Approve","issue":3317,"tab":"notes","urgency":"yellow"},`+
		`{"action":"Answer","issue":99,"tab":"[2] kid-a","urgency":"grey"},`+
		`{"action":"later","issue":3317,"tab":"nowhere","urgency":"red"}`)
	return m
}

// Every ready line, and no other, is on yellow from edge to edge of the pane in
// fixed dark colours, a stronger one in bold when selected, at every colour
// depth and also when the pane cuts it.
func TestReadyLinesAreYellow(t *testing.T) {
	was := lipgloss.ColorProfile()
	defer lipgloss.SetColorProfile(was)
	for profile, pal := range palettes {
		for _, w := range []int{120, 24} {
			lipgloss.SetColorProfile(profile)
			m := readyBoard(t, w)
			ready := map[string]string{"▶1": pal.red, "▶2": pal.brown, "▶3": pal.grey, "▶4": pal.ink}
			for _, selected := range []string{"▶1", "▶2", "▶3", "▶4", ""} {
				if selected == "" {
					selectRow(t, m, "Untouched")
				} else {
					m.cur = slices.IndexFunc(m.rows, func(r ovRow) bool {
						return len(r.lines) > 0 && strings.HasPrefix(ansi.Strip(r.lines[0]), selected)
					})
				}
				for mark, shade := range ready {
					bg := pal.bg
					if mark == selected {
						bg = pal.picked
					}
					ink, back := colourCodes(pal.ink, bg)
					urgent, _ := colourCodes(shade, bg)
					line := paneLine(t, m, mark)
					if len(line) != w-2 {
						t.Fatalf("%v w=%d %s: %d cells", profile, w, mark, len(line))
					}
					for i, c := range line {
						want := ink
						if i < len([]rune(mark)) {
							want = urgent
						}
						if c.bg != back || c.fg != want || c.reversed || c.bold != (mark == selected) {
							t.Fatalf("%v w=%d %s selected %q: cell %d = %+v, want fg %s bg %s", profile, w, mark, selected, i, c, want, back)
						}
					}
				}
			}
			for _, other := range []string{"▶ ", "Untouched"} {
				for _, c := range paneLine(t, m, other) {
					if c.bg != "" {
						t.Fatalf("%v w=%d %q has a background: %+v", profile, w, other, c)
					}
				}
			}
		}
	}
}

// The ! on a ready line is dark red on the yellow; a line that is no longer
// ready loses the yellow.
func TestReadyLineBadMarkAndGone(t *testing.T) {
	was := lipgloss.ColorProfile()
	defer lipgloss.SetColorProfile(was)
	lipgloss.SetColorProfile(termenv.TrueColor)
	pal := palettes[termenv.TrueColor]
	m := readyBoard(t, 120)
	i := slices.IndexFunc(m.rows, func(r ovRow) bool { return r.rank == 1 })
	m.rows[i].bad = "!"
	m.rows[i].lines = []string{"▶1! #3317 Close staging checks"}
	red, _ := colourCodes(pal.red, pal.bg)
	m.cur = -1
	if line := paneLine(t, m, "▶1!"); line[2].r != '!' || line[2].fg != red || line[2].bg == "" || line[3].bg == "" {
		t.Errorf("! = %+v", line[:4])
	}
	// Too narrow for the mark, the line is still on yellow, nothing twice.
	if c := cells(readyLine(m.rows[i], m.rows[i].lines[0], 2, false)); len(c) != 2 || c[1].r != '…' || c[1].bg == "" {
		t.Errorf("two cells = %+v", c)
	}
	decide(t, m, `{"action":"Sign in","issue":3317,"tab":"nowhere"}`)
	for _, c := range paneLine(t, m, "Close staging") {
		if c.bg != "" {
			t.Fatalf("a line no longer ready has a background: %+v", c)
		}
	}
}

// n goes to the next ready line down the screen and round, from any line,
// scrolling there; enter goes to its tab.
func TestNWalksReadyLines(t *testing.T) {
	m, h := boardWaitTest(t, 160)
	m.Update(tea.WindowSizeMsg{Width: 160, Height: 8})
	key(t, m, "G")
	at := func() string {
		r, _ := m.selected()
		return strings.Fields(ansi.Strip(r.lines[0]))[0]
	}
	for _, want := range []string{"▶3", "▶4", "▶1", "▶2", "▶3"} {
		key(t, m, "n")
		if got := at(); got != want {
			t.Fatalf("n selected %s, want %s", got, want)
		}
		if v := ansi.Strip(m.View()); !strings.Contains(v, "│"+want) {
			t.Errorf("%s is out of view:\n%s", want, v)
		}
	}
	selectRow(t, m, "Unknown urgency")
	key(t, m, "n")
	if got := at(); got != "▶1" {
		t.Errorf("from a dimmed ▶: %s", got)
	}
	if s := screenText(m); !strings.Contains(s, "n waiting") {
		t.Errorf("no hint for n:\n%s", s)
	}
	key(t, m, "n")
	key(t, m, "enter")
	if !h.has("tab focus w:t2") {
		t.Errorf("enter did not go to the tab: %v", h.calls)
	}

	// An item shown a second time is not visited again in the round.
	first := slices.IndexFunc(m.rows, func(r ovRow) bool { return r.rank == 3 })
	m.rows = append(m.rows, m.rows[first])
	var round []string
	key(t, m, "g")
	for range 5 {
		key(t, m, "n")
		round = append(round, at())
	}
	if got := strings.Join(round, " "); got != "▶4 ▶1 ▶2 ▶3 ▶4" {
		t.Errorf("round = %s", got)
	}
}

// With nothing ready n leaves the cursor and says so; in the input field and a
// yes/no dialog it keeps its meaning.
func TestNWithNothingReadyAndElsewhere(t *testing.T) {
	m := readyBoard(t, 160)
	selectRow(t, m, "Untouched")
	key(t, m, "w")
	cur := m.cur
	key(t, m, "n")
	if m.field.input.Value() != "n" || m.cur != cur {
		t.Errorf("n in the field: %q", m.field.input.Value())
	}
	key(t, m, "esc")
	m.ask(confirmAct{prompt: "sure?"})
	key(t, m, "n")
	if confirming(m) || m.cur != cur || m.status != "cancelled" {
		t.Errorf("n in a confirm: %q", m.status)
	}
	m.compose("box", func(string) tea.Cmd { return nil })
	box := m.modal.(*composeModal)
	key(t, m, "n")
	if box.area.Value() != "n" || m.cur != cur {
		t.Errorf("n in a box: %q", box.area.Value())
	}
	m.modal = nil

	decide(t, m, `{"action":"later","issue":3317,"tab":"nowhere"}`)
	for i := range m.rows {
		m.rows[i].rank = 0
	}
	selectRow(t, m, "Untouched")
	cur = m.cur
	key(t, m, "n")
	if m.cur != cur || m.status != "nothing waits on you" {
		t.Errorf("cur %d -> %d, status %q", cur, m.cur, m.status)
	}
	if s := screenText(m); strings.Contains(s, "n waiting") {
		t.Errorf("a hint for n with nothing ready:\n%s", s)
	}
}
