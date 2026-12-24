package nilsson

import (
	"bufio"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"syscall"
	"testing"
	"time"
)

func write(t *testing.T, name, body string) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), name)
	if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestLoadBoard(t *testing.T) {
	dec := write(t, "o_r.decisions.json", `{"version":1,"repo":"o/r","goal":"g","merge_mode":{"mode":"all"},"plan":[{"item":"p"}],"adopted":[{"name":"a","pr":9}],"yours":["notes"],
"upcoming":[{"issue":3151,"also":[3152,3154],"short":"Firewall + ACL","what":"Firewall and ACL apply","waits_for":"#3117 apply","after":[{"issue":3117,"on":"apply"}],"gate":"your window","lane":"linode root"}]}`)
	ses := write(t, "o_r.sessions.json", `{"version":1,"kids":[{"name":"k","issue":3,"tab":"k-tab","inbox":"k"}],"owners":{"8":"k"}}`)
	d, err := LoadBoard(dec, ses)
	if err != nil || d.Goal != "g" || d.Repo != "o/r" || d.MergeMode.Mode != "all" || d.Owners[8] != "k" {
		t.Fatalf("LoadBoard = %+v, %v", d, err)
	}
	up := []Upcoming{{Issue: 3151, Also: []int{3152, 3154}, Short: "Firewall + ACL", What: "Firewall and ACL apply", WaitsFor: "#3117 apply",
		After: []After{{Issue: 3117, On: "apply"}}, Gate: "your window", Lane: "linode root"}}
	if !reflect.DeepEqual(d.Yours, []string{"notes"}) {
		t.Fatalf("yours = %q", d.Yours)
	}
	if !reflect.DeepEqual(d.Upcoming, up) {
		t.Fatalf("upcoming = %+v, want %+v", d.Upcoming, up)
	}
	want := []Kid{{Name: "k", Issue: 3, Tab: "k-tab", Inbox: "k"}, {Name: "a", PR: 9, Adopted: true}}
	if !reflect.DeepEqual(d.Kids, want) {
		t.Fatalf("kids = %+v, want %+v", d.Kids, want)
	}
	// A missing file reads as empty.
	none := filepath.Join(t.TempDir(), "none.json")
	if d, err := LoadBoard(none, ses); err != nil || len(d.Kids) != 1 || d.MergeMode.Mode != "" {
		t.Fatalf("no decisions file: %+v, %v", d, err)
	}
	if d, err := LoadBoard(dec, none); err != nil || len(d.Kids) != 1 || !d.Kids[0].Adopted {
		t.Fatalf("no sessions file: %+v, %v", d, err)
	}
	if d, err := LoadBoard("", ""); err != nil || len(d.Kids) != 0 {
		t.Fatalf("no files: %+v, %v", d, err)
	}
	_, err = LoadBoard(write(t, "v2.json", `{"version":2}`), ses)
	if err == nil || !strings.Contains(err.Error(), "v2.json: schema version 2") {
		t.Fatalf("wrong version err = %v", err)
	}
	if _, err := LoadBoard(t.TempDir(), ses); err == nil {
		t.Fatal("a directory read as a board file")
	}
	_, err = LoadBoard(dec, write(t, "bad.json", `{`))
	if err == nil || !strings.Contains(err.Error(), "bad.json") {
		t.Fatalf("bad JSON err = %v", err)
	}
}

// Another repo's issue and PR numbers name nothing on this repo's board.
func TestLoadBoardDropsAnotherReposNumbers(t *testing.T) {
	ses := write(t, "o_r.sessions.json", `{"version":1,"kids":[{"name":"k","repo":"o/tools","issue":3,"pr":4,"title":"Stale lock"}]}`)
	d, err := LoadBoard("", ses)
	want := []Kid{{Name: "k", Repo: "o/tools", Title: "Stale lock"}}
	if err != nil || !reflect.DeepEqual(d.Kids, want) {
		t.Fatalf("kids = %+v, %v, want %+v", d.Kids, err, want)
	}
}

func TestLoadTrain(t *testing.T) {
	if _, ok, err := LoadTrain(filepath.Join(t.TempDir(), "none.json")); ok || err != nil {
		t.Fatalf("missing file: ok=%v err=%v", ok, err)
	}
	live := write(t, "live.json", fmt.Sprintf(`{"version":1,"running":true,"pid":%d,"queue":[{"pr":7,"ci":"running"}],"next":7}`, os.Getpid()))
	tr, ok, err := LoadTrain(live)
	if err != nil || !ok || !tr.Running || tr.Next != 7 || tr.Queue[0].CI != "running" {
		t.Fatalf("live train = %+v ok=%v err=%v", tr, ok, err)
	}
	c := exec.Command("true")
	if err := c.Run(); err != nil {
		t.Fatal(err)
	}
	dead := write(t, "dead.json", fmt.Sprintf(`{"version":1,"running":true,"pid":%d}`, c.Process.Pid))
	if tr, _, _ := LoadTrain(dead); tr.Running {
		t.Fatal("train with a dead pid reports running")
	}
	if _, _, err := LoadTrain(write(t, "v2.json", `{"version":2}`)); err == nil || !strings.Contains(err.Error(), "schema version 2") {
		t.Fatalf("wrong train version err = %v", err)
	}
}

func TestLoadTrainLock(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "status.json")
	// The file claims a stopped train with a live pid: the lock decides.
	if err := os.WriteFile(path, []byte(fmt.Sprintf(`{"version":1,"running":false,"pid":%d}`, os.Getpid())), 0o644); err != nil {
		t.Fatal(err)
	}
	lock, err := os.Create(filepath.Join(dir, "lock"))
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Close()
	if tr, _, _ := LoadTrain(path); tr.Running {
		t.Fatal("free lock reports running")
	}
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		t.Fatal(err)
	}
	if tr, _, _ := LoadTrain(path); !tr.Running {
		t.Fatal("held lock reports stopped")
	}
	// A killed train or a reboot leaves the file saying running, and its pid may
	// be another process's by now: down, and known to have gone without a word.
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_UN); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(fmt.Sprintf(`{"version":1,"running":true,"pid":%d}`, os.Getpid())), 0o644); err != nil {
		t.Fatal(err)
	}
	if tr, _, _ := LoadTrain(path); tr.Running || !tr.Left {
		t.Fatalf("running = %v, left = %v after its train went", tr.Running, tr.Left)
	}
}

// On btrfs /proc/locks carries the superblock's device, not stat's: the
// inode decides, and the holder's open files confirm the path.
func TestFlockOnMatchesInodeAcrossDevices(t *testing.T) {
	path := filepath.Join(t.TempDir(), "lock")
	lock, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Close()
	var st syscall.Stat_t
	if err := syscall.Stat(path, &st); err != nil {
		t.Fatal(err)
	}
	line := func(pid int) string {
		return fmt.Sprintf("1: FLOCK  ADVISORY  WRITE %d 00:1f:%d 0 EOF\n", pid, st.Ino)
	}
	if !flockOn(line(os.Getpid()), path, st.Ino) {
		t.Fatal("holder with the file open, other device: not held")
	}
	if flockOn(line(os.Getpid()), path+".other", st.Ino) {
		t.Fatal("no process has the file open: held")
	}
	// The holder's pid reused by a process without the file: another process (this one) still has it open.
	other := exec.Command("sleep", "5")
	if err := other.Start(); err != nil {
		t.Fatal(err)
	}
	defer other.Process.Kill()
	if !flockOn(line(other.Process.Pid), path, st.Ino) {
		t.Fatal("reused holder pid while the lock file is open: not held")
	}
	if !flockOn(line(0x7ffffff0), path, st.Ino) {
		t.Fatal("holder gone (flock(1) on an inherited fd): not held")
	}
	if flockOn(fmt.Sprintf("1: POSIX  ADVISORY  WRITE %d 00:1f:%d 0 EOF\n", os.Getpid(), st.Ino), path, st.Ino) {
		t.Fatal("POSIX lock counted as the train's flock")
	}
}

// The train's own way: flock(1) takes the lock on the shell's fd 9 and exits,
// so /proc/locks names a gone pid while the shell holds the lock.
func TestLoadTrainLockOnInheritedFd(t *testing.T) {
	if _, err := exec.LookPath("flock"); err != nil {
		t.Skip("no flock(1)")
	}
	dir := t.TempDir()
	path := filepath.Join(dir, "status.json")
	if err := os.WriteFile(path, []byte(`{"version":1,"running":false}`), 0o644); err != nil {
		t.Fatal(err)
	}
	sh := exec.Command("bash", "-c", `exec 9>"$1"; flock -n 9 && echo locked && sleep 5`, "_", filepath.Join(dir, "lock"))
	out, err := sh.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := sh.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { sh.Process.Kill(); sh.Wait() }()
	if _, err := bufio.NewReader(out).ReadString('\n'); err != nil {
		t.Fatal(err)
	}
	if tr, _, _ := LoadTrain(path); !tr.Running {
		t.Fatal("lock held through an inherited fd reports stopped")
	}
}

func fake(resp map[string]string, calls *[]string) Herdr {
	return Herdr{Run: func(_ context.Context, args ...string) ([]byte, error) {
		j := strings.Join(args, " ")
		*calls = append(*calls, j)
		if r, ok := resp[j]; ok {
			return []byte(r), nil
		}
		return nil, fmt.Errorf("unexpected herdr %s", j)
	}}
}

func TestTabs(t *testing.T) {
	var calls []string
	h := fake(map[string]string{
		"--machine box agent list":              `{"result":{"agents":[{"name":"herr-nilsson-r","tab_id":"t1","workspace_id":"w2"},{"name":"kid","tab_id":"t2","pane_id":"w2:p2","workspace_id":"w2"},{"name":"other","tab_id":"t9","workspace_id":"w1"}]}}`,
		"--machine box tab list --workspace w2": `{"result":{"tabs":[{"tab_id":"t1","label":"[1] herr-nilsson-r","agent_status":"idle"},{"tab_id":"t2","label":"build","agent_status":"working"}]}}`,
	}, &calls)
	got, err := h.Tabs(context.Background(), "box", "o/R")
	if err != nil {
		t.Fatal(err)
	}
	want := []Tab{
		{Machine: "box", ID: "t1", Pos: 1, Label: "herr-nilsson-r", Status: "idle", Agents: []string{"herr-nilsson-r"}},
		{Machine: "box", ID: "t2", Pos: 2, Label: "build", Status: "working", Agents: []string{"kid"}, Panes: []string{"w2:p2"}},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("Tabs =\n%+v\nwant\n%+v", got, want)
	}
}

func TestTabsByWorkspaceLabel(t *testing.T) {
	var calls []string
	h := fake(map[string]string{
		"agent list":              `{"result":{"agents":[]}}`,
		"workspace list":          `{"result":{"workspaces":[{"workspace_id":"w1","label":"[1] other"},{"workspace_id":"w3","label":"[2] r"}]}}`,
		"tab list --workspace w3": `{"result":{"tabs":[{"tab_id":"t5","label":"[4] shell"}]}}`,
	}, &calls)
	got, err := h.Tabs(context.Background(), "", "o/r")
	if err != nil || len(got) != 1 || got[0].ID != "t5" || got[0].Pos != 4 {
		t.Fatalf("Tabs = %+v, %v", got, err)
	}

	calls = nil
	h = fake(map[string]string{
		"agent list":     `{"result":{"agents":[]}}`,
		"workspace list": `{"result":{"workspaces":[]}}`,
	}, &calls)
	if got, err := h.Tabs(context.Background(), "", "o/r"); got != nil || err != nil {
		t.Fatalf("no workspace: %+v, %v", got, err)
	}
}

func TestMachinesAndPrompt(t *testing.T) {
	var calls []string
	h := fake(map[string]string{
		"machine list --json":                   `[{"label":"a","enabled":true},{"label":"b","enabled":false}]`,
		"--machine a agent prompt kid hi there": ``,
	}, &calls)
	ms, err := h.Machines(context.Background())
	if err != nil || !reflect.DeepEqual(ms, []string{"a"}) {
		t.Fatalf("Machines = %v, %v", ms, err)
	}
	if err := h.Prompt(context.Background(), "a", "kid", "hi there"); err != nil {
		t.Fatal(err)
	}
}

func TestCloseTab(t *testing.T) {
	var calls []string
	h := fake(map[string]string{"tab close w:t9": ``}, &calls)
	if err := h.CloseTab(context.Background(), "", "w:t9"); err != nil || len(calls) != 1 {
		t.Fatalf("CloseTab = %v, calls %q", err, calls)
	}
	calls = nil
	h = fake(map[string]string{"--machine Remote tab close r:t1": ``}, &calls)
	if err := h.CloseTab(context.Background(), "Remote", "r:t1"); err != nil || len(calls) != 1 {
		t.Fatalf("remote CloseTab = %v, calls %q", err, calls)
	}
}

func TestNilssonAgentIsLowercase(t *testing.T) {
	if got := NilssonAgent("daveHylde/Pibbi"); got != "herr-nilsson-pibbi" {
		t.Fatalf("NilssonAgent = %q, want herr-nilsson-pibbi (herdr names are lowercase)", got)
	}
}

func TestSetMergeMode(t *testing.T) {
	dir := t.TempDir()
	now := time.Date(2026, 12, 20, 10, 0, 0, 0, time.UTC)
	p := filepath.Join(dir, "o_r.decisions.json")
	if err := SetMergeMode(p, "o/r", "all", now); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p+"x", []byte(`{"version":1,"goal":"g","extra":[1]}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := SetMergeMode(p+"x", "o/r", "none", now); err != nil {
		t.Fatal(err)
	}
	d, err := LoadBoard(p, "")
	if err != nil || d.Repo != "o/r" || d.MergeMode != (MergeMode{Mode: "all", SetAt: "2026-12-20"}) {
		t.Errorf("new file: %+v, %v", d, err)
	}
	b, _ := os.ReadFile(p + "x")
	for _, want := range []string{`"goal": "g"`, `"extra": [`, `"mode": "none"`, `"updated_at": "2026-12-20T10:00:00Z"`} {
		if !strings.Contains(string(b), want) {
			t.Errorf("rewrite lacks %s:\n%s", want, b)
		}
	}
	if err := SetMergeMode("", "o/r", "all", now); err == nil || !strings.Contains(err.Error(), "--decisions") {
		t.Errorf("no path: %v", err)
	}
	bad := filepath.Join(dir, "bad.json")
	_ = os.WriteFile(bad, []byte("{"), 0o644)
	if err := SetMergeMode(bad, "o/r", "all", now); err == nil || !strings.Contains(err.Error(), "bad.json") {
		t.Errorf("bad JSON: %v", err)
	}
	if err := SetMergeMode(dir, "o/r", "all", now); err == nil {
		t.Error("a directory read as a file")
	}
	if err := SetMergeMode(filepath.Join(dir, "missing", "d.json"), "o/r", "all", now); err == nil {
		t.Error("wrote into a missing directory")
	}
}

// StickyRole is Pibbi's role from <agent dir>/role-state.json; "" when the
// file is missing or holds no role.
func TestStickyRole(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", dir)
	if r := StickyRole(); r != "" {
		t.Errorf("no file: %q", r)
	}
	p := filepath.Join(dir, "role-state.json")
	for body, want := range map[string]string{`{"role":"designer"}`: "designer", `{"role":3}`: "", `{`: ""} {
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
		if r := StickyRole(); r != want {
			t.Errorf("%s: role %q, want %q", body, r, want)
		}
	}
	t.Setenv("PI_CODING_AGENT_DIR", "")
	t.Setenv("HOME", dir)
	if err := os.MkdirAll(filepath.Join(dir, ".pi", "agent"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, ".pi", "agent", "role-state.json"), []byte(`{"role":"developer"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if r := StickyRole(); r != "developer" {
		t.Errorf("default agent dir: role %q", r)
	}
}

func TestOtherTabsAndFindTab(t *testing.T) {
	replies := map[string]string{
		"--machine box agent list": `{"result":{"agents":[{"name":"kid","tab_id":"b1","pane_id":"w2:p1","workspace_id":"w2"},{"tab_id":"b1","workspace_id":"w2"}]}}`,
		"--machine box workspace list": `{"result":{"workspaces":[{"workspace_id":"w1","label":"[1] r","number":1},` +
			`{"workspace_id":"w2","label":"docs","number":2}]}}`,
		"--machine box tab list": `{"result":{"tabs":[{"tab_id":"a1","workspace_id":"w1","label":"[1] main"},` +
			`{"tab_id":"b0","workspace_id":"w2","label":"[1] notes"},{"tab_id":"b1","workspace_id":"w2","label":"A title","agent_status":"idle"},` +
			`{"tab_id":"c1","workspace_id":"w9","label":"lost"}]}}`,
	}
	var calls []string
	own := []Tab{{ID: "a1"}}
	got, err := fake(replies, &calls).OtherTabs(context.Background(), "box", own)
	want := []Tab{
		{Machine: "box", ID: "b0", Pos: 1, Label: "notes", Workspace: "[2] docs"},
		{Machine: "box", ID: "b1", Pos: 2, Label: "A title", Status: "idle", Agents: []string{"kid"}, Panes: []string{"w2:p1"}, Workspace: "[2] docs"},
		{Machine: "box", ID: "c1", Pos: 1, Label: "lost", Workspace: "w9"},
	}
	if err != nil || !reflect.DeepEqual(got, want) {
		t.Fatalf("OtherTabs = %+v, %v\nwant %+v", got, err, want)
	}
	for label, id := range map[string]string{"NOTES": "b0", "kid": "b1", "c1": "c1", "gone": ""} {
		f := FindTab(got, label)
		if (f == nil) != (id == "") || f != nil && f.ID != id {
			t.Errorf("FindTab(%q) = %+v, want %q", label, f, id)
		}
	}
	// The exact herdr id comes before another tab's label.
	if f := FindTab([]Tab{{ID: "w:t1", Label: "w:t2"}, {ID: "w:t2", Label: "x"}}, "w:t2"); f == nil || f.ID != "w:t2" {
		t.Errorf("FindTab by id = %+v", f)
	}
	// A list that cannot be read is an error, never "no tabs".
	for k, v := range replies {
		replies[k] = "not json"
		if got, err := fake(replies, &calls).OtherTabs(context.Background(), "box", own); err == nil {
			t.Errorf("%s unreadable: %+v, want an error", k, got)
		}
		replies[k] = v
	}
}

func TestWaitingFields(t *testing.T) {
	p := filepath.Join(t.TempDir(), "decisions.json")
	if err := os.WriteFile(p, []byte(`{"version":1,"repo":"o/r","waiting":[
		{"action":"Sign in","urgency":"red","issue":7,"tab":"[2] kid"},{"what":"old item"}]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	d, err := LoadBoard(p, "")
	if err != nil {
		t.Fatal(err)
	}
	w := d.Waiting
	if len(w) != 2 || w[0].Tab != "kid" || w[0].Urgency != "red" || w[0].Issue != 7 || w[0].Text() != "Sign in" || w[1].Text() != "old item" {
		t.Errorf("waiting = %+v", w)
	}
}

func TestBootTime(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("reads /proc/stat")
	}
	if b := BootTime(); b.IsZero() || !b.Before(time.Now()) {
		t.Errorf("boot time = %v", b)
	}
}

func TestPanesAndPanePrompt(t *testing.T) {
	var calls []string
	h := fake(map[string]string{
		"pane list": `{"result":{"panes":[{"pane_id":"p1","tab_id":"t1","agent":"pi","agent_status":"idle"}]}}`,
	}, &calls)
	panes, err := h.Panes(context.Background())
	if want := []Pane{{ID: "p1", TabID: "t1", Agent: "pi", Status: "idle"}}; err != nil || !reflect.DeepEqual(panes, want) {
		t.Fatalf("Panes = %+v, %v, want %+v", panes, err, want)
	}
	if got := h.PanePrompt(context.Background(), panes[0]); got != PromptUnknown {
		t.Errorf("a screen that cannot be read: %v, want unknown", got)
	}
}
