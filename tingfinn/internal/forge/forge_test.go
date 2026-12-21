package forge

import (
	"reflect"
	"testing"
)

// The board's levels are GitHub's Priority options, top first.
func TestLevels(t *testing.T) {
	if want := []string{"Urgent", "High", "Medium", "Low"}; !reflect.DeepEqual(Levels, want) {
		t.Errorf("Levels = %v, want %v", Levels, want)
	}
	if !IsLevel("High") || IsLevel("high") || IsLevel("") {
		t.Error("IsLevel")
	}
}
