package dash

// What the running processes use, as /proc says it. Of a process's environment
// only TMPDIR is taken, and nothing of it is ever printed.

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"golang.org/x/sys/unix"
)

type fileID struct{ dev, ino uint64 }

// use is what processes use, each with what it is used as: paths and the
// directories above them, files by their identity (whatever name they were
// reached by), the inodes under a file lock, the names of sockets bound by a
// relative path, and the inodes of bound socket files, or why those are not
// known.
type use struct {
	at      map[string]string
	ids     map[fileID]string
	locked  map[uint64]bool
	sockets map[string]bool
	bound   map[uint32]bool
	unbound error
	seen    map[string]bool
}

// of is what the file st is used as; "" = nothing.
func (u *use) of(st *unix.Stat_t) string {
	if why := u.ids[fileID{uint64(st.Dev), st.Ino}]; why != "" {
		return why
	}
	if u.locked[st.Ino] {
		return "a file lock"
	}
	if st.Mode&unix.S_IFMT == unix.S_IFSOCK && u.bound[uint32(st.Ino)] {
		return "a socket"
	}
	return ""
}

// locks reads /proc/locks, which names every process's locks, also of those
// that may not be looked into. Files are told by inode alone: the device named
// there is not the one stat gives on every file system (btrfs).
func (u *use) locks(table string) {
	for _, f := range strings.Fields(table) {
		if id := strings.Split(f, ":"); len(id) == 3 { // major:minor:inode
			if ino, err := strconv.ParseUint(id[2], 10, 64); err == nil {
				u.locked[ino] = true
			}
		}
	}
}

// path marks p and what is above it.
func (u *use) path(p, why string) {
	for p = filepath.Clean(p); p != "/" && u.at[p] == ""; p = filepath.Dir(p) {
		u.at[p] = why
	}
}

// file marks what p leads to now.
func (u *use) file(p, why string) {
	var st unix.Stat_t
	if unix.Stat(p, &st) == nil {
		u.ids[fileID{uint64(st.Dev), st.Ino}] = why
	}
}

// named marks p as a path and, once per path, what it leads to.
func (u *use) named(p, why string) {
	if !filepath.IsAbs(p) || u.seen[p] {
		return
	}
	u.seen[p] = true
	u.path(p, why)
	u.file(p, why)
}

// link marks what the /proc link l leads to.
func (u *use) link(l, why string) error {
	to, err := os.Readlink(l)
	if err != nil {
		return err
	}
	if strings.HasPrefix(to, "/") {
		u.path(to, why)
		u.file(l, why)
	}
	return nil
}

// hidden reports an error that says no more than that the process went, or
// that it is not the user's to look into. A zombie has no namespace left, which
// reads as an invalid argument.
func hidden(err error) bool {
	for _, e := range []error{fs.ErrNotExist, fs.ErrPermission, unix.ESRCH, unix.EINVAL} {
		if errors.Is(err, e) {
			return true
		}
	}
	return false // coverage-ignore: a /proc or pid file that fails in another way than by being gone or hidden
}

// scanUse reads what every process uses. A process of another user, or one
// that may not be looked into (ssh-agent), still has its command line and file
// locks read, and its sockets and mounts where it shares this run's namespaces.
// Its open files, working directory and environment are not seen, and keeping
// all that it might use would keep everything for ever: there is always one.
func scanUse(proc string, boundSockets func() (map[uint32]bool, error)) (*use, error) {
	u := &use{at: map[string]string{}, ids: map[fileID]string{}, locked: map[uint64]bool{}, sockets: map[string]bool{}, seen: map[string]bool{}}
	for _, f := range []string{"net/unix", "mountinfo"} {
		if _, err := os.ReadFile(filepath.Join(proc, "self", f)); err != nil {
			return nil, err
		}
	}
	locks, err := os.ReadFile(filepath.Join(proc, "locks"))
	if err != nil {
		return nil, err // coverage-ignore: self was just read in it
	} // coverage-ignore: closes the branch above
	u.locks(string(locks))
	// only of this run's network namespace; the others' go by the paths below
	u.bound, u.unbound = boundSockets()
	dirs, err := os.ReadDir(proc)
	if err != nil {
		return nil, err // coverage-ignore: self was just read in it
	} // coverage-ignore: closes the branch above
	for _, d := range dirs {
		pid, err := strconv.Atoi(d.Name())
		if err != nil {
			continue
		}
		if err := u.process(filepath.Join(proc, d.Name()), pid == os.Getpid()); err != nil {
			return nil, err // coverage-ignore: a /proc that fails in another way than by hiding
		} // coverage-ignore: closes the branch above
	}
	return u, nil
}

// process adds what the process at p uses; its own open files are not use when
// it is this one.
func (u *use) process(p string, self bool) error {
	var failed error
	note := func(err error) {
		if err != nil && !hidden(err) {
			failed = err // coverage-ignore: a /proc that fails in another way than by hiding
		} // coverage-ignore: closes the branch above
	}
	note(u.link(p+"/cwd", "a working directory"))
	note(u.link(p+"/root", "a root directory"))
	note(u.link(p+"/exe", "a running program"))
	if !self {
		fds, err := os.ReadDir(p + "/fd")
		note(err)
		for _, fd := range fds {
			note(u.link(p+"/fd/"+fd.Name(), "an open file"))
		}
	}
	// lines of a file read whole; a failure to read is noted and gives none
	lines := func(name, sep string) []string {
		b, err := os.ReadFile(p + "/" + name)
		note(err)
		return strings.Split(string(b), sep)
	}
	for _, l := range lines("maps", "\n") {
		if i := strings.IndexByte(l, '/'); i >= 0 {
			u.named(l[i:], "a mapped file")
		}
	}
	for _, v := range lines("environ", "\x00") {
		if dir, ok := strings.CutPrefix(v, "TMPDIR="); ok && dir != "" {
			if !filepath.IsAbs(dir) {
				cwd, _ := os.Readlink(p + "/cwd")
				dir = filepath.Join(cwd, dir)
			}
			u.named(dir, "a TMPDIR")
		}
	}
	for _, a := range lines("cmdline", "\x00") {
		if _, after, ok := strings.Cut(a, "=/"); ok {
			a = "/" + after
		}
		u.named(a, "a command line")
	}
	// sockets and mounts are per namespace: read each once. A hidden one is not
	// read: what another user binds or mounts there is that user's.
	first := func(kind string) bool {
		ns, err := os.Readlink(p + "/ns/" + kind)
		if err != nil || u.seen[ns] {
			return false
		}
		u.seen[ns] = true
		return true
	}
	if first("net") {
		for _, l := range lines("net/unix", "\n") {
			// Num RefCount Protocol Flags Type St Inode Path
			if f := strings.Fields(l); len(f) > 7 && f[0] != "Num" {
				path := l[strings.Index(l, " "+f[6]+" ")+len(f[6])+2:]
				switch {
				case filepath.IsAbs(path):
					u.named(path, "a socket")
				case !strings.HasPrefix(path, "@"):
					u.sockets[filepath.Base(path)] = true
				}
			}
		}
	}
	if first("mnt") {
		for _, l := range lines("mountinfo", "\n") {
			if f := strings.Fields(l); len(f) > 4 {
				u.path(unescapeMount(f[4]), "a mount")
			}
		}
	}
	return failed
}

// unescapeMount undoes mountinfo's octal escapes.
func unescapeMount(s string) string {
	return strings.NewReplacer(`\040`, " ", `\011`, "\t", `\012`, "\n", `\134`, `\`).Replace(s)
}

// pidRuns reports whether the pid file name of dirfd names a running process.
func pidRuns(dirfd int, name string) (bool, error) {
	fd, err := unix.Openat(dirfd, name, unix.O_RDONLY|unix.O_NOFOLLOW|unix.O_NONBLOCK|unix.O_CLOEXEC, 0)
	if err != nil {
		return false, err // coverage-ignore: a /proc or pid file that fails in another way than by being gone or hidden
	} // coverage-ignore: a /proc or pid file that fails in another way than by being gone or hidden
	f := os.NewFile(uintptr(fd), name)
	defer f.Close()
	b := make([]byte, 64)
	n, _ := f.Read(b)
	words := strings.Fields(string(b[:n]))
	if len(words) == 0 {
		return false, nil
	}
	pid, err := strconv.Atoi(words[0])
	return err == nil && pid > 0 && !errors.Is(unix.Kill(pid, 0), unix.ESRCH), nil
}
