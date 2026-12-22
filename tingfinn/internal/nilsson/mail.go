package nilsson

import (
	"fmt"
	"math/rand"
	"os"
	"path/filepath"
	"time"
)

// MailRoot is the folder holding herr-nilsson's mailboxes, the one mail.sh uses:
// ${XDG_STATE_HOME:-~/.local/state}/herr-nilsson/mail.
func MailRoot() string {
	state := os.Getenv("XDG_STATE_HOME")
	if state == "" {
		home, _ := os.UserHomeDir()
		state = filepath.Join(home, ".local", "state")
	}
	return filepath.Join(state, "herr-nilsson", "mail")
}

// DispatchLog is where tingfinn appends repo's ("owner/name") dispatcher
// output: beside dispatch.sh's own state, named for the herr-nilsson it
// reports to.
func DispatchLog(repo string) string {
	return filepath.Join(filepath.Dir(MailRoot()), "dispatch", NilssonAgent(repo)+".log")
}

// Send drops text into name's mailbox when name has claimed one (mail.sh claim),
// so it reaches the agent as a message once it is idle instead of being typed
// into its input field. delivered is false when name has no mailbox: the caller falls
// back to herdr agent prompt.
func Send(name, text string) (delivered bool, err error) {
	dir := filepath.Join(MailRoot(), name)
	if _, err := os.Stat(filepath.Join(dir, "pane")); err != nil {
		return false, nil
	}
	file := fmt.Sprintf("%d.%d.%d.msg", time.Now().UnixNano(), os.Getpid(), rand.Intn(32768))
	tmp := filepath.Join(dir, "tmp", file)
	if err := os.WriteFile(tmp, []byte(text), 0o644); err != nil {
		return false, err
	}
	if err := os.Rename(tmp, filepath.Join(dir, "new", file)); err != nil {
		os.Remove(tmp)
		return false, err
	}
	return true, nil
}
