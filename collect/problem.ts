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
	| "not-checked";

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
