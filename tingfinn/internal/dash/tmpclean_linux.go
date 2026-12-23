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
	cleanAfter = 6 * time.Hour // how long an entry is unchanged before it goes
	cleanLog   = "tmp-clean.log"
	// reading /proc takes near half a second on a busy machine, too long for
	// every one of thousands of removals: one that old at most is used again
	scanFresh = time.Second
)

// cleaning is one run.
type cleaning struct {
	Commands
	dry     bool
	out     []string
	use     *use
	scanned time.Time
	removed int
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

func (c Commands) clean(dry bool) (string, error) {
	if c.statTmp == nil {
		c.statTmp = statFS // coverage-ignore: the tests give made-up fullness, main.go none
	} // coverage-ignore: closes the branch above
	if c.unlink == nil {
		c.unlink = unix.Unlinkat
	}
	if c.fresh == 0 {
		c.fresh = scanFresh
	}
	if c.proc == "" {
		c.proc = "/proc"
	}
	if _, err := os.Stat(filepath.Join(c.proc, "self", "stat")); err != nil {
		return "", fmt.Errorf("tmp-clean: removed nothing: what processes use cannot be read: %w", err)
	}
	r := &cleaning{Commands: c, dry: dry, stay: map[string]int{}}
	if err := r.scan(); err != nil {
		return "", err
	}
	if err := r.leftovers(); err != nil {
		return "", fmt.Errorf("tmp-clean: %w", err) // coverage-ignore: the temp directory went between cleanRoot and here
	} // coverage-ignore: closes the branch above
	return r.report()
}

// scan reads anew what processes use.
func (r *cleaning) scan() error {
	u, err := scanUse(r.proc)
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
		return err
	}
	defer root.Close()
	names, err := root.Readdirnames(-1)
	if err != nil {
		return err // coverage-ignore: a directory that opens and then fails to read
	} // coverage-ignore: closes the branch above
	slices.Sort(names)
	for _, name := range names {
		r.entry(int(root.Fd()), name, filepath.Join(r.TmpRoot, name))
	}
	return nil
}

// entry judges the entry name of the directory dirfd and removes it when it is
// to go.
func (r *cleaning) entry(dirfd int, name, path string) {
	v, ok := r.judge(dirfd, name, path)
	if ok && v.remove && !r.dry {
		// use is checked again right before the removal
		if err := r.rescan(); err != nil {
			r.failed = append(r.failed, err) // coverage-ignore: /proc was just read
			return                           // coverage-ignore: /proc was just read
		} // coverage-ignore: closes the branch above
		v, ok = r.judge(dirfd, name, path)
	}
	if !ok {
		return
	}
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
		r.out = append(r.out, line("remove"))
	default:
		if err := r.remove(dirfd, name); err != nil {
			r.failed = append(r.failed, err)
			r.log("could not remove " + path + " : " + err.Error())
			return
		}
		r.removed++
		r.log(line("removed"))
	}
}

// judge looks at the entry name of dirfd; false when it is gone.
func (r *cleaning) judge(dirfd int, name, path string) (verdict, bool) {
	t := tree{use: r.use}
	if why := r.use.at[path]; why != "" {
		t.used(why)
	}
	if err := t.walk(dirfd, name); errors.Is(err, fs.ErrNotExist) {
		return verdict{}, false // coverage-ignore: removed by someone else during the run
	} else if err != nil {
		t.cannot(err)
	}
	v := verdict{size: t.size, age: r.Now().Sub(t.changed), why: t.why, kind: t.kind}
	if v.why != "" {
		return v, true
	}
	if v.age < cleanAfter {
		v.why = fmt.Sprintf("changed %s ago (limit %s)", span(v.age), span(cleanAfter))
		v.kind = "changed within the limit"
		return v, true
	}
	v.remove = true
	v.why = fmt.Sprintf("unchanged for %s (limit %s)", span(v.age), span(cleanAfter))
	return v, true
}

// tree is what the walk of an entry found: its size, its newest change and the
// first reason it must stay.
type tree struct {
	use       *use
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
		return &fs.PathError{Op: "stat", Path: name, Err: err}
	}
	t.size += st.Blocks * 512
	for _, ts := range []unix.Timespec{st.Mtim, st.Ctim} {
		if at := time.Unix(ts.Unix()); at.After(t.changed) {
			t.changed = at
		}
	}
	if st.Uid != uint32(os.Getuid()) {
		t.keep("another user's", "another user's file: "+name)
		return nil
	}
	if why := t.use.ids[fileID{uint64(st.Dev), st.Ino}]; why != "" {
		t.used(why)
	}
	switch st.Mode & unix.S_IFMT {
	case unix.S_IFSOCK:
		if t.use.sockets[name] {
			t.used("a socket")
		}
	case unix.S_IFREG:
		if name == "pid" || strings.HasSuffix(name, ".pid") {
			runs, err := pidRuns(dirfd, name)
			if err != nil {
				return err
			}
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
	if st.Uid != uint32(os.Getuid()) {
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
		return err
	}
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
	case r.removed == 0 && len(r.failed) == 0:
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
