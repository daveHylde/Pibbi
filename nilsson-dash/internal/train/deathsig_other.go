//go:build !linux

package train

import "syscall"

// dieWithParent is Linux-only; elsewhere a train outlives a killed nilsson-dash.
func dieWithParent(*syscall.SysProcAttr) {}
