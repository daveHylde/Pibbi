package sessions

import (
	"testing"
	"time"
)

func TestLimit(t *testing.T) {
	at := time.Date(2026, 12, 22, 12, 0, 0, 0, time.UTC)
	on := func(day, hour, minute int) time.Time { return time.Date(2026, 12, day, hour, minute, 0, 0, time.UTC) }
	for _, c := range []struct {
		msg          string
		limit, short bool
		reset        time.Time
	}{
		{msg: "API Error: 429 rate limited"},
		{msg: "You've hit your 5-hour limit · resets 3:30pm (UTC)", limit: true, short: true, reset: on(22, 15, 30)},
		{msg: "You've hit your weekly limit · resets 9am (UTC)", limit: true, reset: on(23, 9, 0)},
		{msg: "You've hit your session limit · resets 11:59am (UTC)", limit: true, short: true, reset: on(22, 11, 59)},
		{msg: "rate limit (five_hour) — resets 3:04:05 PM", limit: true, short: true},
		{msg: "You've hit your 5-hour limit · resets 3pm (Nowhere/City)", limit: true, short: true},
	} {
		limit, short, reset := Limit(c.msg, at)
		if limit != c.limit || short != c.short || !reset.Equal(c.reset) {
			t.Errorf("Limit(%q) = %v, %v, %v", c.msg, limit, short, reset)
		}
	}
}
