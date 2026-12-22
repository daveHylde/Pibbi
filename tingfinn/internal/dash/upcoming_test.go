package dash

import (
	"strings"
	"testing"

	"github.com/charmbracelet/lipgloss"
	"github.com/charmbracelet/x/ansi"
	"github.com/muesli/termenv"

	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
)

// treeDoc has an upcoming item under each kind of parent: a waiting row, a
// kid, a plan step and another upcoming item; items whose after is on none of
// them, missing or themselves; user slots; text-only items; a ticket listed
// twice; and two items waiting on each other.
func treeDoc() *nilsson.Doc {
	after := func(n int, on string) []nilsson.After { return []nilsson.After{{Issue: n, On: on}} }
	return &nilsson.Doc{
		Waiting: []nilsson.Waiting{{Tab: "spec3068-owner", What: "#3068 sops re-encrypt", PR: 3169}, {Tab: "t3300", What: "approve the mail schema"}},
		Kids: []nilsson.Kid{{Name: "spec2909-owner", Issue: 2909, Title: "Identity Flux", State: "working", PR: 3200},
			{Name: "spec3300-owner", Tab: "t3300", Issue: 3300, Title: "Mail", State: "blocked"}},
		Plan: []nilsson.Plan{{Item: "first"}, {Item: "Egress NetPol (#3158)"}},
		Upcoming: []nilsson.Upcoming{
			{Issue: 3174, Short: "Gitea apply", Lane: "linode root", After: after(3068, "apply")},
			{Issue: 3117, Short: "KC admin apply", Lane: "linode root", After: after(3174, "apply")},
			{Issue: 3151, Also: []int{3152, 3154}, Short: "Firewall + ACL", Lane: "linode root", After: after(3117, "apply")},
			{Issue: 2971, What: "KC clients in Tofu", After: after(3068, "merge")},
			{Issue: 3023, Short: "Rotate Meili/Redis", After: after(2971, "merge"), Gate: "your window"},
			{Issue: 3157, Short: "KC NetworkPolicy", After: after(2909, "")},
			{Issue: 3156, Short: "Default-deny", After: after(3158, "merge")},
			{Issue: 9999, Short: "Orphan", After: []nilsson.After{{Issue: 4242, On: "merge"}, {Issue: 3068, On: "apply"}}},
			{Issue: 3125, Also: []int{3124}, Short: "cert-manager, Traefik", Gate: "your prod window"},
			{What: "#2869 One rotation path", WaitsFor: "secrets tickets"},
			{Issue: 1, Short: "A", After: after(2, "merge")},
			{Issue: 2, Short: "B", After: after(1, "merge")},
			{Issue: 3301, What: "#3300 Mail follow-up", After: after(3300, "merge")},
			{Issue: 3105, Short: "legacy_login", Gate: "a 0-session day", After: []nilsson.After{{On: "merge"}, {Issue: 4243}}},
			{Issue: 7, Short: "Self", After: after(7, "merge")},
			{Issue: 3174, Short: "Gitea again", After: []nilsson.After{{Issue: 3068, On: "merge"}, {Issue: 2971, On: "merge"}}},
			{Issue: 2987, What: "#2987 #2871 SOPS per namespace"},
		},
	}
}

// Upcoming draws the items with an after as trees under what they wait on,
// found by issue among the waiting rows, kids, plan steps and other upcoming
// items, each root's PR in its column; then the plan steps not in the tree;
// then the user slots (a gate, no after); then the rest as the compact list.
func TestUpcomingTree(t *testing.T) {
	b := &ovBuilder{w: 90}
	b.upcomingRows(treeDoc(), nil)
	var got []string
	for _, r := range b.rows {
		if len(r.lines) != 1 {
			t.Fatalf("row %q wraps: %q", r.key, r.lines)
		}
		got = append(got, strings.TrimRight(ansi.Strip(r.lines[0]), " "))
	}
	want := []string{
		"Upcoming · 18                     PR     ▶ with you  ○ planned/elsewhere  ◷ your slot",
		"▶ #3068 sops re-encrypt           #3169  with you now",
		"├─ #3174 Gitea apply                     on apply · linode root",
		"│  └─ #3117 KC admin apply               on apply",
		"│     └─ #3151 Firewall + ACL            on apply · +#3152 #3154",
		"├─ #2971 KC clients in Tofu              on merge",
		"│  └─ #3023 Rotate Meili/Redis           on merge + your window",
		"└─ #3174 Gitea again                     on merge · after #2971 merge",
		"○ #2909 Identity Flux             #3200  working",
		"└─ #3157 KC NetworkPolicy",
		"○ #3158 Egress NetPol                    plan step 2",
		"└─ #3156 Default-deny                    on merge",
		"▶ #3300 approve the mail schema          with you now",
		"└─ #3301 Mail follow-up                  on merge",
		"○ first                                  plan step 1",
		"◷ #3125 cert-manager, Traefik            your prod window · +#3124",
		"◷ #3105 legacy_login                     a 0-session day · after #4243",
		"· #9999 Orphan                           ← #4242 merge, #3068 apply",
		"· #2869 One rotation path                ← secrets tickets",
		"· #7 Self                                ← #7 merge",
		"· #2987 #2871 SOPS per namespace",
		"· #1 A                                   on merge",
		"└─ #2 B                                  on merge",
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Errorf("upcoming =\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
	issues := map[int]bool{}
	for _, r := range b.rows[1:] {
		if !r.sel {
			t.Errorf("row %q not selectable", r.key)
		}
		issues[r.issue] = true
	}
	for _, n := range []int{3068, 3174, 2909, 3158, 9999, 3125, 3105, 2869, 7, 2987, 1, 2, 3300, 3301} {
		if !issues[n] {
			t.Errorf("no row opens #%d", n)
		}
	}

	old := lipgloss.ColorProfile()
	defer lipgloss.SetColorProfile(old)
	lipgloss.SetColorProfile(termenv.ANSI)
	b = &ovBuilder{w: 90}
	b.upcomingRows(treeDoc(), nil)
	l := b.rows[2].lines[0]
	for _, part := range []string{dim.Render("├─ "), titleSt.Render("#3174"), bold.Render("Gitea apply"), dim.Render("on apply · linode root")} {
		if !strings.Contains(l, part) {
			t.Errorf("line %q lacks %q", l, part)
		}
	}
}

// The plan commands name another repo's step by its number; the board never draws that number as this repo's.
func TestPlanStepOfAnotherRepo(t *testing.T) {
	p := nilsson.Plan{Item: "Stale lock (#430 in o/tools)"}
	if planIssue(p) != 430 || boardIssue(p) != 0 {
		t.Errorf("planIssue = %d, boardIssue = %d, want 430 and 0", planIssue(p), boardIssue(p))
	}
}

func TestPlanIssueIsTheLastParenthesisedRef(t *testing.T) {
	for item, want := range map[string]int{
		"Egress NetPol (#3158)":                               3158,
		"Finish #11 after the cutover (#10) (#12)":            12,
		"Search the archive by date (#14, parallel with #12)": 14,
		"Follow-up to #9 without its own number":              0,
	} {
		if got := planIssue(nilsson.Plan{Item: item}); got != want {
			t.Errorf("planIssue(%q) = %d, want %d", item, got, want)
		}
	}
}
