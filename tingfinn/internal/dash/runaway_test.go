package dash

// The boards here see made-up processes and record their signals; the last test
// stops a real process tree that it starts itself.

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"
)

const leak = "leak-000001"

// runOrg is a board on a temp directory 81% full, with a session spec7-owner
// whose command `make leak` (bash 200, its cp 201) writes in it.
type runOrg struct {
	*tmpOrg
	pct     uint64
	grown   uint64   // bytes written since the start
	signals []string // "TERM 200"
	ignores map[int]bool
	reused  map[int]string // pid → the start time it has when signalled
}

// helper is a process of the session itself, sharing its process group.
func helper(pid int) proc {
	return proc{PID: pid, PPID: 100, PGRP: 100, SID: 100, Start: fmt.Sprintf("s%d", pid), Comm: "agent", Argv: []string{"agent"}}
}

// cmdProc is a command of pid's parent ppid, leading its own process group.
func cmdProc(pid, ppid int, argv ...string) proc {
	return proc{PID: pid, PPID: ppid, PGRP: pid, SID: pid, Start: fmt.Sprintf("s%d", pid), Comm: argv[0], Argv: argv}
}

// child is a process of command parent's, holding the given files.
func child(pid int, parent proc, files ...string) proc {
	return proc{PID: pid, PPID: parent.PID, PGRP: parent.PGRP, SID: parent.SID, Start: fmt.Sprintf("s%d", pid), Comm: "cp", Argv: []string{"cp"}, Files: files}
}

var (
	piProc = proc{PID: 100, PPID: 1, PGRP: 100, SID: 90, Start: "s100", Comm: "pi"}
	makeIt = cmdProc(200, 100, "bash", "-c", "make leak")
)

func newRunOrg(t *testing.T) *runOrg {
	o := &runOrg{tmpOrg: newTmpOrg(t), pct: 81, ignores: map[int]bool{}, reused: map[int]string{}}
	o.table = []proc{piProc, helper(110), makeIt, child(201, makeIt, "/faked/tmp/"+leak+"/f")}
	writeSessionState(t, o.states, 100, "s100", "spec7-owner", "w:p1")
	claimSessionBox(t, "spec7-owner", "w:p1")
	o.sizes = map[string][2]uint64{leak: {1 << 30, 10}}
	o.wire()
	o.level()
	return o
}

// wire puts the signal seams on o's board.
func (o *runOrg) wire() {
	o.m.started = func(pid int) string {
		if s, ok := o.reused[pid]; ok {
			return s
		}
		for _, p := range o.table {
			if p.PID == pid {
				return p.Start
			}
		}
		return ""
	}
	o.m.kill = func(pid int, sig syscall.Signal) error {
		name := map[syscall.Signal]string{syscall.SIGTERM: "TERM", syscall.SIGKILL: "KILL"}[sig]
		o.signals = append(o.signals, fmt.Sprintf("%s %d", name, pid))
		if sig == syscall.SIGKILL || !o.ignores[pid] {
			o.table = slices.DeleteFunc(o.table, func(p proc) bool { return p.PID == pid })
		}
		return nil
	}
	o.m.sleep = func(time.Duration) {}
}

// level fills the temp directory to pct percent, and what was written since.
func (o *runOrg) level() {
	const bsize, blocks = 1 << 18, 100000 // 25.6 GB
	free := blocks - o.pct*blocks/100 - o.grown/bsize
	o.use = fsUse{files: 1000000, ffree: 900000, blocks: blocks, bfree: free, bavail: free, bsize: bsize}
}

// run moves the clock by d and reads, returning the mails to herr-nilsson.
func (o *runOrg) run(d time.Duration) []string {
	o.t.Helper()
	n := len(sent(o.h))
	o.now = o.now.Add(d)
	drive(o.t, o.m, o.m.tmpCmd())
	return sent(o.h)[n:]
}

// write runs d in reads step apart, the command writing 100 MB before each.
func (o *runOrg) write(d, step time.Duration) []string {
	o.t.Helper()
	var out []string
	for ; d > 0; d -= step {
		o.grown += 100 << 20
		s := o.sizes[leak]
		o.sizes[leak] = [2]uint64{s[0] + 100<<20, s[1]}
		if f, ok := o.folders["aaaaaa"]; ok {
			o.folders["aaaaaa"] = f + 100<<20
		}
		o.level()
		out = append(out, o.run(step)...)
	}
	return out
}

// fill has the command write the temp directory up to pct percent.
func (o *runOrg) fill(pct uint64) {
	more := (pct - o.pct) * o.use.blocks / 100 * o.use.bsize
	o.pct = pct
	s := o.sizes[leak]
	o.sizes[leak] = [2]uint64{s[0] + more, s[1]}
	o.level()
}

// quietly runs d in reads step apart with nothing written.
func (o *runOrg) quietly(d, step time.Duration) []string {
	o.t.Helper()
	var out []string
	for ; d > 0; d -= step {
		out = append(out, o.run(step)...)
	}
	return out
}

func claimSessionBox(t *testing.T, name, pane string) {
	t.Helper()
	dir := filepath.Join(os.Getenv("XDG_STATE_HOME"), "herr-nilsson", "mail", name)
	for _, d := range []string{"tmp", "new", "cur"} {
		if err := os.MkdirAll(filepath.Join(dir, d), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(dir, "pane"), []byte(pane+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
}

// mailbox is the mail waiting in name's mailbox.
func mailbox(t *testing.T, name string) []string {
	t.Helper()
	files, _ := filepath.Glob(filepath.Join(os.Getenv("XDG_STATE_HOME"), "herr-nilsson", "mail", name, "new", "*.msg"))
	var out []string
	for _, f := range files {
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		out = append(out, string(b))
	}
	return out
}

// has expects one text of texts to hold every want.
func has(t *testing.T, texts []string, wants ...string) {
	t.Helper()
	if !slices.ContainsFunc(texts, func(s string) bool {
		return !slices.ContainsFunc(wants, func(w string) bool { return !strings.Contains(s, w) })
	}) {
		t.Errorf("none of %q holds %q", texts, wants)
	}
}

func (o *runOrg) stopped(want ...string) {
	o.t.Helper()
	got := slices.Sorted(slices.Values(o.signals))
	slices.Sort(want)
	if !slices.Equal(got, want) {
		o.t.Errorf("signals %q, want %q", got, want)
	}
}

func TestARunawayCommandIsWarnedThenStoppedTwoMinutesLater(t *testing.T) {
	o := newRunOrg(t)
	mails := o.write(15*time.Second, 5*time.Second)
	if len(mails) != 1 {
		t.Fatalf("warning mails %q", mails)
	}
	warned := o.now.Add(-5 * time.Second) // at the second of the three reads at the latest
	has(t, mails, "from tingfinn: ", "`bash -c make leak`", "spec7-owner", "/faked/tmp", "leak-*", "GB", "stopped at")
	msgs := mailbox(t, "spec7-owner")
	if len(msgs) != 1 {
		t.Fatalf("to the session %q", msgs)
	}
	has(t, msgs, "from tingfinn: urgent: ", "`bash -c make leak`", "GB", "stopped at", "95%")
	o.write(warned.Add(110*time.Second).Sub(o.now), 5*time.Second)
	o.stopped()
	mails = o.write(30*time.Second, 5*time.Second)
	o.stopped("TERM 200", "TERM 201")
	has(t, mails, "stopped `bash -c make leak`", "spec7-owner")
	has(t, mailbox(t, "spec7-owner"), "from tingfinn: urgent: ", "stopped `bash -c make leak`", "two minutes", "your code is not the reason")
	if got := o.write(time.Minute, 5*time.Second); len(got) != 0 || len(mailbox(t, "spec7-owner")) != 2 {
		t.Errorf("after the stop: mails %q, box %q", got, mailbox(t, "spec7-owner"))
	}
}

func TestACommandThatStopsGrowingIsNotStopped(t *testing.T) {
	o := newRunOrg(t)
	o.write(15*time.Second, 5*time.Second)
	if got := o.quietly(5*time.Minute, 5*time.Second); len(got) != 0 {
		t.Errorf("mails %q", got)
	}
	o.stopped()
	// it writes again: a new warning, and two new minutes
	mails := o.write(45*time.Second, 5*time.Second)
	has(t, mails, "`bash -c make leak`", "stopped at")
	o.stopped()
	o.write(2*time.Minute, 5*time.Second)
	o.stopped("TERM 200", "TERM 201")
}

func TestAtNinetyFivePercentTheCommandIsStoppedAtOnce(t *testing.T) {
	o := newRunOrg(t)
	o.write(15*time.Second, 5*time.Second)
	o.stopped()
	o.fill(95)
	o.write(5*time.Second, 5*time.Second)
	o.stopped("TERM 200", "TERM 201")

	// found only then: stopped without a warning first
	o = newRunOrg(t)
	o.pct = 96
	mails := o.write(15*time.Second, 5*time.Second)
	o.stopped("TERM 200", "TERM 201")
	has(t, mails, "stopped `bash -c make leak`", "95%")
	if msgs := mailbox(t, "spec7-owner"); len(msgs) != 1 {
		t.Errorf("to the session %q", msgs)
	}
}

func TestACommandThatIgnoresTermIsKilled(t *testing.T) {
	o := newRunOrg(t)
	o.ignores[201] = true
	o.pct = 96
	o.write(15*time.Second, 5*time.Second)
	o.stopped("TERM 200", "TERM 201", "KILL 201")
}

func TestAReusedPidIsNeverSignalled(t *testing.T) {
	o := newRunOrg(t)
	o.write(15*time.Second, 5*time.Second)
	o.reused[201] = "another process"
	o.fill(96)
	o.write(5*time.Second, 5*time.Second)
	o.stopped("TERM 200")
}

func TestAProcessThatLeftTheTreeCountsWhileItWasSeenInIt(t *testing.T) {
	o := newRunOrg(t)
	daemon := cmdProc(202, 200, "server")
	o.table = append(o.table, daemon)
	o.write(15*time.Second, 5*time.Second)
	// its parent is gone for it now; 203 was never in the tree
	daemon.PPID = 1
	other := cmdProc(203, 1, "server")
	o.table = append(o.table[:4], daemon, other)
	o.fill(96)
	o.write(5*time.Second, 5*time.Second)
	o.stopped("TERM 200", "TERM 201", "TERM 202")
}

func TestWhenItIsNotClearNothingIsStoppedAndHerrNilssonHearsItOnce(t *testing.T) {
	file := "/faked/tmp/" + leak + "/f"
	other := cmdProc(300, 100, "bash", "-c", "other")
	holding := helper(110)
	holding.Files = []string{file}
	outside := cmdProc(400, 1, "rsync")
	outside.Cwd = "/faked/tmp/" + leak
	for name, table := range map[string][]proc{
		"two commands":        {piProc, makeIt, child(201, makeIt, file), other, child(301, other, file)},
		"one from no session": {piProc, makeIt, child(201, makeIt, file), outside},
		"the session itself":  {piProc, holding, makeIt, child(201, makeIt, file)},
		"no process":          {piProc, makeIt, child(201, makeIt)},
	} {
		t.Run(name, func(t *testing.T) {
			o := newRunOrg(t)
			o.table = table
			o.pct = 96
			mails := o.write(3*time.Minute, 5*time.Second)
			if len(mails) != 1 {
				t.Fatalf("mails %q", mails)
			}
			has(t, mails, "not clear which command", "nothing is stopped", "/faked/tmp", "leak-*")
			o.stopped()
			if msgs := mailbox(t, "spec7-owner"); len(msgs) != 0 {
				t.Errorf("to the session %q", msgs)
			}
		})
	}
}

func TestAHerrNilssonAWizardAndSessionsAreNeverStopped(t *testing.T) {
	file := "/faked/tmp/" + leak + "/f"
	t.Run("a herr-nilsson's command", func(t *testing.T) {
		o := newRunOrg(t)
		writeSessionState(t, o.states, 100, "s100", "herr-nilsson-r", "w:p1")
		o.pct = 96
		mails := o.write(time.Minute, 5*time.Second)
		has(t, mails, "herr-nilsson", "nothing is stopped")
		o.stopped()
	})
	t.Run("a wizard's step", func(t *testing.T) {
		o := newRunOrg(t)
		step := cmdProc(200, 100, "bash", "/pibbi/extensions/wizard/step.sh", "dir", "s1", "make leak")
		o.table = []proc{piProc, step, child(201, step, file)}
		o.pct = 96
		mails := o.write(time.Minute, 5*time.Second)
		has(t, mails, "wizard", "nothing is stopped")
		o.stopped()
	})
	t.Run("a session inside the command, the board and herdr", func(t *testing.T) {
		o := newRunOrg(t)
		shell := child(204, makeIt)
		inner := child(205, shell)
		inner.Comm = "pi"
		board, herdr := child(206, makeIt), child(207, makeIt)
		board.PID, herdr.Comm = os.Getpid(), "herdr"
		o.table = append(o.table, shell, inner, board, herdr)
		o.pct = 96
		o.write(time.Minute, 5*time.Second)
		o.stopped("TERM 201")
	})
}

func TestAPidTheCommandHadIsNotTheCommand(t *testing.T) {
	later := cmdProc(200, 1, "editor")
	later.Start = "another"
	tree := map[int]string{200: "s200"}
	grow([]proc{later, child(300, later)}, 200, tree)
	if len(tree) != 1 || tree[200] != "s200" {
		t.Errorf("tree %v", tree)
	}
}

// A group's number is free again when the group is empty: who has it then is
// not the command's. While a process seen in the tree is in it, it is the same group.
func TestAGroupNumberUsedAgainIsNotTheCommands(t *testing.T) {
	stranger := child(300, cmdProc(200, 1, "editor"))
	stranger.PPID = 1
	tree := map[int]string{200: "s200", 201: "s201"}
	grow([]proc{stranger}, 200, tree)
	if len(tree) != 2 {
		t.Errorf("an empty group's number: tree %v", tree)
	}
	member := child(201, makeIt)
	member.PPID = 1
	grow([]proc{member, stranger}, 200, tree)
	if tree[300] != "s300" {
		t.Errorf("a group still held: tree %v", tree)
	}
}

func TestAWarnedCommandsNumberUsedAgainIsNotTheCommand(t *testing.T) {
	o := newRunOrg(t)
	daemon := cmdProc(202, 200, "server")
	daemon.Files = []string{"/faked/tmp/" + leak + "/f"}
	o.table = []proc{piProc, makeIt, daemon}
	o.write(15*time.Second, 5*time.Second)
	// the command ends and its number goes to another process; the daemon writes on
	daemon.PPID = 1
	other := cmdProc(200, 1, "editor")
	other.Start = "another"
	o.table = []proc{piProc, other, daemon}
	o.fill(96)
	o.write(5*time.Second, 5*time.Second)
	o.stopped("TERM 202")
}

// What is read right before the signal counts, not what was read when the
// command was found.
func TestTheStopChecksAgainRightBeforeTheSignal(t *testing.T) {
	// between returns a board whose processes and sessions change after the look
	// that finds the command to stop.
	between := func(t *testing.T, change func(o *runOrg, table []proc) []proc) *runOrg {
		o := newRunOrg(t)
		o.write(15*time.Second, 5*time.Second)
		o.fill(96)
		looks := 0
		o.m.procs = func() []proc {
			if looks++; looks == 2 {
				o.table = change(o, slices.Clone(o.table))
			}
			return o.table
		}
		o.write(5*time.Second, 5*time.Second)
		return o
	}
	t.Run("the session's number is another process's", func(t *testing.T) {
		o := between(t, func(o *runOrg, table []proc) []proc {
			o.reused[100] = "another process"
			return table
		})
		o.stopped()
	})
	t.Run("the session is now a herr-nilsson", func(t *testing.T) {
		o := between(t, func(o *runOrg, table []proc) []proc {
			writeSessionState(t, o.states, 100, "s100", "herr-nilsson-r", "w:p1")
			return table
		})
		o.stopped()
	})
	t.Run("a process became a session", func(t *testing.T) {
		o := between(t, func(o *runOrg, table []proc) []proc {
			i := slices.IndexFunc(table, func(p proc) bool { return p.PID == 201 })
			if i >= 0 {
				table[i].Comm = "pi"
			}
			return table
		})
		o.stopped()
		has(t, sent(o.h), "nothing is stopped")
	})
	t.Run("a process became a wizard's step", func(t *testing.T) {
		o := between(t, func(o *runOrg, table []proc) []proc {
			i := slices.IndexFunc(table, func(p proc) bool { return p.PID == 201 })
			if i >= 0 {
				table[i].Argv = []string{"bash", "/pibbi/extensions/wizard/step.sh"}
			}
			return table
		})
		o.stopped()
		has(t, sent(o.h), "wizard", "nothing is stopped")
	})
}

// Warned, then another command comes to hold what grows: the promised stop does
// not come, and herr-nilsson hears why.
func TestOwnershipTurningUnclearAfterAWarningIsMailed(t *testing.T) {
	file := "/faked/tmp/" + leak + "/f"
	for name, pct := range map[string]uint64{"when the stop is due": 81, "at 95%": 96} {
		t.Run(name, func(t *testing.T) {
			o := newRunOrg(t)
			o.write(15*time.Second, 5*time.Second)
			other := cmdProc(300, 100, "bash", "-c", "other")
			o.table = append(o.table, other, child(301, other, file))
			if pct > o.pct {
				o.fill(pct)
			}
			mails := o.write(3*time.Minute, 5*time.Second)
			o.stopped()
			if len(mails) != 1 {
				t.Fatalf("mails %q", mails)
			}
			has(t, mails, "not clear which command", "nothing is stopped", "leak-*")
		})
	}
}

func TestThatItIsNotClearIsNotMailedAgainAfterARestart(t *testing.T) {
	for name, folder := range map[string]bool{"the temp directory": false, "a session folder": true} {
		t.Run(name, func(t *testing.T) {
			o := newRunOrg(t)
			want := 1
			if folder {
				o = folderOrg(t)
				o.folders["aaaaaa"] = 60 << 30
				want = 2 // the folder's size too
			}
			o.table = []proc{piProc, helper(110), makeIt, child(201, makeIt)}
			if got := o.write(time.Minute, 5*time.Second); len(got) != want {
				t.Fatalf("mails %q", got)
			}
			o.m.releaseTmp()
			table := o.table
			o.start()
			o.fake()
			o.wire()
			o.table = table
			if got := o.write(2*time.Minute, 5*time.Second); len(got) != 0 {
				t.Errorf("after the restart: %q", got)
			}
		})
	}
}

// The quota is the user's share of what the file system counts as used: it is
// not more on top of it.
func TestWhatTheUserWritesCountsOnce(t *testing.T) {
	o := newRunOrg(t)
	statTmp := o.m.statTmp
	o.m.statTmp = func(dir string) (fsUse, error) {
		u, err := statTmp(dir)
		if dir == "/faked/tmp" {
			u.quota = quotaUse{inodes: u.files - u.ffree, inodeLimit: u.files, space: (u.blocks - u.bfree) * u.bsize, spaceLimit: u.blocks * u.bsize}
		}
		return u, err
	}
	// 1 MB a read is 6 MB in the 30 s that growth is judged over: too little
	for range 12 {
		o.grown += 1 << 20
		s := o.sizes[leak]
		o.sizes[leak] = [2]uint64{s[0] + 1<<20, s[1]}
		o.level()
		if got := o.run(5 * time.Second); len(got) != 0 {
			t.Fatalf("mails %q", got)
		}
	}
}

// 3.6 GB a minute, read as often as the running board reads.
func TestAFastWriterIsStoppedBeforeTheTempDirectoryIsFull(t *testing.T) {
	o := newRunOrg(t)
	o.pct = 80
	o.level()
	more := uint64((3600 << 20) * ovTick / time.Minute)
	for i := 0; len(o.signals) == 0; i++ {
		if i > int(2*time.Minute/ovTick) {
			t.Fatal("never stopped")
		}
		o.grown += more
		s := o.sizes[leak]
		o.sizes[leak] = [2]uint64{s[0] + more, s[1]}
		o.level()
		o.run(ovTick)
	}
	if full := o.use.blocks - o.use.bfree; full >= o.use.blocks {
		t.Errorf("stopped at %d of %d blocks", full, o.use.blocks)
	}
	o.stopped("TERM 200", "TERM 201")
}

// A session without a mailbox of its own is told through its pane's, as ci-watch.sh tells it.
func TestASessionWithoutAMailboxIsToldInItsPanes(t *testing.T) {
	o := newRunOrg(t)
	writeSessionState(t, o.states, 100, "s100", "", "w1:p1")
	o.write(15*time.Second, 5*time.Second)
	has(t, mailbox(t, "ci-w1_p1"), "`bash -c make leak`")
	pane, err := os.ReadFile(filepath.Join(os.Getenv("XDG_STATE_HOME"), "herr-nilsson", "mail", "ci-w1_p1", "pane"))
	if err != nil || string(pane) != "w1:p1\n" {
		t.Errorf("pane %q, %v", pane, err)
	}
}

// folderOrg is a runOrg whose session folder, not /tmp, is what grows.
func folderOrg(t *testing.T) *runOrg {
	o := newRunOrg(t)
	o.pct = 10
	o.level()
	dir := o.sessionFolder("aaaaaa", "s-one", 100, "s100")
	o.folders = map[string]uint64{"aaaaaa": 49 << 30}
	o.table = []proc{piProc, helper(110), makeIt, child(201, makeIt, dir+"/f")}
	return o
}

func TestFiftyGBInASessionFolderIsARunaway(t *testing.T) {
	o := folderOrg(t)
	if got := o.quietly(20*time.Minute, time.Minute); len(got) != 0 {
		t.Fatalf("49 GB: %q", got)
	}
	o.folders["aaaaaa"] = 50 << 30
	// the folders are walked every five minutes
	var mails []string
	for i := 0; i < 80 && len(mails) == 0; i++ {
		mails = o.write(5*time.Second, 5*time.Second)
	}
	has(t, mails, "`bash -c make leak`", "session folder", " GB", "stopped at")
	has(t, mailbox(t, "spec7-owner"), "`bash -c make leak`")
	// 95% of /tmp is not this folder's business
	o.pct = 96
	o.quietly(10*time.Second, 5*time.Second)
	o.stopped()
	o.pct = 10
	o.write(3*time.Minute, 5*time.Second)
	o.stopped("TERM 200", "TERM 201")
}

// A command that is not seen writing is not stopped for being its session's only one.
func TestASessionFolderNobodyIsSeenFillingStopsNothing(t *testing.T) {
	o := folderOrg(t)
	o.table = []proc{piProc, helper(110), makeIt, child(201, makeIt)}
	o.folders["aaaaaa"] = 60 << 30
	mails := o.write(5*time.Minute, 5*time.Second)
	if len(mails) != 2 { // the folder's size, and that it is not clear
		t.Fatalf("mails %q", mails)
	}
	has(t, mails, "not clear which command", "session folder", "nothing is stopped")
	o.stopped()
	if msgs := mailbox(t, "spec7-owner"); len(msgs) != 1 || strings.Contains(msgs[0], "make leak") {
		t.Errorf("to the session %q", msgs)
	}
}

// A command that writes a small file while somebody unseen fills the space does
// not account for the growth.
func TestACommandThatDoesNotAccountForTheGrowthIsNotStopped(t *testing.T) {
	for name, c := range map[string]struct {
		pct   uint64
		reads int
	}{"warned at 81%": {81, 28}, "at once at 96%": {96, 9}} {
		t.Run(name, func(t *testing.T) {
			o := newRunOrg(t)
			o.pct = c.pct
			var mails []string
			for range c.reads {
				o.grown += 100 << 20
				s := o.sizes[leak]
				o.sizes[leak] = [2]uint64{s[0] + 2<<20, s[1]}
				o.level()
				mails = append(mails, o.run(5*time.Second)...)
			}
			o.stopped()
			if len(mails) != 1 {
				t.Fatalf("mails %q", mails)
			}
			has(t, mails, "not clear which command", "nothing is stopped")
			if msgs := mailbox(t, "spec7-owner"); len(msgs) != 0 {
				t.Errorf("to the session %q", msgs)
			}
		})
	}
}

// A test that copies and copies: most copies are done before anyone sees them
// held, but they are named as the one that is being written.
func TestACommandMakingCopyAfterCopyAccountsForTheGrowth(t *testing.T) {
	o := newRunOrg(t)
	o.pct = 96
	n := 0
	for range 6 {
		var held string
		for range 3 {
			n++
			held = fmt.Sprintf("copy-%06d", n)
			o.names[held] = 0
			o.sizes[held] = [2]uint64{100 << 20, 10}
			o.grown += 100 << 20
		}
		o.table = []proc{piProc, helper(110), makeIt, child(201, makeIt, "/faked/tmp/"+held+"/f")}
		o.level()
		if o.run(5 * time.Second); len(o.signals) > 0 {
			break
		}
	}
	o.stopped("TERM 200", "TERM 201")
}

func TestAWarningIsSentOnceOverARestartAndSeveralBoards(t *testing.T) {
	first := newRunOrg(t)
	first.write(15*time.Second, 5*time.Second)
	// a second board beside it neither warns nor stops
	second := newRunOrg(t)
	second.state = first.state
	second.fake()
	second.wire()
	second.pct = 96
	if got := second.write(30*time.Second, 5*time.Second); len(got) != 0 {
		t.Errorf("second board: %q", got)
	}
	second.stopped()
	// the first restarts
	first.m.releaseTmp()
	table := first.table
	first.start()
	first.fake()
	first.wire()
	first.table = table
	claimSessionBox(t, "spec7-owner", "w:p1")
	if got := first.write(time.Minute, 5*time.Second); len(got) != 0 {
		t.Errorf("after the restart: %q", got)
	}
	first.write(90*time.Second, 5*time.Second)
	first.stopped("TERM 200", "TERM 201")
}

// The one test with real processes: a made-up pi (a copy of bash under that name)
// runs a command in its own session, as pi does, which writes until it is
// stopped, through a systemd scope as `heavy` runs it where one can be made. The
// board sees only that tree, and a temp directory as full as what it writes.
func TestStoppingARealProcessTree(t *testing.T) {
	if startedAt(os.Getpid()) == "" {
		t.Skip("no /proc")
	}
	bash, err := exec.LookPath("bash")
	if err != nil {
		t.Skip("no bash")
	}
	bin, err := os.ReadFile(bash)
	if err != nil {
		t.Fatal(err)
	}
	pi := filepath.Join(t.TempDir(), "pi")
	if err := os.WriteFile(pi, bin, 0o700); err != nil {
		t.Fatal(err)
	}
	tmp := t.TempDir()
	// at most 400 MB, should nothing stop it
	writer := `exec 3>>"$0"; sleep 60 & for i in $(seq 200); do head -c 2097152 /dev/zero >&3; sleep 0.05; done; wait`
	// heavy: a shell that becomes systemd-run's scope, and in it a shell that runs the command
	run := `exec bash -c "$0" "$1"`
	if exec.Command("systemd-run", "--user", "--scope", "--quiet", "--collect", "true").Run() == nil {
		run = `(exec systemd-run --user --scope --quiet --collect -- bash -c 'bash -c "$0" "$1"; exit $?' "$0" "$1"); exit $?`
	} else {
		t.Log("no systemd scope can be made: the command runs without one")
	}
	if err := os.Mkdir(filepath.Join(tmp, "job"), 0o700); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(pi, "-c", `setsid bash -c "$1" "$2" "$3" & wait; sleep 60`, "pi", run, writer, filepath.Join(tmp, "job", "f"))
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Stderr = os.Stderr
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	// its tree, and what left it but was seen in it
	seen := map[int]string{cmd.Process.Pid: startedAt(cmd.Process.Pid)}
	tree := func() []proc {
		var out []proc
		all := userProcs()
		for again := true; again; {
			again = false
			for _, p := range all {
				if _, ok := seen[p.PID]; !ok && seen[p.PPID] != "" {
					seen[p.PID], again = p.Start, true
				}
			}
		}
		for _, p := range all {
			if seen[p.PID] == p.Start {
				out = append(out, p)
			}
		}
		return out
	}
	t.Cleanup(func() {
		tree()
		for pid, start := range seen {
			if startedAt(pid) == start {
				syscall.Kill(pid, syscall.SIGKILL)
			}
		}
		cmd.Wait()
	})
	for deadline := time.Now().Add(10 * time.Second); len(tree()) < 3; time.Sleep(20 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("the tree did not start: %+v", tree())
		}
	}

	o := newRunOrg(t)
	o.m.TmpDir = tmp
	// what the directory holds, on a file system 81% full before it
	written := func() uint64 {
		var n uint64
		entries, _ := measureDir(tmp, nil)
		for _, e := range entries {
			n += e.bytes
		}
		return n
	}
	o.m.statTmp = func(dir string) (fsUse, error) {
		if dir != tmp {
			return o.disk, nil
		}
		o.grown = written()
		o.level()
		return o.use, nil
	}
	o.m.measureTmp, o.m.procs, o.m.started, o.m.sleep = measureDir, tree, startedAt, time.Sleep
	var signalled []int
	o.m.kill = func(pid int, sig syscall.Signal) error {
		if seen[pid] == "" || pid == cmd.Process.Pid {
			t.Errorf("signalled %d, not of the command", pid)
			return nil
		}
		signalled = append(signalled, pid)
		return syscall.Kill(pid, sig)
	}
	var mails []string
	for i := 0; i < 20 && len(signalled) == 0; i++ {
		// read again when the writer has written enough to count as growing
		for from, deadline := written(), time.Now().Add(10*time.Second); written() < from+12<<20; time.Sleep(20 * time.Millisecond) {
			if time.Now().After(deadline) {
				t.Fatalf("it stopped writing at %d bytes; mails %q", written(), mails)
			}
		}
		mails = append(mails, o.run(20*time.Second)...)
	}
	has(t, mails, "stopped at")
	has(t, mails, "stopped `bash -c")
	if len(signalled) < 2 {
		t.Errorf("signalled %v", signalled)
	}
	after := written()
	time.Sleep(500 * time.Millisecond)
	if now := written(); now != after {
		t.Errorf("still writing: %d bytes, then %d", after, now)
	}
	for _, pid := range signalled {
		for deadline := time.Now().Add(5 * time.Second); startedAt(pid) == seen[pid] && time.Now().Before(deadline); time.Sleep(20 * time.Millisecond) {
		}
		if startedAt(pid) == seen[pid] {
			t.Errorf("%d still runs", pid)
		}
	}
	if startedAt(cmd.Process.Pid) != seen[cmd.Process.Pid] {
		t.Error("the session itself was stopped")
	}
}
