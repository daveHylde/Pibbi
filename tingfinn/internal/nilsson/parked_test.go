package nilsson

import "testing"

func TestParkedSessionMatchesNameAndMachine(t *testing.T) {
	d := Doc{Parked: []Parked{{Name: "spec7-owner", Machine: "laptop", Reason: "later"}}}
	if p, ok := d.ParkedSession("laptop", "Spec7-Owner"); !ok || p.Reason != "later" {
		t.Errorf("on its machine: %+v %t", p, ok)
	}
	if _, ok := d.ParkedSession("", "spec7-owner"); ok {
		t.Error("parked on another machine")
	}
}
