package dash

// The user's own quota on a file system: a tmpfs can hold each user to a share
// of it, and a write then fails long before the file system is full.

import (
	"os"
	"unsafe"

	"golang.org/x/sys/unix"
)

// ifDqblk is the kernel's struct if_dqblk: the space limits in blocks of 1 KiB,
// the space used in bytes; a limit of 0 is none.
type ifDqblk struct {
	bhardlimit, bsoftlimit, curspace  uint64
	ihardlimit, isoftlimit, curinodes uint64
	btime, itime                      uint64
	valid                             uint32
	_                                 uint32 // the kernel pads to 72 bytes, Go on 32-bit ARM does not
}

// getUserQuota is QCMD(Q_GETQUOTA, USRQUOTA).
const getUserQuota = 0x800007 << 8

// quotactlFd is quotactl_fd(2): a tmpfs has no block device to name to quotactl.
var quotactlFd = func(fd uintptr, cmd uint32, uid int, q *ifDqblk) error {
	if _, _, errno := unix.Syscall6(unix.SYS_QUOTACTL_FD, fd, uintptr(cmd), uintptr(uid), uintptr(unsafe.Pointer(q)), 0, 0); errno != 0 {
		return errno
	}
	return nil // coverage-ignore: needs a file system with a user quota
}

func init() { userQuota = linuxQuota }

// linuxQuota is the own uid's quota on dir's file system; none where there is no
// quota, no such call or no permission.
func linuxQuota(dir string) quotaUse {
	f, err := os.Open(dir)
	if err != nil {
		return quotaUse{}
	}
	defer f.Close()
	var q ifDqblk
	if quotactlFd(f.Fd(), getUserQuota, os.Getuid(), &q) != nil {
		return quotaUse{}
	}
	return quotaUse{inodes: q.curinodes, inodeLimit: q.ihardlimit, space: q.curspace, spaceLimit: q.bhardlimit * 1024}
}
