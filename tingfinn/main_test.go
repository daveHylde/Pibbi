package main

import (
	"path/filepath"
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

// Without --slots the board runs the slots.ts of the Pibbi it was built from.
func TestSlotsScriptDefaultsToTheBuildsPibbi(t *testing.T) {
	want, err := filepath.Abs("../scripts/slots.ts")
	if got := defaultSlots(); err != nil || got != want {
		t.Errorf("defaultSlots() = %q, want %q (%v)", got, want, err)
	}
}
