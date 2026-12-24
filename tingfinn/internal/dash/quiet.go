package dash

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// quietSetting reads pibbi.quietHours ("23:00-08:00") from pi's settings file in
// dir: start and end as minutes after midnight. Not set, or no file: set is false.
func quietSetting(dir string) (start, end int, set bool, err error) {
	var s struct {
		Pibbi struct {
			QuietHours *string `json:"quietHours"`
		} `json:"pibbi"`
	}
	b, err := os.ReadFile(filepath.Join(dir, "settings.json"))
	if errors.Is(err, os.ErrNotExist) {
		return 0, 0, false, nil
	}
	if err == nil {
		err = json.Unmarshal(b, &s)
	}
	if err != nil || s.Pibbi.QuietHours == nil {
		return 0, 0, false, err
	}
	from, to, _ := strings.Cut(*s.Pibbi.QuietHours, "-")
	a, errA := time.Parse("15:04", from)
	z, errZ := time.Parse("15:04", to)
	if errA != nil || errZ != nil || a.Equal(z) {
		return 0, 0, false, fmt.Errorf(`want "HH:MM-HH:MM" with two different times, got %q`, *s.Pibbi.QuietHours)
	}
	return a.Hour()*60 + a.Minute(), z.Hour()*60 + z.Minute(), true, nil
}

// quietHours is the check every notification goes through, in the machine's
// local time: whether quiet hours hold it now (all but a production incident's), and else when quiet hours last ended
// (zero: none are set). A setting that cannot be read holds nothing and stays on
// the status line, which other errors and a running action keep.
func (m *Model) quietHours(now time.Time) (held bool, ended time.Time) {
	start, end, set, err := quietSetting(agentDir())
	msg := ""
	if err != nil {
		msg = "pibbi.quietHours, pings not held: " + oneLine(err.Error())
	}
	if m.status == m.pings.quietErr && msg != m.pings.quietErr {
		m.setStatus("", false)
	}
	if msg != "" && !m.statusErr && m.busy == 0 {
		m.setStatus(msg, true)
	}
	m.pings.quietErr = msg
	if !set {
		return false, time.Time{}
	}
	now = now.Local()
	at := now.Hour()*60 + now.Minute()
	if start < end && at >= start && at < end || start > end && (at >= start || at < end) {
		return true, time.Time{}
	}
	y, mo, d := now.Date()
	if at < end {
		d--
	}
	return false, time.Date(y, mo, d, end/60, end%60, 0, 0, now.Location())
}
