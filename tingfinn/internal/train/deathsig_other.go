//go:build !linux

package train

import "syscall"

// dieWithParent is Linux-only; elsewhere a train outlives a killed tingfinn.
func dieWithParent(*syscall.SysProcAttr) {}
