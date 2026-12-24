package dash

// Every file system access of tmp-clean is relative to an open directory and
// follows no link (openDir, AT_SYMLINK_NOFOLLOW, unlinkat), so an entry swapped
// for a link while the run goes leads nowhere else.

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"golang.org/x/sys/unix"
)

const (
	cleanAfter  = 6 * time.Hour      // how long an entry of the temp directory is unchanged before it goes
	endedAfter  = 24 * time.Hour     // how long after its end a session's folder goes
	cleanFull   = time.Hour          // both, from tmpWarn percent full
	cacheUnused = 7 * 24 * time.Hour // how long a shared cache's file is unused before it goes
	cleanLog    = "tmp-clean.log"
	cleanLock   = "tmp-clean.lock"
	endedMark   = ".ended" // in a session folder: whose end was seen, and when
	// reading /proc takes near half a second on a busy machine, too long for
	// every one of thousands of removals: one that old at most is used again
	scanFresh = time.Second
)

// cleaning is one run.
type cleaning struct {
	Commands
	dry     bool
	full    bool
	out     []string
	use     *use
	scanned time.Time
	removed int
	cached  int            // shared caches a dry run would remove files of
	going   int64          // the size of what a dry run would remove
	stay    map[string]int // why entries stay → how many
	failed  []error
}

// verdict is what a run makes of one entry.
type verdict struct {
	remove    bool
	why, kind string // kind groups the reasons to stay
	size      int64
	age       time.Duration
}

func init() { runClean = Commands.clean }

// off is a run that was to remove and may not: it goes as a dry one and says in
// one line what that found.
func (c Commands) clean(dry, off bool) (string, error) {
	if c.statTmp == nil {
		c.statTmp = statFS // coverage-ignore: the tests give made-up fullness, main.go none
	} // coverage-ignore: closes the branch above
	if c.unlink == nil {
		c.unlink = unix.Unlinkat
	}
	if c.uid == 0 {
		c.uid = os.Getuid()
	}
	if c.fresh == 0 {
		c.fresh = scanFresh
	}
	if c.boundSockets == nil {
		c.boundSockets = listBoundSockets
	}
	if c.proc == "" {
		c.proc = "/proc"
	}
	if _, err := os.Stat(filepath.Join(c.proc, "self", "stat")); err != nil {
		return "", fmt.Errorf("tmp-clean: removed nothing: what processes use cannot be read: %w", err)
	}
	r := &cleaning{Commands: c, dry: dry || off, stay: map[string]int{}}
	if !r.dry {
		lock, err := r.lock()
		if errors.Is(err, unix.EWOULDBLOCK) {
			return "tmp-clean: another run is going", nil
		}
		if err != nil {
			return "", fmt.Errorf("tmp-clean: removed nothing: %w", err)
		}
		defer lock.Close()
	}
	if u, err := r.statTmp(r.TmpRoot); err == nil {
		t := tmpFull{}
		t.inodes, t.space = u.shares()
		t.qinodes, t.qspace = u.quota.shares()
		r.full = t.pct() >= tmpWarn
	}
	if err := r.scan(); err != nil {
		return "", err
	}
	if err := r.leftovers(); err != nil {
		return "", fmt.Errorf("tmp-clean: %w", err) // coverage-ignore: the temp directory went between cleanRoot and here
	} // coverage-ignore: closes the branch above
	r.inCache("tmp", r.sessions)
	r.inCache("shared", r.caches)
	if off {
		return fmt.Sprintf("tmp-clean: deleting is off (\"pibbi\": {\"tmpClean\": true} in %s turns it on): %d entries, %s, would be removed; -n lists them",
			cleanSettings(), r.removed+r.cached, byteSize(r.going)), nil
	}
	return r.report()
}

// lock is held by the one run that removes, until it ends.
func (r *cleaning) lock() (*os.File, error) {
	dir := filepath.Join(r.CacheDir, "pibbi")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(filepath.Join(dir, cleanLock), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, err
	}
	if err := unix.Flock(int(f.Fd()), unix.LOCK_EX|unix.LOCK_NB); err != nil {
		f.Close()
		return nil, err
	}
	return f, nil
}

// limit is how long something stays that would stay for normal.
func (r *cleaning) limit(normal time.Duration) time.Duration {
	if r.full {
		return cleanFull
	}
	return normal
}

// sessions judges the session folders, the directories in the root dir.
func (r *cleaning) sessions(dir *os.File, path string, names []string) {
	for _, name := range names {
		var st unix.Stat_t
		if unix.Fstatat(int(dir.Fd()), name, &st, unix.AT_SYMLINK_NOFOLLOW) == nil && st.Mode&unix.S_IFMT == unix.S_IFDIR {
			r.entry(int(dir.Fd()), name, filepath.Join(path, name), true)
		}
	}
}

// inCache runs each on pibbi/sub of the cache directory, reached without
// following a link: what one would lead to is not tmp-clean's to remove.
func (r *cleaning) inCache(sub string, each func(dir *os.File, path string, names []string)) {
	path := filepath.Join(r.CacheDir, "pibbi", sub)
	err := func() error {
		dir, err := os.Open(r.CacheDir)
		if err != nil {
			return err // coverage-ignore: it was there a moment ago
		} // coverage-ignore: closes the branch above
		defer func() { dir.Close() }()
		for _, name := range []string{"pibbi", sub} {
			next, err := openDir(int(dir.Fd()), name)
			if err != nil {
				return err
			}
			dir.Close()
			dir = next
		}
		names, err := readNames(dir)
		if err != nil {
			return err // coverage-ignore: a directory that opens and then fails to read
		} // coverage-ignore: closes the branch above
		each(dir, path, names)
		return nil
	}()
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		r.fail(path, err)
	}
}

func readNames(dir *os.File) ([]string, error) {
	names, err := dir.Readdirnames(-1)
	slices.Sort(names)
	return names, err
}

// unused is what a shared cache has that was not used for cacheUnused.
type unused struct {
	files  int
	size   int64
	oldest time.Duration
}

// caches removes the shared caches' unused files, one line for each cache.
// Every directory stays.
func (r *cleaning) caches(dir *os.File, path string, names []string) {
	for _, name := range names {
		var u unused
		p := filepath.Join(path, name)
		if err := r.cache(int(dir.Fd()), name, &u); err != nil {
			r.fail(p, err)
		}
		why := fmt.Sprintf("%d files unused for %s", u.files, span(cacheUnused))
		switch {
		case u.files > 0 && r.dry:
			r.cached++
			r.going += u.size
			r.out = append(r.out, fmt.Sprintf("remove %s  %s  %s  %s", p, byteSize(u.size), span(u.oldest), why))
		case u.files > 0:
			r.log(fmt.Sprintf("removed %s  %s  %s  %s", p, byteSize(u.size), span(u.oldest), why))
		case r.dry:
			r.out = append(r.out, fmt.Sprintf("keep %s  no file unused for %s", p, span(cacheUnused)))
		}
	}
}

// cache adds to u, and removes unless this is a dry run, what of name in dirfd
// was not read or changed for cacheUnused and is not in use.
func (r *cleaning) cache(dirfd int, name string, u *unused) error {
	var st unix.Stat_t
	if err := unix.Fstatat(dirfd, name, &st, unix.AT_SYMLINK_NOFOLLOW); errors.Is(err, unix.ENOENT) {
		return nil // coverage-ignore: removed by someone else during the run
	} else if err != nil {
		return &fs.PathError{Op: "stat", Path: name, Err: err} // coverage-ignore: the directory it is in was just read
	} // coverage-ignore: closes the branch above
	if st.Uid != uint32(r.uid) {
		return nil // coverage-ignore: needs a second user
	} // coverage-ignore: closes the branch above
	if st.Mode&unix.S_IFMT == unix.S_IFDIR {
		dir, err := openDir(dirfd, name)
		if err != nil {
			return err // coverage-ignore: a directory or file that was just read
		} // coverage-ignore: a directory or file that was just read
		defer dir.Close()
		names, err := readNames(dir)
		if err != nil {
			return err // coverage-ignore: a directory that opens and then fails to read
		} // coverage-ignore: closes the branch above
		var failed []error
		for _, n := range names {
			failed = append(failed, r.cache(int(dir.Fd()), n, u))
		}
		return errors.Join(failed...)
	}
	age := r.Now().Sub(newest(st.Atim, st.Mtim, st.Ctim))
	if age < cacheUnused {
		return nil
	}
	if !r.dry {
		if err := r.rescan(); err != nil {
			return err // coverage-ignore: /proc was just read
		} // coverage-ignore: closes the branch above
	}
	// a socket file that may be bound, for all that is known, stays
	if r.use.of(&st) != "" || st.Mode&unix.S_IFMT == unix.S_IFSOCK && r.use.unbound != nil {
		return nil
	}
	if !r.dry {
		if err := r.unlink(dirfd, name, 0); err != nil && !errors.Is(err, unix.ENOENT) {
			return &fs.PathError{Op: "remove", Path: name, Err: err}
		}
	}
	u.files++
	u.size += st.Blocks * 512
	u.oldest = max(u.oldest, age)
	return nil
}

func newest(times ...unix.Timespec) time.Time {
	var out time.Time
	for _, ts := range times {
		if at := time.Unix(ts.Unix()); at.After(out) {
			out = at
		}
	}
	return out
}

// scan reads anew what processes use.
func (r *cleaning) scan() error {
	u, err := scanUse(r.proc, r.boundSockets)
	if err != nil {
		return fmt.Errorf("tmp-clean: removed nothing: what processes use cannot be read: %w", err)
	}
	r.use, r.scanned = u, time.Now()
	return nil
}

// rescan reads it again when the last reading is no longer fresh.
func (r *cleaning) rescan() error {
	if time.Since(r.scanned) < r.fresh {
		return nil
	}
	return r.scan()
}

// leftovers judges and removes the entries of the temp directory.
func (r *cleaning) leftovers() error {
	root, err := os.Open(r.TmpRoot)
	if err != nil {
		return err // coverage-ignore: a directory or file that was just read
	} // coverage-ignore: a directory or file that was just read
	defer root.Close()
	names, err := readNames(root)
	if err != nil {
		return err // coverage-ignore: a directory that opens and then fails to read
	} // coverage-ignore: closes the branch above
	for _, name := range names {
		r.entry(int(root.Fd()), name, filepath.Join(r.TmpRoot, name), false)
	}
	return nil
}

// fail notes what could not be removed; the run goes on and ends non-zero.
func (r *cleaning) fail(path string, err error) {
	r.failed = append(r.failed, fmt.Errorf("%s: %w", path, err))
	line := "could not remove " + path + " : " + err.Error()
	if r.dry {
		r.out = append(r.out, line) // coverage-ignore: a dry run fails only on a directory that cannot be opened
		return                      // coverage-ignore: as above
	} // coverage-ignore: closes the branch above
	r.log(line)
}

// entry judges the entry name of the directory dirfd, a session folder or not,
// and removes it when it is to go.
func (r *cleaning) entry(dirfd int, name, path string, session bool) {
	v, ok := r.judge(dirfd, name, path, session)
	if ok && v.remove && !r.dry {
		// use is checked again right before the removal
		if err := r.rescan(); err != nil {
			r.failed = append(r.failed, err) // coverage-ignore: /proc was just read
			return                           // coverage-ignore: /proc was just read
		} // coverage-ignore: closes the branch above
		v, ok = r.judge(dirfd, name, path, session)
	}
	if !ok {
		return // coverage-ignore: a directory or file that was just read
	} // coverage-ignore: a directory or file that was just read
	line := func(verb string) string {
		return fmt.Sprintf("%s %s  %s  %s  %s", verb, path, byteSize(v.size), span(v.age), v.why)
	}
	switch {
	case !v.remove:
		r.stay[v.kind]++
		if r.dry {
			r.out = append(r.out, line("keep"))
		}
	case r.dry:
		r.removed++
		r.going += v.size
		r.out = append(r.out, line("remove"))
	default:
		if err := r.remove(dirfd, name); err != nil {
			r.fail(path, err)
			return
		}
		r.removed++
		r.log(line("removed"))
	}
}

// judge looks at the entry name of dirfd; false when it is gone. A session
// folder with a readable owner record goes by its session's end, one whose
// record or process cannot be read stays, and everything else goes by its last
// change.
func (r *cleaning) judge(dirfd int, name, path string, session bool) (verdict, bool) {
	t := tree{use: r.use, uid: uint32(r.uid)}
	after := cleanAfter
	if session {
		after = endedAfter
	}
	if why := r.use.at[path]; why != "" {
		t.used(why)
	}
	if err := t.walk(dirfd, name); errors.Is(err, fs.ErrNotExist) {
		return verdict{}, false // coverage-ignore: removed by someone else during the run
	} else if err != nil {
		t.cannot(err)
	}
	if r.walked != nil {
		r.walked(path)
	}
	// the record is read after the walk, which takes long for a big folder: the
	// session may have been resumed during it
	var owner sessionTmp
	ended, known := false, false
	if session {
		owner = readSessionTmp(path)
		var err error
		ended, err = owner.check(r.proc)
		switch known = err == nil; {
		case known && !ended:
			t.kind, t.why = "of a running session", "its session runs" // before what it uses
		case !known && !errors.Is(err, fs.ErrNotExist):
			t.cannot(err)
		}
	}
	now := r.Now()
	since := t.changed
	if known && ended {
		var err error
		if since, err = r.endSeen(dirfd, name, owner); err != nil {
			t.cannot(err) // coverage-ignore: the user's own folder that was just read
		} // coverage-ignore: closes the branch above
	}
	v := verdict{size: t.size, age: now.Sub(since), why: t.why, kind: t.kind}
	if v.why != "" {
		return v, true
	}
	limit := r.limit(after)
	young, old, kind := "changed %s ago", "unchanged for %s", "changed within the limit"
	if known {
		young, old, kind = "session ended %s ago", "session ended %s ago", "ended within the limit"
	}
	v.remove = v.age >= limit
	if v.why = young; v.remove {
		v.why = old
	}
	v.why, v.kind = fmt.Sprintf(v.why+" (limit %s)", span(v.age), span(limit)), kind
	return v, true
}

// endSeen is when the end of owner's session was first seen: now, noted in the
// folder name of dirfd unless this is a dry run. A resumed session rewrites its
// record, so a note of an earlier owner counts no more.
func (r *cleaning) endSeen(dirfd int, name string, owner sessionTmp) (time.Time, error) {
	now := r.Now()
	dir, err := openDir(dirfd, name)
	if err != nil {
		return now, err // coverage-ignore: the folder was just read
	} // coverage-ignore: closes the branch above
	defer dir.Close()
	fd := int(dir.Fd())
	whose := fmt.Sprintf("%d %s", owner.PID, owner.Started)
	if f, err := unix.Openat(fd, endedMark, unix.O_RDONLY|unix.O_NOFOLLOW|unix.O_NONBLOCK|unix.O_CLOEXEC, 0); err == nil {
		mark := os.NewFile(uintptr(f), endedMark)
		defer mark.Close()
		var pid, started string
		var at int64
		if _, err := fmt.Fscan(mark, &pid, &started, &at); err == nil && pid+" "+started == whose {
			return time.Unix(at, 0), nil
		}
	}
	if r.dry {
		return now, nil
	}
	const tmp = endedMark + ".tmp"
	_ = unix.Unlinkat(fd, tmp, 0)
	f, err := unix.Openat(fd, tmp, unix.O_WRONLY|unix.O_CREAT|unix.O_EXCL|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0o600)
	if err != nil {
		return now, err // coverage-ignore: the user's own folder
	} // coverage-ignore: closes the branch above
	mark := os.NewFile(uintptr(f), tmp)
	_, err = fmt.Fprintln(mark, whose, now.Unix())
	if err = errors.Join(err, mark.Close()); err != nil {
		return now, err // coverage-ignore: a full disk
	} // coverage-ignore: closes the branch above
	return now, unix.Renameat(fd, tmp, fd, endedMark)
}

// tree is what the walk of an entry found: its size, its newest change and the
// first reason it must stay.
type tree struct {
	use       *use
	uid       uint32
	size      int64
	changed   time.Time
	why, kind string
}

func (t *tree) keep(kind, why string) {
	if t.why == "" {
		t.kind, t.why = kind, why
	}
}

func (t *tree) used(why string) { t.keep("in use", "in use: "+why) }

func (t *tree) cannot(err error) { t.keep("cannot be checked", "cannot be checked: "+err.Error()) }

// walk reads name of dirfd and all below it, links not followed.
func (t *tree) walk(dirfd int, name string) error {
	var st unix.Stat_t
	if err := unix.Fstatat(dirfd, name, &st, unix.AT_SYMLINK_NOFOLLOW); err != nil {
		return &fs.PathError{Op: "stat", Path: name, Err: err} // coverage-ignore: a directory or file that was just read
	} // coverage-ignore: a directory or file that was just read
	t.size += st.Blocks * 512
	if at := newest(st.Mtim, st.Ctim); at.After(t.changed) {
		t.changed = at
	}
	if st.Uid != t.uid {
		t.keep("another user's", "another user's file: "+name)
		return nil
	}
	if why := t.use.of(&st); why != "" {
		t.used(why)
	}
	switch st.Mode & unix.S_IFMT {
	case unix.S_IFSOCK:
		if t.use.sockets[name] {
			t.used("a socket")
		}
		if t.use.unbound != nil {
			t.cannot(t.use.unbound)
		}
	case unix.S_IFREG:
		// a lock file names its holder too, as an X server's /tmp/.X0-lock
		if name == "pid" || strings.HasSuffix(name, ".pid") || strings.HasSuffix(name, "lock") {
			runs, err := pidRuns(dirfd, name)
			if err != nil {
				return err // coverage-ignore: a directory or file that was just read
			} // coverage-ignore: a directory or file that was just read
			if runs {
				t.used("a pid file whose process runs")
			}
		}
	}
	if st.Mode&unix.S_IFMT != unix.S_IFDIR {
		return nil
	}
	dir, err := openDir(dirfd, name)
	if err != nil {
		return err
	}
	defer dir.Close()
	names, err := dir.Readdirnames(-1)
	if err != nil {
		return err // coverage-ignore: a directory that opens and then fails to read
	} // coverage-ignore: closes the branch above
	for _, n := range names {
		if err := t.walk(int(dir.Fd()), n); err != nil && !errors.Is(err, fs.ErrNotExist) {
			t.cannot(err)
		}
	}
	return nil
}

// openDir opens the directory name in dirfd, following no link and crossing no
// mount (openat2).
func openDir(dirfd int, name string) (*os.File, error) {
	fd, err := unix.Openat2(dirfd, name, &unix.OpenHow{
		Flags:   unix.O_RDONLY | unix.O_DIRECTORY | unix.O_NOFOLLOW | unix.O_CLOEXEC,
		Resolve: unix.RESOLVE_BENEATH | unix.RESOLVE_NO_SYMLINKS | unix.RESOLVE_NO_XDEV,
	})
	if err != nil {
		return nil, &fs.PathError{Op: "open", Path: name, Err: err}
	}
	return os.NewFile(uintptr(fd), name), nil
}

// remove takes name of dirfd and all below it away, leaving what is not the
// user's and every directory that still holds something.
func (r *cleaning) remove(dirfd int, name string) error {
	var st unix.Stat_t
	if err := unix.Fstatat(dirfd, name, &st, unix.AT_SYMLINK_NOFOLLOW); errors.Is(err, unix.ENOENT) {
		return nil // coverage-ignore: removed by someone else during the run
	} else if err != nil {
		return &fs.PathError{Op: "stat", Path: name, Err: err} // coverage-ignore: the directory it is in was just read
	} // coverage-ignore: closes the branch above
	if st.Uid != uint32(r.uid) {
		return fmt.Errorf("%s is another user's", name) // coverage-ignore: needs a second user
	} // coverage-ignore: closes the branch above
	flags := 0
	if st.Mode&unix.S_IFMT == unix.S_IFDIR {
		flags = unix.AT_REMOVEDIR
		if err := r.removeIn(dirfd, name, st.Mode); err != nil {
			return err
		}
	}
	if err := r.unlink(dirfd, name, flags); err != nil && !errors.Is(err, unix.ENOENT) {
		return &fs.PathError{Op: "remove", Path: name, Err: err}
	}
	return nil
}

// removeIn empties the directory name of dirfd. A read-only one of the user's
// own (a module cache) is made writable first.
func (r *cleaning) removeIn(dirfd int, name string, mode uint32) error {
	dir, err := openDir(dirfd, name)
	if err != nil {
		return err // coverage-ignore: a directory or file that was just read
	} // coverage-ignore: a directory or file that was just read
	defer dir.Close()
	if mode&0o700 != 0o700 {
		if err := unix.Fchmod(int(dir.Fd()), mode&0o7777|0o700); err != nil {
			return &fs.PathError{Op: "chmod", Path: name, Err: err} // coverage-ignore: the user's own directory
		} // coverage-ignore: closes the branch above
	}
	names, err := dir.Readdirnames(-1)
	if err != nil {
		return err // coverage-ignore: a directory that opens and then fails to read
	} // coverage-ignore: closes the branch above
	slices.Sort(names)
	var failed []error
	for _, n := range names {
		failed = append(failed, r.remove(int(dir.Fd()), n))
	}
	return errors.Join(failed...)
}

// log writes a real run's line to the output and to the log in the cache
// directory, where the board's runs are read; a log over 1 MiB starts again,
// the old one kept beside it.
func (r *cleaning) log(line string) {
	r.out = append(r.out, line)
	path := filepath.Join(r.CacheDir, "pibbi", cleanLog)
	if i, err := os.Stat(path); err == nil && i.Size() > 1<<20 {
		_ = os.Rename(path, path+".old")
	}
	_ = os.MkdirAll(filepath.Dir(path), 0o700)
	if f, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600); err == nil {
		fmt.Fprintln(f, r.Now().Format(time.RFC3339), line)
		f.Close()
	}
}

// report is what the command prints, and an error when something could not be
// removed.
func (r *cleaning) report() (string, error) {
	out := r.out
	switch {
	case r.dry:
		stay, why := 0, []string{}
		for kind, n := range r.stay {
			stay += n
			why = append(why, fmt.Sprintf("%d %s", n, kind))
		}
		slices.Sort(why)
		out = append(out, fmt.Sprintf("dry run: %d would be removed, %d stay (%s)", r.removed, stay, strings.Join(why, ", ")))
	case len(out) == 0:
		out = append(out, "tmp-clean: nothing to remove")
	}
	var err error
	if len(r.failed) > 0 {
		err = fmt.Errorf("tmp-clean: %d could not be removed, the first: %w", len(r.failed), r.failed[0])
	}
	return strings.Join(out, "\n"), err
}

func byteSize(n int64) string {
	for i, unit := range []string{"GiB", "MiB", "KiB"} {
		if size := int64(1) << (30 - 10*i); n >= size {
			return fmt.Sprintf("%.1f %s", float64(n)/float64(size), unit)
		}
	}
	return fmt.Sprintf("%d B", n)
}

func span(d time.Duration) string {
	switch {
	case d >= 48*time.Hour:
		return fmt.Sprintf("%d d", int(d.Hours())/24)
	case d >= time.Hour:
		return fmt.Sprintf("%d h", int(d.Hours()))
	}
	return fmt.Sprintf("%d min", max(0, mins(d)))
}
