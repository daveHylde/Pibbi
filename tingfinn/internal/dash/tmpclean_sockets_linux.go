package dash

// The bound unix sockets by the file they are, from NETLINK_SOCK_DIAG.
// /proc/net/unix has only the name a socket was bound under, which a rename
// leaves behind (Qt's, KeePassXC's).

import (
	"encoding/binary"
	"errors"
	"fmt"
	"syscall"

	"golang.org/x/sys/unix"
)

const (
	udiagShowVFS    = 0x2 // UDIAG_SHOW_VFS of linux/unix_diag.h
	unixDiagVFS     = 1   // UNIX_DIAG_VFS: the file's inode and device
	sizeofUnixMsg   = 16  // struct unix_diag_msg
	sizeofUnixQuery = 24  // struct unix_diag_req
)

// listBoundSockets is the inodes of the socket files that sockets of this run's
// network namespace are bound to. An inode comes cut to 32 bits. The device
// named beside it is the file system's own, which is not the one stat gives on
// every file system (btrfs), so, as for locks, the inode alone tells.
func listBoundSockets() (map[uint32]bool, error) {
	fd, err := unix.Socket(unix.AF_NETLINK, unix.SOCK_RAW|unix.SOCK_CLOEXEC, unix.NETLINK_SOCK_DIAG)
	if err != nil {
		return nil, err // coverage-ignore: a kernel without netlink
	} // coverage-ignore: closes the branch above
	defer unix.Close(fd)
	if err := unix.SetsockoptTimeval(fd, unix.SOL_SOCKET, unix.SO_RCVTIMEO, &unix.Timeval{Sec: 5}); err != nil {
		return nil, err // coverage-ignore: an option every socket has
	} // coverage-ignore: closes the branch above
	ne := binary.NativeEndian
	req := make([]byte, unix.SizeofNlMsghdr+sizeofUnixQuery)
	ne.PutUint32(req, uint32(len(req)))
	ne.PutUint16(req[4:], unix.SOCK_DIAG_BY_FAMILY)
	ne.PutUint16(req[6:], unix.NLM_F_REQUEST|unix.NLM_F_DUMP)
	q := req[unix.SizeofNlMsghdr:]
	q[0] = unix.AF_UNIX
	ne.PutUint32(q[4:], ^uint32(0)) // all states
	ne.PutUint32(q[12:], udiagShowVFS)
	if err := unix.Sendto(fd, req, 0, &unix.SockaddrNetlink{Family: unix.AF_NETLINK}); err != nil {
		return nil, err // coverage-ignore: the kernel takes a well-formed request
	} // coverage-ignore: closes the branch above
	return readBound(func(b []byte) (int, int, error) {
		n, _, flags, _, err := unix.Recvmsg(fd, b, nil, 0)
		return n, flags, err
	})
}

// readBound reads the answer, one datagram for each call of recv, to its end.
// Anything short of the whole list is an error: a socket left out would have its
// file removed.
func readBound(recv func([]byte) (n, flags int, err error)) (map[uint32]bool, error) {
	short := func(why string) (map[uint32]bool, error) {
		return nil, fmt.Errorf("the list of bound sockets is cut short: %s", why)
	}
	ne := binary.NativeEndian
	bound, buf := map[uint32]bool{}, make([]byte, 1<<16)
	for {
		n, flags, err := recv(buf)
		if errors.Is(err, unix.EINTR) {
			continue // coverage-ignore: a signal during the read
		}
		if err != nil {
			return nil, fmt.Errorf("the bound sockets cannot be listed: %w", err)
		}
		if flags&unix.MSG_TRUNC != 0 {
			return short("a datagram did not fit")
		}
		msgs, err := syscall.ParseNetlinkMessage(buf[:n])
		if err != nil || len(msgs) == 0 {
			return short("a message is not whole")
		}
		for _, m := range msgs {
			if m.Header.Flags&unix.NLM_F_DUMP_INTR != 0 {
				return short("the sockets changed during it")
			}
			switch m.Header.Type {
			case unix.NLMSG_DONE, unix.NLMSG_ERROR:
				if len(m.Data) >= 4 {
					if no := int32(ne.Uint32(m.Data)); no != 0 {
						return nil, fmt.Errorf("the bound sockets cannot be listed: %w", unix.Errno(-no))
					}
				}
				if m.Header.Type == unix.NLMSG_ERROR {
					return short("an error without a number") // coverage-ignore: the kernel's errors have one
				} // coverage-ignore: closes the branch above
				return bound, nil
			}
			if len(m.Data) < sizeofUnixMsg {
				return short("a socket is not whole") // coverage-ignore: the kernel sends the whole struct
			} // coverage-ignore: closes the branch above
			// attributes: length, type, data, padded to 4 bytes
			for a := m.Data[sizeofUnixMsg:]; len(a) > 0; {
				size := 0
				if len(a) >= 4 {
					size = int(ne.Uint16(a))
				}
				if size < 4 || size > len(a) {
					return short("an attribute is not whole")
				}
				if ne.Uint16(a[2:]) == unixDiagVFS && size >= 12 {
					bound[ne.Uint32(a[4:])] = true
				}
				a = a[min((size+3)&^3, len(a)):]
			}
		}
	}
}
