package sessions

import (
	"regexp"
	"strings"
)

// secretMask is one mask as extensions/usage-stats.ts writes it, in JavaScript:
// the pattern, its flags and the replacement.
type secretMask struct{ pattern, flags, to string }

// secretMasks is usage-stats.ts's SECRET_MASKS; a test fails when they differ.
var secretMasks = []secretMask{
	{`\bBearer\s+\S+`, "gi", "Bearer ***"},
	{`(\/\/[^\s:/@]+):[^\s@/]+@`, "g", "$1:***@"},
	{`\b(ghp_|gho_|ghs_|github_pat_|sk-|xox)[A-Za-z0-9_-]+`, "g", "$1***"},
	{`([A-Za-z0-9_-]*(?:TOKEN|PASSWORD|SECRET|KEY)=)("[^"]*"|'[^']*'|\S+)`, "gi", "$1***"},
	{`(--password)(\s+|=)("[^"]*"|'[^']*'|\S+)`, "gi", "$1$2***"},
	{`(^|\s)-p("[^"]*"|'[^']*'|\S+)`, "g", "$1-p***"},
}

var groupRef = regexp.MustCompile(`\$(\d)`)

var masks = func() (out []func(string) string) {
	for _, m := range secretMasks {
		pattern := strings.ReplaceAll(m.pattern, `\/`, "/")
		if strings.Contains(m.flags, "i") {
			pattern = "(?i)" + pattern
		}
		re, to := regexp.MustCompile(pattern), groupRef.ReplaceAllString(m.to, "$${$1}")
		out = append(out, func(s string) string { return re.ReplaceAllString(s, to) })
	}
	return out
}()

// Mask hides the secret shapes in s.
func Mask(s string) string {
	for _, m := range masks {
		s = m(s)
	}
	return s
}
