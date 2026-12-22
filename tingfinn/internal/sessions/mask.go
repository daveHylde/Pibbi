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
	{`\bBearer\s+(?:[^\s"']|["']+[^\s"',}\]])+`, "gi", "Bearer ***"},
	{`(\/\/[^\s:/@]+):[^\s@/]+@`, "g", "$1:***@"},
	{`\b(ghp_|gho_|ghs_|github_pat_|sk-|xox)[A-Za-z0-9_-]+`, "g", "$1***"},
	{`([A-Za-z0-9_-]*(?:TOKEN|PASSWORD|SECRET|KEY)=)("[^"]*"|'[^']*'|(?:[^\s"']|["']+[^\s"',}\]])+)`, "gi", "$1***"},
	{`(--password)(\s+|=)("[^"]*"|'[^']*'|(?:[^\s"']|["']+[^\s"',}\]])+)`, "gi", "$1$2***"},
	{`(^|\s)-p("[^"]*"|'[^']*'|(?:[^\s"']|["']+[^\s"',}\]])+)`, "g", "$1-p***"},
	{`([A-Za-z0-9_-]*(?:TOKEN|PASSWORD|SECRET|KEY)(?:\\?["'][ \t]*:\s*|[ \t]*:\s+))(\\"(?:\\\\\\.|\\\\|\\[^"\\\n]|[^"\\\n])*(?:\\")?|"(?:\\[\s\S]|[^"\\])*"|"[^\n]*|'(?:''|\\.|[^'\\])*'|'[^\n]*)`, "gi", "$1***"},
	{`([A-Za-z0-9_-]*(?:TOKEN|PASSWORD|SECRET|KEY)\\?["']\s*:\s*)[^\s"'\\{}\[\],][^\s,{}\[\]]*`, "gi", "$1***"},
	{`([A-Za-z0-9_-]*(?:TOKEN|PASSWORD|SECRET|KEY)(?:\\?["'])?[ \t]*:[ \t]+[|>][+\-0-9]*(?:[ \t]+#[^\n]*)?[ \t\r]*\n\s*)\S[^\n]*`, "gi", "$1***"},
	{`([A-Za-z0-9_-]*(?:TOKEN|PASSWORD|SECRET|KEY)[ \t]*:[ \t]+)(?:Bearer[ \t]+)?[^\s"'\\{}\[\]]\S*`, "gi", "$1***"},
	{`[\w.+-]{1,64}@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}`, "g", "<address>"},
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

// Mask hides the secret shapes and email addresses in s.
func Mask(s string) string {
	for _, m := range masks {
		s = m(s)
	}
	return s
}
