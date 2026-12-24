package dash

// What tmp-clean keeps: what real processes of the test's own use in the
// made-up temp directory.

import (
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

// hold starts a shell that runs script, waits until it says it is ready and
// kills it when the test ends.
func (o *cleanOrg) hold(dir string, env []string, script string, args ...string) *os.Process {
	o.t.Helper()
	cmd := exec.Command("sh", append([]string{"-c", script + "\necho ready; read x"}, args...)...)
	cmd.Dir, cmd.Env = dir, append([]string{"PATH=" + os.Getenv("PATH")}, env...)
	in, err := cmd.StdinPipe()
	if err != nil {
		o.t.Fatal(err)
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		o.t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		o.t.Fatal(err)
	}
	o.t.Cleanup(func() { in.Close(); cmd.Wait() })
	if _, err := io.ReadFull(out, make([]byte, len("ready\n"))); err != nil {
		o.t.Fatal(err)
	}
	return cmd.Process
}

func TestTmpCleanKeepsWhatAProcessUses(t *testing.T) {
	o := newCleanOrg(t)
	away := t.TempDir()
	o.hold(away, []string{"F=" + o.file(o.entry("open", "a", "f"), "x")}, `exec 3<"$F"`)
	o.file(o.entry("cwd", "a", "f"), "x")
	o.hold(o.entry("cwd", "a"), nil, "")
	// a program running from it
	sleep, err := exec.LookPath("sleep")
	if err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(sleep)
	if err != nil {
		t.Fatal(err)
	}
	prog := o.file(o.entry("program", "sleep"), string(b))
	if err := os.Chmod(prog, 0o700); err != nil {
		t.Fatal(err)
	}
	run := exec.Command(prog, "60")
	run.Args[0] = "sleep" // the multi-call binaries go by their name
	run.Dir = away
	if err := run.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { run.Process.Kill(); run.Wait() })
	// a script an interpreter has read and closed is still on its command line
	o.hold(away, nil, "", o.file(o.entry("script", "s.sh"), "x"))
	// a process that outlived its session, its TMPDIR inside, maybe not made yet
	o.file(o.entry("tmpdir", "f"), "x")
	o.hold(away, []string{"TMPDIR=" + o.entry("tmpdir", "later")}, "")
	// TMPDIR and sockets by way of a link
	o.file(o.entry("linked", "f"), "x")
	link := away + "/link"
	if err := os.Symlink(o.entry("linked"), link); err != nil {
		t.Fatal(err)
	}
	o.hold(away, []string{"TMPDIR=" + link}, "")
	o.file(o.entry("socket", "f"), "x")
	l, err := net.Listen("unix", o.entry("socket", "s"))
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	// bound by a relative name, which /proc cannot place
	o.file(o.entry("relative", "f"), "x")
	t.Chdir(o.entry("relative"))
	rel, err := net.Listen("unix", "rel.sock")
	if err != nil {
		t.Fatal(err)
	}
	defer rel.Close()
	t.Chdir(away)
	o.file(o.entry("running", "a.pid"), strconv.Itoa(os.Getpid())+"\n")
	// as an X server writes it: padded to ten characters
	o.file(o.entry(".X0-lock"), fmt.Sprintf("%010d\n", os.Getpid()))
	gone := exec.Command("true")
	if err := gone.Run(); err != nil {
		t.Fatal(err)
	}
	o.file(o.entry("stale", "a.pid"), strconv.Itoa(gone.Process.Pid))
	o.file(o.entry(".X7-lock"), fmt.Sprintf("%010d\n", gone.Process.Pid))
	o.file(o.entry("stale", "pid"), "not a number")
	o.file(o.entry("unreadable", "d", "f"), "x")
	if err := os.Chmod(o.entry("unreadable", "d"), 0); err != nil {
		t.Fatal(err)
	}
	defer os.Chmod(o.entry("unreadable", "d"), 0o700)
	o.file(o.entry("free", "f"), "x")

	out := o.run()
	for name, why := range map[string]string{
		"open": "in use: an open file", "cwd": "in use: a working directory", "program": "in use: ",
		"script": "in use: a command line", "tmpdir": "in use: a TMPDIR", "linked": "in use: a TMPDIR",
		"socket": "in use: a socket", "relative": "in use: a socket",
		"running": "in use: a pid file", ".X0-lock": "in use: a pid file", "unreadable": "cannot be checked",
	} {
		o.there(o.entry(name), true)
		if dry := line(o.run("-n"), o.entry(name)); !strings.HasPrefix(dry, "keep ") || !strings.Contains(dry, why) {
			t.Errorf("%s: %q, want %q", name, dry, why)
		}
	}
	o.there(o.entry("free"), false)
	o.there(o.entry("stale"), false)
	o.there(o.entry(".X7-lock"), false)
	if strings.Contains(out, "TMPDIR=") {
		t.Errorf("an environment is printed: %q", out)
	}
}

func TestTmpCleanKeepsAMount(t *testing.T) {
	o := newCleanOrg(t)
	o.file(o.entry("mounted", "at", "f"), "x")
	cmd := exec.Command("unshare", "-Urm", "sh", "-c", `mount -t tmpfs none "$M" && echo ready; read x`)
	cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "M=" + o.entry("mounted", "at")}
	in, _ := cmd.StdinPipe()
	out, _ := cmd.StdoutPipe()
	if err := cmd.Start(); err != nil {
		t.Skip("no unshare:", err)
	}
	defer func() { in.Close(); cmd.Wait() }()
	if _, err := io.ReadFull(out, make([]byte, len("ready\n"))); err != nil {
		t.Skip("no user namespaces:", err)
	}
	// the mount is in the shell's namespace only, as in a sandbox
	got := o.run()
	o.there(o.entry("mounted", "at"), true)
	if dry := line(o.run("-n"), o.entry("mounted")); !strings.Contains(dry, "in use: a mount") {
		t.Errorf("%q then %q", got, dry)
	}
}

func TestTmpCleanChecksUseAgainBeforeEachRemoval(t *testing.T) {
	o := newCleanOrg(t)
	o.file(o.entry("a", "f"), "x")
	o.file(o.entry("b", "f"), "x")
	away, held := t.TempDir(), false
	o.c.fresh = -1 // not the reading of a moment ago
	o.c.unlink = func(fd int, name string, flags int) error {
		if !held {
			held = true
			o.hold(away, []string{"F=" + o.entry("b", "f")}, `exec 3<"$F"`)
		}
		return unix.Unlinkat(fd, name, flags)
	}
	o.run()
	if !held {
		t.Fatal("nothing was removed")
	}
	o.there(o.entry("a"), false)
	o.there(o.entry("b", "f"), true)
}

// init turns the test binary into a process that may not be looked into, as
// ssh-agent is, when TMPCLEAN_HIDDEN names a file for it to lock.
func init() {
	path := os.Getenv("TMPCLEAN_HIDDEN")
	if path == "" {
		return
	}
	f, err := os.Open(path)
	if err == nil {
		err = errors.Join(unix.Prctl(unix.PR_SET_DUMPABLE, 0, 0, 0, 0), unix.Flock(int(f.Fd()), unix.LOCK_SH))
	}
	if err != nil {
		os.Exit(1)
	}
	os.Stdout.WriteString("ready\n")
	io.Copy(io.Discard, os.Stdin)
	os.Exit(0)
}

func TestTmpCleanKeepsAFileLockedByAProcessThatCannotBeLookedInto(t *testing.T) {
	if os.Getuid() == 0 {
		t.Skip("root looks into every process")
	}
	o := newCleanOrg(t)
	o.ahead = 8 * 24 * time.Hour
	entry := o.file(o.entry("locked", "f"), "x")
	cached := o.file(o.cached("pibbi", "shared", "jiti", "f"), "x")
	for _, p := range []string{entry, cached} {
		cmd := exec.Command(os.Args[0])
		cmd.Dir, cmd.Env = t.TempDir(), []string{"TMPCLEAN_HIDDEN=" + p}
		in, err := cmd.StdinPipe()
		if err != nil {
			t.Fatal(err)
		}
		out, err := cmd.StdoutPipe()
		if err != nil {
			t.Fatal(err)
		}
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { in.Close(); cmd.Wait() })
		if _, err := io.ReadFull(out, make([]byte, len("ready\n"))); err != nil {
			t.Fatal(err)
		}
		if _, err := os.ReadDir("/proc/" + strconv.Itoa(cmd.Process.Pid) + "/fd"); err == nil {
			t.Fatal("its open files can be seen")
		}
	}
	if l := line(o.run("-n"), o.entry("locked")); !strings.Contains(l, "in use: a file lock") {
		t.Errorf("%q", l)
	}
	o.run()
	o.there(entry, true)
	o.there(cached, true)
}
