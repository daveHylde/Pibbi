// Package forge is what tingfinn reads from the repo's forge for the priority
// board, apart from any one forge: GitHub implements it today (package gh), a
// Gitea backend can replace it.
package forge

import "context"

// Issue is an issue on the priority board, or a sub-issue of one.
type Issue struct {
	Number   int
	Title    string
	Priority string // one of Levels; "" when unset
	Open     bool
	Parent   int   // its parent issue; 0 for none
	Subs     []int // its sub-issues, in the forge's order
	Done     int   // closed sub-issues; tingfinn's board adds the ones landed on the spec branch
	Total    int   // all sub-issues
	Labels   []string
	// Blockers are the open issues it is blocked by, "#n" or "owner/name#n";
	// nil when there are none or they are not read.
	Blockers []string
	// PriorityField says the repo has a Priority field, on its issues or on
	// the board.
	PriorityField bool
	// OffBoard is a sub-issue known only from its parent, its Priority not read.
	OffBoard bool
}

// Board reads the priority board: its issues with their sub-issues. The open
// ones with no parent on it are the board's rows.
type Board interface {
	PriorityBoard(ctx context.Context) ([]Issue, error)
}

// Levels are the Priority values, top first.
var Levels = []string{"Urgent", "High", "Medium", "Low"}

// IsLevel reports whether p is one of Levels.
func IsLevel(p string) bool {
	for _, l := range Levels {
		if l == p {
			return true
		}
	}
	return false
}
