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
