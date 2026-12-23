//go:build !linux

package dash

import "errors"

// clean removes nothing: what processes use is only read from Linux's /proc.
func (c Commands) clean(bool) (string, error) { // coverage-ignore: the tests run on Linux
	return "", errors.New("tmp-clean: removed nothing: only Linux says what processes use") // coverage-ignore: the tests run on Linux
} // coverage-ignore: the tests run on Linux
