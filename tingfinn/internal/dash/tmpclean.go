package dash

// `tingfinn tmp-clean` removes old leftovers in the temp directory; README.md
// ("Cleaning /tmp") has the rules. The command knows no directory of its own:
// main.go gives it both roots.

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"path/filepath"
)

// runClean does the run. Only Linux says what processes use, so only there is
// anything removed (tmpclean_linux.go).
var runClean = func(Commands, bool) (string, error) { // coverage-ignore: replaced on Linux, where the tests run
	return "", errors.New("tmp-clean: removed nothing: only Linux says what processes use") // coverage-ignore: replaced on Linux, where the tests run
} // coverage-ignore: closes the default above

// tmpClean runs `tmp-clean`.
func (c Commands) tmpClean(args []string) (string, error) {
	var dry bool
	fs := flag.NewFlagSet("tmp-clean", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	fs.BoolVar(&dry, "n", false, "")
	fs.BoolVar(&dry, "dry-run", false, "")
	if err := fs.Parse(args); err != nil {
		return "", fmt.Errorf("tmp-clean: %w", err)
	}
	if fs.NArg() > 0 {
		return "", fmt.Errorf("tmp-clean: unexpected %q", fs.Arg(0))
	}
	var err error
	for _, root := range []*string{&c.TmpRoot, &c.CacheDir} {
		if *root, err = cleanRoot(*root); err != nil {
			return "", fmt.Errorf("tmp-clean: %w", err)
		}
	}
	return runClean(c, dry)
}

// cleanRoot is dir with its links resolved, when it is one tmp-clean may work
// in: an absolute path other than /.
func cleanRoot(dir string) (string, error) {
	bad := errors.New("needs an absolute directory other than /, not " + fmt.Sprintf("%q", dir))
	if !filepath.IsAbs(dir) || filepath.Clean(dir) == "/" {
		return "", bad
	}
	real, err := filepath.EvalSymlinks(dir)
	if err != nil {
		return "", err
	}
	if real == "/" {
		return "", bad
	}
	return real, nil
}
