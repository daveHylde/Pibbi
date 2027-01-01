/**
 * The wizard's questions to the user, all of them on the normal `ask_user_question` card. The wizard's code opens it,
 * not its agent, so what the user reads is what runs and only their own answer counts as a yes.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { ASK_USER_OPEN_EVENT, RPC_PREVIEW_CHARS, type AskUserOpenRequest } from "../../vendor/rpiv-ask-user-question/open-request.ts";
import { CLOSED_MESSAGE } from "../../vendor/rpiv-ask-user-question/tool/response-envelope.ts";
import type { Step } from "./plan.ts";
import { needsSignoff } from "./plan.ts";

interface Option {
	label: string;
	description: string;
	/** Markdown, shown whole in a box under the option. */
	preview?: string;
}

/** The option the user took, and what they wrote: instead of an option, or as a note on it. Both unset: closed without an answer. */
export interface Answer {
	choice?: string;
	said?: string;
}

export type Ask = (question: string, options: Option[]) => Promise<Answer>;

/** `text` with characters that would hide or reorder part of it (escapes, bidi marks, ones no font draws) made visible. */
export const visible = (text: string) =>
	text
		.replace(/\r\n/g, "\n")
		.replace(/[\0-\x08\x0b-\x1f]/g, (c) => String.fromCharCode(0x2400 + c.charCodeAt(0)))
		.replace(/(?<!\p{Extended_Pictographic}(?=\ufe0f))[\x7f-\x9f\u2028\u2029\p{Default_Ignorable_Code_Point}]/gu, (c) => `<U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}>`);

/** Opens the card with one question. Throws when the user never saw it, or not all of it, and when `signal` stopped the call: none of these is an answer. */
export async function ask(pi: ExtensionAPI, ctx: ExtensionContext, toolCallId: string, question: string, options: Option[], signal?: AbortSignal): Promise<Answer> {
	const stopped = () => {
		if (signal?.aborted) throw new Error("The call was stopped before the user answered: nothing ran or changed.");
	};
	stopped();
	const shown = options.map((o) => ({ ...o, ...(o.preview === undefined ? {} : { preview: visible(o.preview) }) }));
	if ((ctx as { mode?: string }).mode === "rpc" && shown.some((o) => (o.preview?.length ?? 0) > RPC_PREVIEW_CHARS))
		throw new Error(`This client shows at most ${RPC_PREVIEW_CHARS} characters of a script, so the user cannot read all of this one here and nothing ran. Split it into smaller steps, or go on with the wizard in a terminal session.`);
	const request: AskUserOpenRequest = { toolCallId, params: { questions: [{ question: visible(question), header: "Q1", options: shown }] }, ctx, signal };
	pi.events.emit(ASK_USER_OPEN_EVENT, request);
	if (!request.result) throw new Error("The ask_user_question card is not loaded, so the user was not asked and nothing ran. Tell them; a restart of pi may bring it back.");
	const { content, details } = await request.result;
	stopped();
	if (details.error) throw new Error(content.map((c) => c.text).join("\n"));
	const answer = details.cancelled ? undefined : details.answers[0];
	if (!answer) return {};
	const note = [answer.notes, details.globalNote].filter(Boolean).join("\n");
	if (answer.kind === "option") return { choice: answer.answer ?? undefined, ...(note ? { said: note } : {}) };
	return { said: [answer.answer, note].filter(Boolean).join("\n") };
}

/** Whether the answer is a Go. One with a note is not, and neither are own words: they may change what the user agrees to. */
export const isGo = ({ choice, said }: Answer): boolean => choice === "Go" && !said;

/** What the agent is told after an answer that is not the one asked for. */
export const words = ({ choice, said }: Answer, otherwise = ""): string => (said ? `The user answered${choice ? ` "${choice}" with a note` : ""}: "${said}". Act on that, then ask again if it is still needed.` : choice ? otherwise : CLOSED_MESSAGE);

const LATER: Option = { label: "Later", description: "Nothing runs. The wizard stops, to be resumed." };

const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

/** What every card of `step` says: what and why, the clicks, and what is at stake. A step saved without `intro` has its title and `why`. */
export function cardText(step: Step): string {
	const parts = [step.intro ?? [sentence(step.title), step.why].filter(Boolean).join(" ")];
	if (step.clicks?.length) parts.push(step.clicks.map((click, i) => `${i + 1}. ${click}`).join("\n"));
	const irreversible = step.signoff === "irreversible";
	if (needsSignoff(step) && !irreversible) parts.push(`This changes production: ${sentence(step.target ?? step.title)}`);
	if (irreversible) parts.push("This cannot be undone.");
	return parts.join("\n\n");
}

/** The card with `options` before Go: what a plain Go lets happen, or the user's words instead. */
export const askGo = (ask: Ask, question: string, go: string, more: Option[] = []): Promise<Answer> => ask(question, [{ label: "Go", description: go }, LATER, ...more]);

/** The card that asks what the user found, after or instead of the page. `note`: what else they must know. */
export const askDone = (ask: Ask, step: Step, note?: string): Promise<Answer> =>
	ask([cardText(step), note].filter(Boolean).join("\n\n"), [
		{ label: "Done", description: "You did it; the wizard goes on." },
		{ label: "It is not there", description: "What you were to find or see is missing." },
		{ label: "Later", description: "The wizard stops, to be resumed." },
	]);

/** The card that stands before a pane which needs a YubiKey that is `blocked`, or not there. */
export const askKey = (ask: Ask, step: Step, blocked: boolean): Promise<Answer> =>
	askGo(
		ask,
		`${cardText(step)}\n\n${blocked ? "The YubiKey's PIN is blocked: no tries are left. Unblock it with its PUK first (`ykman piv access unblock-pin`)." : "No YubiKey is found. Plug it in first."}`,
		"The key is checked again. No pane opens before it passes.",
	);

/** What `wizard_run` is about to run. */
export interface Run {
	/** The command or script, or the sinks pasted values go to, one a line. */
	code: string;
	/** The names of the values the user pastes. */
	secret?: string;
	pane: boolean;
	/** The script files `code` names, whole. */
	files: { file: string; code: string }[];
}

const BRIEF = 100;

/** `run`'s code and the script files it names, as markdown; a fence is longer than any run of backticks in it, so nothing gets out of it. */
function whole({ code, files }: Run): string {
	const block = (text: string) => {
		const fence = "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)));
		return `${fence}\n${text.trimEnd()}\n${fence}`;
	};
	return [block(code), ...files.map((f) => block(`# ${f.file}\n${f.code}`))].join("\n\n");
}

/**
 * Asks before a run of `step`. A sign-off and a script the user touches or types into show the exact command; one that does
 * not fit, or runs script files, is behind "Show the script", which opens the same question again with the code under Go.
 */
export async function askRun(ask: Ask, step: Step, run: Run): Promise<Answer> {
	const go = run.pane ? "A pane opens below this one. It closes by itself." : "It runs now, in the background.";
	const question = cardText(step);
	if (run.secret && !needsSignoff(step)) return askGo(ask, question, go);
	const code = run.code.trim();
	const fits = !code.includes("\n") && code.length <= BRIEF;
	const lines = [question, "", fits ? code : `The command is too long for this card: see "Show the script".`];
	if (fits && run.files.length) lines.push(`The script files it names: see "Show the script".`);
	const more = fits && !run.files.length ? [] : [{ label: "Show the script", description: "The command and the script files it names, not what those call. Nothing runs yet." }];
	const text = lines.join("\n");
	const answer = await askGo(ask, text, go, more);
	return answer.choice === "Show the script" && !answer.said ? ask(text, [{ label: "Go", description: go, preview: whole(run) }, LATER]) : answer;
}
