package main

import "errors"

// Percent of the temp file system used from which a run cleans harder.
const tmpWarn = 80

// fsUse is a file system's inodes and blocks, as statfs counts them, and the
// user's own quota on it.
type fsUse struct {
	files, ffree, blocks, bfree, bavail uint64
	bsize                               uint64
	quota                               quotaUse
}

// quotaUse is what the user's files take of their hard limits, inodes and bytes;
// a limit of 0 is none.
type quotaUse struct{ inodes, inodeLimit, space, spaceLimit uint64 }

// userQuota reads the user's quota on dir's file system. Only Linux is read
// (quota_linux.go).
var userQuota = func(string) quotaUse { // coverage-ignore: replaced on Linux, where the tests run
	return quotaUse{} // coverage-ignore: replaced on Linux, where the tests run
} // coverage-ignore: closes the default above

// statFS reads dir's file system. It cannot be read where no file of this
// package replaces it (tmpfs_unix.go: Linux and macOS), and
// a run is then not harder.
var statFS = func(string) (fsUse, error) { // coverage-ignore: replaced on Linux, where the tests run
	return fsUse{}, errors.ErrUnsupported // coverage-ignore: replaced on Linux, where the tests run
} // coverage-ignore: closes the default above

// shares are the percent used of inodes and of space, as df counts them; 0 for
// one the file system does not count.
func (u fsUse) shares() (inodes, space int) {
	share := func(used, free uint64) int {
		if used+free == 0 {
			return 0
		}
		return int(used * 100 / (used + free))
	}
	return share(u.files-u.ffree, u.ffree), share(u.blocks-u.bfree, u.bavail)
}

// shares are the percent of its hard limits the user's files take; 0 for none.
func (q quotaUse) shares() (inodes, space int) {
	share := func(used, limit uint64) int {
		if limit == 0 {
			return 0
		}
		return int(min(used, limit) * 100 / limit)
	}
	return share(q.inodes, q.inodeLimit), share(q.space, q.spaceLimit)
}

type tmpFull struct {
	inodes, space int
	// the shares of the user's quota
	qinodes, qspace int
}

func (t tmpFull) pct() int { return max(t.inodes, t.space, t.qinodes, t.qspace) }
