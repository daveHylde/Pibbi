import assert from "node:assert/strict";
import { test } from "node:test";
import heredocGuard from "../extensions/heredoc-guard.ts";
import { fired } from "./fired.ts";

const guards = fired();

/** What the guard answers to a call of `toolName` with `lines` as its command. */
function guard(lines: string[], toolName = "bash") {
	let handler: any;
	heredocGuard({ on: (_event: string, fn: unknown) => (handler = fn), events: { emit: guards.emit } } as any);
	return handler({ toolName, input: { command: lines.join("\n") } });
}

const REFUSED: Record<string, string[]> = {
	"a script with a heredoc of its own": ["cat > a.sh <<'EOF'", "cat <<'EOF'", "hi", "EOF", "rm -rf build", "EOF"],
	"two of them": ["cat > a.sh <<'EOF'", "cat <<'EOF'", "a", "EOF", "echo x", "cat <<'EOF'", "b", "EOF", "EOF"],
	"the rest being no shell": ["cat > a.md <<EOF", "Text", "EOF", "It's (not) `closed", "EOF"],
	"in a command substitution": ['git commit -m "$(cat <<\'EOF\'', "a", "EOF", "b", "EOF", ')"'],
	"with tabs": ["cat <<-EOF > a", "\ta", "\tEOF", "echo b", "\tEOF"],
	"after a line that is joined with the next": ["cat <<EOF > a", "curl \\", "EOF", "x", "EOF", "echo b", "EOF"],
};
for (const [name, lines] of Object.entries(REFUSED))
	test(`a marker that stands alone again after its heredoc closed is refused: ${name}`, () => {
		const { block, reason } = guard(lines);
		assert.equal(block, true);
		assert.match(reason, /`EOF`.*write tool/s);
		assert.deepEqual(guards.take(), ["heredoc-guard"]);
	});

const ALLOWED: Record<string, string[]> = {
	"two heredocs one after another with the same marker": ["cat > a <<'EOF'", "a", "EOF", "cat > b <<'EOF'", "b", "EOF", "cat > c <<EOF && echo ok", "c", "EOF"],
	"the second after something the parser cannot read": ["cat > a <<EOF", "a", "EOF", "case $x in", "a) cat > b <<EOF ;;", "b", "EOF", "esac"],
	"the second inside quotes": ["cat > a <<EOF", "a", "EOF", "ssh host 'cat > b <<EOF", "b", "EOF", "'"],
	"the second in single quotes, its marker quoted there": ["cat > a <<'EOF'", "a", "EOF", "ssh host 'cat > b <<'\\''EOF'\\''", "b", "EOF", "'"],
	"the marker inside another heredoc": ["cat > a <<EOF", "a", "EOF", "cat > b <<'END'", "EOF", "END"],
	"another marker outside": ["cat > a.sh <<'END'", "cat <<'EOF'", "hi", "EOF", "END"],
	"a heredoc that is only text": ["echo '<<EOF'", "EOF", "EOF"],
	"an empty marker": ["cat <<''", "a", "", "echo b", "", "echo c"],
	"no heredoc": ["echo EOF"],
	"one that never ends": ["cat <<EOF", "a"],
};
for (const [name, lines] of Object.entries(ALLOWED))
	test(`not refused: ${name}`, () => {
		assert.equal(guard(lines), undefined);
		assert.deepEqual(guards.take(), []);
	});

test("another tool's text is not looked at", () => {
	assert.equal(guard(REFUSED["two of them"], "write"), undefined);
});
