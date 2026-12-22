/**
 * How the prompts that code and other agents type into a pane begin (`herdr agent prompt`, which mail.sh and tingfinn
 * fall back to when the receiver claimed no inbox). pi cannot tell them from the user's typing, so agent-slots.ts
 * counts a turn that begins like this as automatic. A new sender adds its opening here; test/agent-mail.test.ts reads
 * the senders' files.
 */
export const AGENT_MAIL: readonly RegExp[] = [
	// `from <name>: `, also `From …` (takeover.sh) and `from merge-train (<repo>): `.
	/^from [\w.-]+(?: \([^)\n]*\))?: /i,
	// What the user does on tingfinn's board, told to the session.
	/^user(?: answers ▶|:| about) /,
	// ci-watch.sh.
	/^ci #\d+: /,
	// dispatch.sh: a spec session's kickoff, and its card and retro sessions; herr-nilsson's question sessions (work.md).
	/^\/implement-spec \S+ — started by /,
	/^Run \S*mail(?:\.sh|>)? claim \S+, your inbox\./,
	// herr-nilsson's grill session (work.md).
	/^\/skill:grill-with-docs [\s\S]*report to herr-nilsson-/,
];

export const isAgentMail = (text: string) => AGENT_MAIL.some((opening) => opening.test(text));
