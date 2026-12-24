/**
 * The automatic retro's candidates (changes found and not yet suggested, biggest gain first) and its day: 24 hours from
 * the day's first run, with at most MAX_CARDS suggestions and MAX_RUNS proposing runs.
 */
import type { Note, Problem } from "./retro-check.ts";

const DAY = 24 * 3_600_000;
const MAX_CARDS = 5;
const MAX_RUNS = 5;
const MAX_KEPT = 10;

/** What a change is expected to save in a week, and what that was calculated from. */
export interface Gain {
	hours: number;
	tokens: number;
	from: string;
}

/** A change found and not yet suggested: `candidates` in the state file, the biggest gain first. */
export interface Candidate {
	title: string;
	repo: string;
	/** The issue's text, ready to file. */
	body: string;
	/** The measured friction it would prevent. */
	problems: Problem[];
	/** The retro note it comes from. */
	source?: Note;
	gain: Gain;
	/** When a run found it. */
	found: number;
}

export interface Day {
	/** When the day began. */
	from: number;
	/** Proposing runs started. */
	runs: number;
	/** Suggestions put up for a card. */
	cards: number;
	/** A run found nothing: only new friction or a new note starts another. */
	over?: boolean;
	/** The setup report of the day's first run, as text; later runs read it. */
	report?: string;
	/** When `check` last looked for a new note. */
	looked?: number;
}

/** The day `now` is in. A state saved before there were days has had one run at `ran`. */
export function today(state: { day?: Day; ran?: number; suggestion?: unknown }, now: number): Day {
	const day = state.day ?? (state.ran ? { from: state.ran, runs: 1, cards: state.suggestion ? 1 : 0 } : undefined);
	return day && now - day.from < DAY ? day : { from: now, runs: 0, cards: 0 };
}

export const fullOfCards = (day: Day) => day.cards >= MAX_CARDS;
export const spent = (day: Day) => fullOfCards(day) || day.runs >= MAX_RUNS;

/** A gain as a model gave it; none when a number is missing or it does not say what they come from. */
export function gainOf(value: unknown): Gain | undefined {
	const { hours, tokens, from } = (value ?? {}) as Record<string, unknown>;
	const number = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;
	return number(hours) && number(tokens) && typeof from === "string" && from.trim() ? { hours, tokens, from: from.trim() } : undefined;
}

const sameNote = (a: Candidate, repo: string, note: number | undefined) => note !== undefined && a.repo === repo && a.source?.number === note;
const sameTitle = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** What was kept with what a run found, which replaces its like; ranked by hours, then tokens. */
export function merge(kept: Candidate[], found: Candidate[]): Candidate[] {
	const all = [...found, ...kept];
	const first = all.filter((c, i) => all.findIndex((o) => sameTitle(o.title, c.title) || sameNote(o, c.repo, c.source?.number)) === i);
	return first.sort((a, b) => b.gain.hours - a.gain.hours || b.gain.tokens - a.gain.tokens).slice(0, MAX_KEPT);
}

/** Without those the answered suggestion settles: its title, its note or a cause of its. */
export function unanswered(kept: Candidate[], answered: { title: string; repo: string; note?: number; problems: Problem[] }): Candidate[] {
	const causes = new Set(answered.problems.map((p) => p.key));
	return kept.filter((c) => !sameTitle(c.title, answered.title) && !sameNote(c, answered.repo, answered.note) && !c.problems.some((p) => causes.has(p.key)));
}

/** Without those a week old, and those whose friction was not met for a week. */
export function stillThere(kept: Candidate[], now: number, seen: Set<string | null>): Candidate[] {
	return kept.filter((c) => now - c.found < 7 * DAY && (!c.problems.length || c.problems.some((p) => seen.has(p.key))));
}
