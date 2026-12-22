package main

import (
	"slices"
	"testing"
)

// The dispatcher adds issues to the board tingfinn shows: the same --project.
func TestDispatchArgsCarryTheShownProject(t *testing.T) {
	base := []string{"--decisions", "d", "--sessions", "s"}
	if got := dispatchArgs("d", "s", 0); !slices.Equal(got, base) {
		t.Errorf("no --project: %v", got)
	}
	if got := dispatchArgs("d", "s", 7); !slices.Equal(got, append(base, "--project", "7")) {
		t.Errorf("--project 7: %v", got)
	}
}

func TestSlotsScriptDefaultsBesideCapacity(t *testing.T) {
	for _, c := range []struct{ slots, capacity, want string }{
		{"", "", ""},
		{"/x/slots.ts", "/p/skills/pibbi/herr-nilsson/capacity.sh", "/x/slots.ts"},
		{"", "/p/skills/pibbi/herr-nilsson/capacity.sh", "/p/scripts/slots.ts"},
	} {
		if got := slotsScript(c.slots, c.capacity); got != c.want {
			t.Errorf("slotsScript(%q, %q) = %q, want %q", c.slots, c.capacity, got, c.want)
		}
	}
}
