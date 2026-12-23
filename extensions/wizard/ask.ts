/**
 * The wizard's questions to the user, all of them on the normal `ask_user_question` card. The wizard's code opens it,
 * not its agent, so what the user reads is what runs and only their own answer counts as a yes.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { ASK_USER_OPEN_EVENT, RPC_PREVIEW_CHARS, type AskUserOpenRequest } from "../../vendor/rpiv-ask-user-question/open-request.ts";
import { CLOSED_MESSAGE } from "../../vendor/rpiv-ask-user-question/tool/response-envelope.ts";
import type { Step } from "./plan.ts";
import { applied } from "./plan.ts";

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

/** Opens the card with one question, carrying the mail question `id` if the wizard has one. Throws when the user never saw it, or not all of it, when `signal` stopped the call and when `id` was withdrawn: none of these is an answer. */
export async function ask(pi: ExtensionAPI, ctx: ExtensionContext, toolCallId: string, question: string, options: Option[], signal?: AbortSignal, id?: string): Promise<Answer> {
	const stopped = () => {
		if (signal?.aborted) throw new Error("The call was stopped before the user answered: nothing ran or changed.");
	};
	stopped();
	const shown = options.map((o) => ({ ...o, ...(o.preview === undefined ? {} : { preview: visible(o.preview) }) }));
	if ((ctx as { mode?: string }).mode === "rpc" && shown.some((o) => (o.preview?.length ?? 0) > RPC_PREVIEW_CHARS))
		throw new Error(`This client shows at most ${RPC_PREVIEW_CHARS} characters of a script, so the user cannot read all of this one here and nothing ran. Split it into smaller steps, or go on with the wizard in a terminal session.`);
	const request: AskUserOpenRequest = { toolCallId, params: { id, questions: [{ question: visible(question), header: "Q1", options: shown }] }, ctx, signal };
	pi.events.emit(ASK_USER_OPEN_EVENT, request);
	if (!request.result) throw new Error("The ask_user_question card is not loaded, so the user was not asked and nothing ran. Tell them; a restart of pi may bring it back.");
	const { content, details } = await request.result;
	stopped();
	// the card's own words say who withdrew it and why
	if (details.withdrawn || details.error) throw new Error(content.map((c) => c.text).join("\n"));
	const answer = details.cancelled ? undefined : details.answers[0];
	if (!answer) return {};
	const note = [answer.notes, details.globalNote].filter(Boolean).join("\n");
	if (answer.kind === "option") return { choice: answer.answer ?? undefined, ...(note ? { said: note } : {}) };
	return { said: [answer.answer, note].filter(Boolean).join("\n") };
}

/** Whether the answer is a plain yes. One with a note is not: the note may change what they agree to. */
export const isYes = ({ choice, said }: Answer): boolean => (choice ? choice === "Yes" && !said : /^(yes|ja)[.!]?$/i.test(said?.trim() ?? ""));

/** What the agent is told after an answer that is not a plain yes. */
export const words = ({ choice, said }: Answer, otherwise = ""): string => (said ? `The user answered${choice ? ` "${choice}" with a note` : ""}: "${said}". Act on that, then ask again if it is still needed.` : choice ? otherwise : CLOSED_MESSAGE);

/** What `wizard_run` is about to run. */
export interface Run {
	/** The command or script, or the sink a pasted value goes to. */
	code: string;
	/** The name of the value the user pastes. */
	secret?: string;
	pane: boolean;
	/** The script files `code` names, whole. */
	files: { file: string; code: string }[];
}

const BRIEF = 100;

/** `run` in one line: itself when it is short, else its size, as a cut command would mislead. */
function brief({ code, secret, files }: Run): string {
	const lines = code.trim().split("\n");
	const size = lines.length > 1 ? `${lines.length} lines` : `${code.trim().length} characters`;
	const what = lines.length === 1 && code.trim().length <= BRIEF ? code.trim() : `${secret ? "a command" : "a script"} of ${size}, see "Show the script"`;
	const more = files.length ? ` (runs ${files.length === 1 ? "a script file" : `${files.length} script files`}, see "Show the script")` : "";
	return `${secret ? `Stores ${secret}, which you paste, with` : "Runs"}: ${what}${more}`;
}

/** `run`'s code and the script files it names, as markdown; a fence is longer than any run of backticks in it, so nothing gets out of it. */
function whole({ code, files }: Run): string {
	const block = (text: string) => {
		const fence = "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)));
		return `${fence}\n${text.trimEnd()}\n${fence}`;
	};
	return [block(code), ...files.map((f) => block(`# ${f.file}\n${f.code}`))].join("\n\n");
}

/** Asks before a run of `step`. "Show the script" opens the same question again with its code under Yes. */
export async function askRun(ask: Ask, step: Step, run: Run): Promise<Answer> {
	const lines = [`Run step ${step.id}: ${step.title}?`, "", brief(run)];
	if (step.risky) lines.push("", `Target: ${step.target ?? step.title}`, `Changes: ${step.risk}`, `Can be undone: ${step.undo ?? "not stated"}`);
	const yes = { label: "Yes", description: run.pane ? "A pane opens below this one and says what to do. It closes by itself." : "It runs now, in the background." };
	const no = { label: "No", description: "Nothing runs." };
	const question = lines.join("\n");
	const answer = await ask(question, [yes, no, { label: "Show the script", description: "The command and the script files it names, not what those call. Nothing runs yet." }]);
	return answer.choice === "Show the script" && !answer.said ? ask(question, [{ ...yes, preview: whole(run) }, no]) : answer;
}

export const STOP = "Stop the wizard";

/** Asks whether `fix` may run, now that `failed` has failed. */
export function askFix(ask: Ask, failed: Step, fix: Step): Promise<Answer> {
	const lines = [`Step ${failed.id} failed: ${failed.title}. Run this fix step?`, "", `${fix.id}: ${fix.title} (${fix.actor})`, `Why: ${fix.added}`];
	if (fix.risky) lines.push(`Target: ${fix.target}`);
	lines.push(`Changes: ${fix.risk}`);
	if (fix.risky) lines.push(`Can be undone: ${fix.undo}`);
	if (fix.applies) lines.push(`Applies: ${applied(fix.applies)}`);
	return ask(lines.join("\n"), [
		{ label: "Yes", description: `The fix step is added${fix.risky ? "; it asks again before it runs" : ""}. To change it, type how instead.` },
		{ label: STOP, description: "Nothing more runs. It can be resumed later." },
	]);
}
