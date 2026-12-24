# What actions/upload-artifact@v4 does, with bash alone: the runner image has neither curl nor node.
# Usage, in a job: bash upload-artifact.sh <artifact name> <zip file>

# http METHOD URL BODYFILE: prints the answer, headers and all.
http() {
	local rest=${2#http://}
	local host=${rest%%/*} path=/${rest#*/}
	exec 3<>"/dev/tcp/${host%:*}/${host#*:}"
	{
		printf '%s %s HTTP/1.1\r\nHost: %s\r\nAuthorization: Bearer %s\r\nContent-Type: application/json\r\nContent-Length: %s\r\nConnection: close\r\n\r\n' "$1" "$path" "$host" "$ACTIONS_RUNTIME_TOKEN" "$(stat -c %s "$3")"
		cat "$3"
	} >&3
	cat <&3
	exec 3>&-
}

payload=$(cut -d. -f2 <<<"$ACTIONS_RUNTIME_TOKEN" | tr '_-' '/+')
while ((${#payload} % 4)); do payload+="="; done
IFS=: read -r _ run job < <(base64 -d <<<"$payload" | grep -o 'Actions\.Results:[^" ]*')
ids="\"workflowRunBackendId\":\"$run\",\"workflowJobRunBackendId\":\"$job\""
service=http://localhost:3000/twirp/github.actions.results.api.v1.ArtifactService
body=$(mktemp)

printf '{%s,"name":"%s","version":4}' "$ids" "$1" >"$body"
url=$(http POST "$service/CreateArtifact" "$body" | grep -o '"signedUploadUrl":"[^"]*' | cut -d'"' -f4)
http PUT "${url//\\u0026/&}&comp=appendBlock" "$2" | head -1
printf '{%s,"name":"%s","size":"%s","hash":"sha256:%s"}' "$ids" "$1" "$(stat -c %s "$2")" "$(sha256sum "$2" | cut -d' ' -f1)" >"$body"
http POST "$service/FinalizeArtifact" "$body" | grep '"ok":true'
rm -f "$body"
