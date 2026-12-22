package dash

import (
	"os"
	"strings"
	"testing"
)

func TestParkedAddAndDrop(t *testing.T) {
	b := newBoard(t, cmdHerdr{})
	b.ok("parked", "add", "--name", "spec7-owner", "--reason", "fewer sessions; waits for Monday")
	b.ok("parked", "add", "--name", "spec7-owner", "--machine", "laptop", "--reason", "the other one")
	b.ok("parked", "add", "--name", "Spec7-Owner", "--reason", "waits for #12")
	got := b.doc().Parked
	if len(got) != 2 || got[1].Reason != "waits for #12" || got[1].Machine != "" || got[0].Machine != "laptop" || !got[1].Since.Equal(cmdNow) {
		t.Fatalf("parked = %+v", got)
	}
	b.refused("needs --name", "parked", "add", "--reason", "x")
	b.refused("needs --reason", "parked", "add", "--name", "grill-x", "--reason", " ")
	b.refused("needs --name", "parked", "drop")
	b.refused("no item on parked matches", "parked", "drop", "--name", "grill-x")
	// Another command keeps the field, as an older tingfinn does with any it does not know.
	b.ok("set", "--goal", "ship it")
	b.ok("parked", "drop", "--name", "spec7-owner")
	if got := b.doc().Parked; len(got) != 1 || got[0].Machine != "laptop" {
		t.Fatalf("after drop: %+v", got)
	}
	b.ok("parked", "drop", "--name", "spec7-owner", "--machine", "laptop")
	if raw, err := os.ReadFile(b.path); err != nil || !strings.Contains(string(raw), `"parked": []`) {
		t.Fatalf("file: %v %s", err, raw)
	}
}
