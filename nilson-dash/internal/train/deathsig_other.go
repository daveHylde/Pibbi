//go:build !linux

package train

import "syscall"

// dieWithParent is Linux-only; elsewhere a train outlives a killed nilson-dash.
func dieWithParent(*syscall.SysProcAttr) {}
