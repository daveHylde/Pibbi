package dash

import (
	"fmt"
	"strings"

	"github.com/charmbracelet/lipgloss"
	"github.com/charmbracelet/x/ansi"

	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
)

// The screen's own layout, apart from the snapshot's Markdown: a stats
// dashboard at the top (slots, GitHub Actions, the pull requests),
// then the Priority board's and Off board's lines in columns.

const (
	cardMin = 22 // narrowest card; fewer columns below this
	cardGap = 3
)

var cardGapSt = lipgloss.NewStyle().Faint(true)

// dashRows adds the dashboard: the slots and actions cards, with the pull
// requests in a wide column to their right, or below them on a narrow pane.
func (m *Model) dashRows(b *ovBuilder, ps *prSet, act []actLine) {
	var cards [][]string
	if c := m.slotsCard(); c != nil {
		if pct := m.tmp.pct(); pct >= tmpWarn {
			c = append(c, tmpLine(pct))
		}
		cards = append(cards, c)
	}
	cards = append(cards, m.actionsCard())
	if left := clamp(b.w*3/10, cardMin, pullsLeftMax); b.w-left-cardGap >= pullsMin {
		var stack []string
		for i, c := range cards {
			if i > 0 {
				stack = append(stack, "")
			}
			stack = append(stack, c...)
		}
		m.pullsBeside(b, stack, left, ps, act)
		return
	}
	b.rows = append(b.rows, ovRow{key: "dash", lines: append(layoutCards(cards, b.w), "")})
	b.rows = append(b.rows, m.pullRows(b.w, ps, act)...)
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
	return fmt.Sprintf("%-7s", label) + bar(frac, 7, st) + " " + st.Render(value)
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

// plural is n and noun, with an s unless n is 1.
func plural(n int, noun string) string {
	if n == 1 {
		return "1 " + noun
	}
	return fmt.Sprintf("%d %ss", n, noun)
}
