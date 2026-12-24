//go:build linux || darwin

package dash

import "syscall"

func init() { statFS = statfs }

// statfs reads dir's file system.
func statfs(dir string) (fsUse, error) {
	var s syscall.Statfs_t
	if err := syscall.Statfs(dir, &s); err != nil {
		return fsUse{}, err
	}
	return fsUse{files: uint64(s.Files), ffree: uint64(s.Ffree), blocks: uint64(s.Blocks), bfree: uint64(s.Bfree), bavail: uint64(s.Bavail), bsize: uint64(s.Bsize), quota: userQuota(dir)}, nil
}
