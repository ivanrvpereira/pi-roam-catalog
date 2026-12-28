import { secretsIn } from "./secrets.ts";

/** The file at the top of the catalogue's repository that people add repositories to. */
export const SUBMISSIONS = "submissions.txt";

export type Submissions = {
	/** What stands in a line, `owner/name`, with the line's number. */
	readonly repos: readonly { readonly line: number; readonly repo: string }[];
	/** The lines that hold anything else. */
	readonly badLines: readonly number[];
};

export const NO_SUBMISSIONS: Submissions = { repos: [], badLines: [] };

const REPO = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/(?!\.{1,2}$)[\w.-]{1,100}$/;

/** One repository a line; `#` starts a comment. */
export function submissionsIn(text: string): Submissions {
	const lines = text.split("\n").map((line, at) => ({ line: at + 1, repo: line.replace(/#.*/s, "").trim() }));
	const written = lines.filter(({ repo }) => repo !== "");
	const isRepo = ({ repo }: { readonly repo: string }) => REPO.test(repo) && secretsIn(repo).length === 0;
	return {
		repos: written.filter(isRepo),
		badLines: written.filter((each) => !isRepo(each)).map(({ line }) => line),
	};
}
