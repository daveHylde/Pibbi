package nilsson

import "testing"

func TestATabIsTheUsersByWhateverNamesIt(t *testing.T) {
	tab := Tab{ID: "w:t2", Label: "notes", Agents: []string{"pi-7"}}
	for _, name := range []string{"w:t2", "Notes", "PI-7"} {
		if !(Doc{Yours: []string{"other", name}}).IsYours(tab) {
			t.Errorf("%q does not name it", name)
		}
	}
	if (Doc{Yours: []string{"w:t20"}}).IsYours(tab) {
		t.Error("another tab's id names it")
	}
}
