package dash

import (
	"encoding/json"
	"errors"
	"os"
	"slices"
)

// The gone file, beside the decisions file, keeps which Waiting on you items'
// disappeared tabs herr-nilsson has been told of, so each disappearance is told
// once, also across a board restart.

type goneFile struct {
	Version int      `json:"version"`
	Items   []string `json:"items"`
}

func (m *Model) loadGone() {
	if m.watch.gone != nil {
		return
	}
	m.watch.gone = map[string]bool{}
	p := sidePath(m.ov.decisions, ".gone.json")
	if p == "" {
		return
	}
	var f goneFile
	b, err := os.ReadFile(p)
	if err == nil {
		err = json.Unmarshal(b, &f)
	}
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		m.setStatus("gone file: "+oneLine(err.Error()), true) // told again at worst
	}
	for _, k := range f.Items {
		m.watch.gone[k] = true
	}
}

// setGone records or forgets that key's gone tab was told, and saves a change.
func (m *Model) setGone(key string, told bool) {
	if m.watch.gone[key] == told {
		return
	}
	if told {
		m.watch.gone[key] = true
	} else {
		delete(m.watch.gone, key)
	}
	p := sidePath(m.ov.decisions, ".gone.json")
	if p == "" {
		return
	}
	f := goneFile{Version: 1, Items: []string{}}
	for k := range m.watch.gone {
		f.Items = append(f.Items, k)
	}
	slices.Sort(f.Items)
	b, _ := json.Marshal(f) // strings only
	err := os.WriteFile(p+".tmp", b, 0o600)
	if err == nil {
		err = os.Rename(p+".tmp", p)
	}
	if err != nil {
		m.setStatus("gone file: "+oneLine(err.Error()), true)
	}
}
