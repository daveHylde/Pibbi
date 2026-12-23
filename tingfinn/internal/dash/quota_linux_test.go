package dash

import (
	"os"
	"syscall"
	"testing"
)

// The quota call is faked: the machine running this may have no quota.
func TestStatfsReadsTheUsersQuota(t *testing.T) {
	real := quotactlFd
	defer func() { quotactlFd = real }()
	quotactlFd = func(_ uintptr, cmd uint32, uid int, q *ifDqblk) error {
		if cmd != 0x80000700 || uid != os.Getuid() {
			t.Errorf("asked %#x for uid %d", cmd, uid)
		}
		*q = ifDqblk{bhardlimit: 100, curspace: 51200, ihardlimit: 40, curinodes: 4}
		return nil
	}
	m := New(nil, "o/r", "", "")
	dir := t.TempDir()
	// the space limit is in blocks of 1 KiB
	want := quotaUse{inodes: 4, inodeLimit: 40, space: 51200, spaceLimit: 102400}
	if u, err := m.statTmp(dir); err != nil || u.quota != want {
		t.Errorf("quota = %+v, %v, want %+v", u.quota, err, want)
	}
	// no quota, no such call or no permission: as without one
	for _, errno := range []syscall.Errno{syscall.ESRCH, syscall.ENOSYS, syscall.EPERM} {
		quotactlFd = func(uintptr, uint32, int, *ifDqblk) error { return errno }
		if u, err := m.statTmp(dir); err != nil || u.quota != (quotaUse{}) {
			t.Errorf("%v: quota = %+v, %v", errno, u.quota, err)
		}
	}
	if q := linuxQuota(dir + "/gone"); q != (quotaUse{}) {
		t.Errorf("missing directory: %+v", q)
	}
	if err := real(^uintptr(0), getUserQuota, os.Getuid(), &ifDqblk{}); err == nil {
		t.Error("real: a bad descriptor is not refused")
	}
	// the real call answers or refuses without harm
	quotactlFd = real
	if _, err := m.statTmp(dir); err != nil {
		t.Errorf("real: %v", err)
	}
}
