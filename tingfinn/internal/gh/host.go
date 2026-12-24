package gh

import (
	"regexp"
	"strings"
)

var githubHost = regexp.MustCompile(`(?i)^([a-z+]+://)?([^/@]*@)?((www|api|ssh|gist)\.)?github\.com(:\d+)?/`)

// Short is repo as `owner/name` when it names GitHub's host; any other name as it is.
func Short(repo string) string {
	host := githubHost.FindString(repo)
	if host == "" {
		return repo
	}
	return strings.TrimSuffix(strings.TrimSuffix(repo[len(host):], "/"), ".git")
}

// Elsewhere says whether repo names another host than GitHub.
func Elsewhere(repo string) bool { return strings.Count(Short(repo), "/") >= 2 }
