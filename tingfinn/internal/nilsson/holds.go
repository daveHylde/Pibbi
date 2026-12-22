package nilsson

import (
	"errors"
	"os"
	"regexp"
	"strconv"
	"strings"
)

// Hold is a `- hold: <path globs> <reason>` line of herr-nilsson's standing
// orders: ready-gate.sh queues no PR it covers. held_by (the merge-train skill's
// pr-lib.sh) is the rule; this is the same one, for showing it.
type Hold struct {
	Reason string
	globs  []*regexp.Regexp // none = it covers every PR
}

var (
	holdLine = regexp.MustCompile(`^[-*] *hold: *(.*)$`)
	specLine = regexp.MustCompile(`^[-*] *hold-spec: *#?([0-9]+)([^0-9].*)?$`)
	innerDot = regexp.MustCompile(`[^.]\.[^.]`)
)

// OrdersPath is the standing orders beside a decisions file; "" when its name
// is not <owner_repo>.decisions.json.
func OrdersPath(decisions string) string {
	if board, ok := strings.CutSuffix(decisions, ".decisions.json"); ok {
		return board + ".orders.md"
	}
	return ""
}

// LoadHolds reads the hold lines of the standing orders at path; no file (or
// path) has none.
func LoadHolds(path string) ([]Hold, error) {
	if path == "" {
		return nil, nil
	}
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var out []Hold
	for _, l := range strings.Split(string(b), "\n") {
		if g := holdLine.FindStringSubmatch(strings.TrimRight(l, "\r")); g != nil {
			out = append(out, parseHold(g[1]))
		}
	}
	return out, nil
}

// LoadSpecHolds reads the `- hold-spec: #<n> <why>` lines of the standing
// orders at path, by issue: dispatch.sh starts no plan item of this repo they
// name. Its rule; this is the same one, for showing it.
func LoadSpecHolds(path string) (map[int]string, error) {
	if path == "" {
		return nil, nil
	}
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	out := map[int]string{}
	for _, l := range strings.Split(string(b), "\n") {
		if g := specLine.FindStringSubmatch(strings.TrimRight(l, "\r")); g != nil {
			if n, err := strconv.Atoi(g[1]); err == nil {
				if out[n] = strings.TrimSpace(g[2]); out[n] == "" {
					out[n] = "a hold-spec in the standing orders"
				}
			}
		}
	}
	return out, nil
}

// parseHold takes a hold's globs, its leading words with a `/`, `*` or inner
// `.`, off its reason. A path no glob can be read from covers every PR.
func parseHold(text string) Hold {
	words := strings.Fields(strings.ReplaceAll(text, "`", ""))
	h := Hold{}
	for i, w := range words {
		if n := len(w); n > 0 && strings.ContainsRune(",:;", rune(w[n-1])) {
			w = w[:n-1]
		}
		if !strings.ContainsAny(w, "/*") && !innerDot.MatchString(w) {
			h.Reason = strings.Join(words[i:], " ")
			return h
		}
		w = strings.TrimSuffix(strings.TrimPrefix(strings.TrimPrefix(w, "./"), "/"), "/")
		if w == "" || strings.ContainsAny(w, "{},;\\\"'") {
			return Hold{Reason: strings.Join(words, " ")}
		}
		w = regexp.QuoteMeta(strings.ReplaceAll(w, "**/", "*"))
		w = strings.ReplaceAll(strings.ReplaceAll(w, `\*`, ".*"), `\?`, ".")
		h.globs = append(h.globs, regexp.MustCompile("^"+w+"(/.*)?$"))
	}
	return h
}

// Covers reports whether h holds a PR changing files.
func (h Hold) Covers(files []string) bool {
	if len(h.globs) == 0 {
		return true
	}
	for _, f := range files {
		for _, g := range h.globs {
			if g.MatchString(f) {
				return true
			}
		}
	}
	return false
}
