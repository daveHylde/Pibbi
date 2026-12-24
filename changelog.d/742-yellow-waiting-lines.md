### Changed

- **tingfinn: a line that waits on you is light yellow (#742).** The whole line of every ready item (`▶<n>`) has a light yellow background, amber and bold when selected, in fixed colours with their own 16-colour set. `snapshot` is unchanged. Verified by `tingfinn/internal/dash/ready_test.go`.
- **Breaking:** **tingfinn: `n` jumps to the next line that waits on you; putting an item first in the order moved to `f` (#742).** `n` walks down the screen and round, then `enter` goes to the tab. Press `f` where you pressed `n` to mark an item next or take the mark off. Verified by `tingfinn/internal/dash/ready_test.go` and `tingfinn/internal/dash/slots_test.go`.
