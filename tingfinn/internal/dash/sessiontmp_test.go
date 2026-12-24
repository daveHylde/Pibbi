package dash

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestSessionTmpFoldersTellWhoseSessionHasEnded(t *testing.T) {
	root := sessionTmpRoot(t.TempDir())
	folder := func(name, record string) {
		dir := filepath.Join(root, name)
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatal(err)
		}
		if record == "" {
			return
		}
		if err := os.WriteFile(filepath.Join(dir, ".owner.json"), []byte(record), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	gone := exec.Command("true")
	if err := gone.Run(); err != nil {
		t.Fatal(err)
	}
	me := os.Getpid()
	folder("alive", fmt.Sprintf(`{"session":"a","pid":%d,"started":%q}`, me, startedAt(me)))
	folder("crash", fmt.Sprintf(`{"session":"b","pid":%d,"started":"1"}`, gone.Process.Pid))
	folder("again", fmt.Sprintf(`{"session":"c","pid":%d,"started":"1"}`, me)) // the pid is another process's now
	folder("broke", `{"session":`)
	folder("fresh", "")
	if err := os.WriteFile(filepath.Join(root, "file"), nil, 0o600); err != nil {
		t.Fatal(err)
	}

	got := map[string]string{}
	for _, s := range sessionTmps(root) {
		ended, known := s.ended()
		got[filepath.Base(s.Path)] = fmt.Sprintf("%s ended=%v known=%v", s.Session, ended, known)
	}
	want := map[string]string{
		"alive": "a ended=false known=true",
		"crash": "b ended=true known=true",
		"again": "c ended=true known=true",
		"broke": " ended=false known=false",
		"fresh": " ended=false known=false",
	}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Errorf("got %v\nwant %v", got, want)
	}
}

func TestSessionTmpWithoutAProcSaysNothingOfTheSession(t *testing.T) {
	s := sessionTmp{PID: 1, Started: "1"}
	if ended, err := s.check(t.TempDir()); err == nil || errors.Is(err, fs.ErrNotExist) {
		t.Errorf("ended=%v, %v", ended, err)
	}
}
