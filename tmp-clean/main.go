// tmp-clean removes old leftovers in the temp directory; README.md has the rules.
package main

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

// Commands holds what a run is given; the unexported fields are for tests.
type Commands struct {
	// TmpRoot is the temp directory to clean, CacheDir the user's cache
	// directory. Empty is refused: only main names the machine's own.
	TmpRoot, CacheDir string
	Now               func() time.Time
	statTmp           func(string) (fsUse, error)
	unlink            func(dirfd int, name string, flags int) error
	uid               int
	fresh             time.Duration
	boundSockets      func() (map[uint32]bool, error)
	proc              string
	walked            func(path string) // after an entry is walked
}

func main() { // coverage-ignore: main has no test
	c := Commands{TmpRoot: "/tmp", Now: time.Now} // coverage-ignore: main has no test
	c.CacheDir, _ = os.UserCacheDir()             // coverage-ignore: main has no test
	out, err := c.tmpClean(os.Args[1:])           // coverage-ignore: main has no test
	if out != "" {                                // coverage-ignore: main has no test
		fmt.Println(out) // coverage-ignore: main has no test
	} // coverage-ignore: main has no test
	if err != nil { // coverage-ignore: main has no test
		fmt.Fprintln(os.Stderr, err) // coverage-ignore: main has no test
		os.Exit(1)                   // coverage-ignore: main has no test
	} // coverage-ignore: main has no test
}

// agentDir is pi's config directory.
func agentDir() string {
	if dir := os.Getenv("PI_CODING_AGENT_DIR"); dir != "" {
		return dir
	}
	home, _ := os.UserHomeDir() // none: no files
	return filepath.Join(home, ".pi", "agent")
}

func mins(d time.Duration) int { return int(d / time.Minute) }

// processStart is pid's start time in proc, "" when there is no such process.
func processStart(proc, pid string) (string, error) {
	b, err := os.ReadFile(filepath.Join(proc, pid, "stat"))
	if errors.Is(err, fs.ErrNotExist) || errors.Is(err, syscall.ESRCH) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	// `pid (comm) state …`, where comm may hold spaces and parentheses.
	f := strings.Fields(string(b)[strings.LastIndexByte(string(b), ')')+1:])
	switch {
	case len(f) > 0 && (f[0] == "Z" || f[0] == "X"):
		return "", nil
	case len(f) < 20:
		return "", fmt.Errorf("the stat of process %s is cut off", pid)
	}
	return f[19], nil
}
