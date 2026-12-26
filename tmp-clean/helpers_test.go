package main

import "strconv"

func startedAt(pid int) string {
	started, _ := processStart("/proc", strconv.Itoa(pid))
	return started
}

// inodes is a file system with p percent of its inodes used.
func inodes(p uint64) fsUse {
	return fsUse{files: 100, ffree: 100 - p, blocks: 100, bfree: 100, bavail: 100}
}
