package dash

// What a directory's entries take: walked only when the board has a use for it,
// as there can be very many.

import (
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"syscall"
	"time"
)

// entryUse is what one entry of a directory takes: the bytes its files occupy
// and how many files and folders it is.
type entryUse struct {
	name         string
	bytes, files uint64
	mod          time.Time
}

// measureDir walks the entries of dir that want names (nil = all), in batches.
// Links are not followed and other file systems are not entered; what is
// removed or unreadable meanwhile is left out.
func measureDir(dir string, want func(name string) bool) ([]entryUse, error) {
	f, err := os.Open(dir)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	root, err := f.Stat()
	if err != nil {
		return nil, err // coverage-ignore: an open directory that cannot be read
	} // coverage-ignore: closes the branch above
	dev := root.Sys().(*syscall.Stat_t).Dev
	var out []entryUse
	for {
		entries, err := f.ReadDir(1000)
		for _, e := range entries {
			if want != nil && !want(e.Name()) {
				continue
			}
			info, err := e.Info()
			if err != nil {
				continue // coverage-ignore: removed while listing
			} // coverage-ignore: closes the branch above
			u := entryUse{name: e.Name(), mod: info.ModTime()}
			filepath.WalkDir(filepath.Join(dir, e.Name()), func(_ string, d fs.DirEntry, err error) error {
				if err != nil {
					return nil
				}
				i, err := d.Info()
				if err != nil {
					return nil // coverage-ignore: removed while walking
				} // coverage-ignore: closes the branch above
				s, ok := i.Sys().(*syscall.Stat_t)
				if ok && s.Dev != dev {
					return fs.SkipDir // coverage-ignore: a mount needs root
				} // coverage-ignore: closes the branch above
				u.files++
				if ok {
					u.bytes += uint64(s.Blocks) * 512
				}
				return nil
			})
			out = append(out, u)
		}
		if err == io.EOF {
			return out, nil
		}
		if err != nil {
			return out, err // coverage-ignore: a directory that opens and then fails to read
		} // coverage-ignore: closes the branch above
	}
}
