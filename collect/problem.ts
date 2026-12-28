export type ProblemKind =
	| "program-missing"
	| "signed-out"
	| "rate-limit"
	| "offline"
	| "github"
	| "folder"
	| "busy"
	| "clone"
	| "git"
	| "not-checked"
	| "submissions";

/** Something a person can act on. `about` never holds text from a collected repository. */
export class Problem extends Error {
	readonly kind: ProblemKind;
	readonly about: string;
	constructor(kind: ProblemKind, about = "") {
		super(about === "" ? kind : `${kind}: ${about}`);
		this.kind = kind;
		this.about = about.slice(0, 300);
	}
}

/** Notes something that isn't complete although the run goes on: what kind of thing, and which one and why. */
export type Note = (kind: string, about: string) => void;

const REASON_MAX = 200;

/**
 * Why the work on one repository, entry or picture failed. What ends the whole run is thrown on: the run was stopped,
 * or the next one would fail the same way.
 */
export function reasonOf(error: unknown, signal?: AbortSignal): string {
	signal?.throwIfAborted();
	if (error instanceof Problem && error.kind !== "github") throw error;
	// Its message quotes the text.
	if (error instanceof SyntaxError) return "not valid JSON";
	return (error instanceof Error ? error.message : "failed").replace(/\s+/g, " ").slice(0, REASON_MAX);
}

/** Whether so many failed that it isn't about the single ones. */
export const areTooMany = (failed: number, all: number): boolean => failed > Math.max(5, all * 0.05);
