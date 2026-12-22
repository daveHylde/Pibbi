package sessions

import (
	"fmt"
	"os"
	"regexp"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestTheExtractIsShortAndMaskedBeforeItIsCut(t *testing.T) {
	var lines []string
	for i := range 20 {
		lines = append(lines, piSay(i, fmt.Sprintf("step %d", i)))
	}
	token := "ghp_" + strings.Repeat("A", 40)
	lines = append(lines,
		piUser(20, "run it with password=hunter2 please"),
		// The token straddles the cut: cut first, half of it would not be known for one.
		piCall(21, "a", "echo "+strings.Repeat("x", noteChars-20)+" "+token+" end", ""),
		piResult(22, "a", strings.Repeat("y", 2*noteChars)+" Authorization: Bearer abc.def\nthe last line", true))
	l := read(Log{}, lines...)

	if len(l.Recent) != maxNotes {
		t.Fatalf("%d notes, want %d", len(l.Recent), maxNotes)
	}
	var all []string
	for _, n := range l.Recent {
		if c := utf8.RuneCountInString(n.Text); c > noteChars+10 || strings.Contains(n.Text, "\n") {
			t.Errorf("a note of %d characters: %q", c, n.Text)
		}
		all = append(all, n.Text)
	}
	got := strings.Join(all, "\n")
	for _, secret := range []string{"hunter2", "abc.def", "ghp_A"} {
		if strings.Contains(got, secret) {
			t.Errorf("%q is in the extract: %s", secret, got)
		}
	}
	for _, want := range []string{"got: run it with password=*** please", "call: bash: echo", "failed: …", "Bearer *** the last line"} {
		if !strings.Contains(got, want) {
			t.Errorf("the extract lacks %q: %s", want, got)
		}
	}
	// A clone shares nothing with it.
	c := l.clone()
	c.Recent[0].Text = "changed"
	if l.Recent[0].Text == "changed" {
		t.Error("the clone shares the notes")
	}
}

func TestTheMasksAreTheUsageStatisticsOnes(t *testing.T) {
	b, err := os.ReadFile("../../../extensions/usage-stats.ts")
	if err != nil {
		t.Fatal(err)
	}
	block := regexp.MustCompile(`(?s)const SECRET_MASKS[^=]*= \[\n(.*?)\n\];`).FindSubmatch(b)
	if block == nil {
		t.Fatal("no SECRET_MASKS in extensions/usage-stats.ts")
	}
	entry := regexp.MustCompile(`^\s*\[/(.*)/([a-z]*), "(.*)"\],$`)
	var want []secretMask
	for _, line := range strings.Split(string(block[1]), "\n") {
		m := entry.FindStringSubmatch(line)
		if m == nil {
			t.Fatalf("cannot read the mask %q", line)
		}
		want = append(want, secretMask{m[1], m[2], m[3]})
	}
	if fmt.Sprintf("%q", secretMasks) != fmt.Sprintf("%q", want) {
		t.Errorf("the masks differ from usage-stats.ts:\n%q\nwant\n%q", secretMasks, want)
	}
	for in, out := range map[string]string{
		"curl -H 'bearer abc' //u:pw@host":             "curl -H 'Bearer ***' //u:***@host",
		"API_KEY=\"a b\" mysql -ppw --password  'x y'": "API_KEY=*** mysql -p*** --password  ***",
		"sk-abc123":                       "sk-***",
		`{"a":"X_KEY=abc","token":"q r"}`: `{"a":"X_KEY=***","token":***}`,
		`{"accessToken": "a\"b c"} {\"secret\": \"d e\"}`: `{"accessToken": ***} {\"secret\": ***}`,
		`token: Bearer abc, api_key: ghp_x jo@example.no`: `token: *** api_key: *** <address>`,
		`grep 'key:' f; DB_PASSWORD='hunter2' run`:        `grep 'key:' f; DB_PASSWORD=*** run`,
		"password: |-\n  hunter2\nuser: x":                "password: ***\n  ***\nuser: x",
	} {
		if got := Mask(in); got != out {
			t.Errorf("Mask(%q) = %q, want %q", in, got, out)
		}
	}
}
