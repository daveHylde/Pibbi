package sessions

import (
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Window is the length of the short usage window: a limit on it resets within
// it, with a little slack for the reset time's rounding.
const Window = 5*time.Hour + 10*time.Minute

var (
	// limitSaid is a usage limit as Claude Code and Pi log it; a bare API rate
	// limit, which says no reset, is none.
	limitSaid = regexp.MustCompile(`(?i)\b(?:hit your [a-z0-9 -]*limit|rate limit \((?:five_hour|seven_day[a-z_]*)\))`)
	shortSaid = regexp.MustCompile(`(?i)\b(?:5-hour|five_hour|session limit)`)
	resetSaid = regexp.MustCompile(`(?i)\bresets (\d{1,2})(?::(\d\d))?\s*([ap]m) \(([A-Za-z0-9_+/-]+)\)`)
)

// Limit reads the error msg, logged at at: whether it is a usage limit, whether
// that of the 5-hour window, and when it resets (zero when msg does not say).
func Limit(msg string, at time.Time) (limit, short bool, reset time.Time) {
	if !limitSaid.MatchString(msg) {
		return false, false, reset
	}
	short = shortSaid.MatchString(msg)
	m := resetSaid.FindStringSubmatch(msg)
	if m == nil {
		return true, short, reset
	}
	loc, err := time.LoadLocation(m[4])
	if err != nil {
		return true, short, reset
	}
	hour, _ := strconv.Atoi(m[1])   // digits
	minute, _ := strconv.Atoi(m[2]) // digits, or none
	hour %= 12
	if strings.EqualFold(m[3], "pm") {
		hour += 12
	}
	y, mo, d := at.In(loc).Date()
	reset = time.Date(y, mo, d, hour, minute, 0, 0, loc)
	if !reset.After(at) {
		reset = reset.AddDate(0, 0, 1)
	}
	if short && reset.Sub(at) > Window { // it had just reset
		reset = reset.AddDate(0, 0, -1)
	}
	return true, short, reset
}
