package dash

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/daveHylde/Pibbi/tingfinn/internal/nilsson"
	"github.com/daveHylde/Pibbi/tingfinn/internal/train"
)

// The board says since when and why no train runs: from status.json (its hours,
// died, the machine restarted, stopped) and from its own supervisor (refused,
// cannot start, when it tries next). A running train has no reason.
func TestSaysSinceWhenAndWhyTheTrainIsDown(t *testing.T) {
	m, _, _ := overviewTest(t)
	now := time.Now().Truncate(time.Second)
	m.now = func() time.Time { return now }
	// Not the machine's own: a CI runner booted less than a minute ago.
	boot := now.Add(-time.Hour)
	bootTime := nilsson.BootTime
	nilsson.BootTime = func() time.Time { return boot }
	defer func() { nilsson.BootTime = bootTime }()
	lock := filepath.Join(filepath.Dir(m.ov.trainPath), "lock")
	f, err := os.Create(lock)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	status := func(running bool, updated, stops time.Time) {
		t.Helper()
		s := fmt.Sprintf(`{"version":1,"repo":"o/r","updated_at":%q,"stops_at":%q,"running":%v,"pid":%d,"queue":[]}`,
			updated.UTC().Format(time.RFC3339), stops.UTC().Format(time.RFC3339), running, os.Getpid())
		if err := os.WriteFile(m.ov.trainPath, []byte(s), 0o644); err != nil {
			t.Fatal(err)
		}
		m.ovFiles(true)
		m.ovRebuild()
	}
	shows := func(what string, want ...string) {
		t.Helper()
		screen, snap := screenText(m), m.Snapshot()
		for _, w := range want {
			if !strings.Contains(screen, w) {
				t.Errorf("%s: screen lacks %q:\n%s", what, w, screen)
			}
			if !strings.Contains(snap, w) {
				t.Errorf("%s: snapshot lacks %q:\n%s", what, w, snap)
			}
		}
	}
	later := now.Add(time.Hour)

	status(false, now, now)
	shows("hours", "down since "+m.clock(now)+": its hours ran out")
	status(true, now, later)
	shows("killed, its pid another process's", "down since "+m.clock(now)+": it died")
	old := time.Date(2000, 1, 2, 3, 4, 0, 0, time.Local)
	status(true, old, later)
	shows("rebooted", "down since 2 Jan 03:04: the machine restarted")
	// Its first start after a reboot runs nothing: the cause stays.
	m.Update(TrainDown(train.Down{Why: "it refused to start", NoRun: true, Since: now, Next: now.Add(5 * time.Minute)}))
	shows("refused after a reboot", "down since 2 Jan 03:04: the machine restarted; it refused to start", "next try "+m.clock(now.Add(5*time.Minute)))
	status(false, now.Add(-time.Minute), later)
	shows("refused after a stop", "down since "+m.clock(now.Add(-time.Minute))+": it refused to start")
	m.Update(TrainDown(train.Down{}))
	status(false, boot.Add(-time.Minute), later)
	shows("stopped by the shutdown", "down since "+m.clock(boot.Add(-time.Minute))+": the machine restarted")
	status(false, now, later)
	shows("stopped", "down since "+m.clock(now)+": it was stopped")

	since := now.Add(time.Minute)
	m.Update(TrainDown(train.Down{Why: "it refused to start", Since: since, Next: since.Add(5 * time.Minute)}))
	shows("refused", "down since "+m.clock(since)+": it refused to start", "next try "+m.clock(since.Add(5*time.Minute)))
	if err := os.Remove(m.ov.trainPath); err != nil {
		t.Fatal(err)
	}
	m.ovFiles(true)
	m.ovRebuild()
	shows("refused, never ran", "down since "+m.clock(since)+": it refused to start")
	if s := screenText(m); !strings.Contains(s, "■ train stopped") {
		t.Errorf("a train that never ran is not marked stopped:\n%s", s)
	}

	// Another train ran after the supervisor's failures began: its file says why.
	status(false, since.Add(time.Minute), since.Add(time.Minute))
	shows("another ran since", "its hours ran out")

	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX); err != nil {
		t.Fatal(err)
	}
	status(true, now, later)
	if s := screenText(m) + m.Snapshot(); strings.Contains(s, "down since") || strings.Contains(s, "next try") {
		t.Errorf("a running train has a reason:\n%s", s)
	}
}
