import { type Curation, isRepoRemoved } from "./curation.ts";
import { fetchRepo, NO_FILES } from "./fetch.ts";
import { removalsNow } from "./gate.ts";
import type { GitHub } from "./github.ts";
import { reasonOf } from "./problem.ts";
import { select } from "./select.ts";
import type { Submissions } from "./submissions.ts";
import type { RepoFacts } from "./types.ts";

/** Each new line takes a few requests of the 1,000 an hour that GitHub Actions has. */
export const NEW_LINES_MAX = 20;

export type LineProblem = { readonly line: number; readonly problem: string };

export type Checking = {
	readonly gitHub: GitHub;
	/** The decisions made by hand without the proposed lines, whose own `submitted` are the lines accepted before. */
	readonly curation: Curation;
	/** The repositories the public page has entries of. */
	readonly listed: readonly string[];
};

const isIn = (list: readonly string[], repo: string): boolean =>
	list.some((each) => each.toLowerCase() === repo.toLowerCase());
const namesIn = ({ repos }: Submissions): string[] => repos.map(({ repo }) => repo);

/** The accepted repositories that a proposed list no longer has. */
export const missingFrom = (proposed: Submissions, accepted: Submissions): string[] =>
	namesIn(accepted).filter((repo) => !isIn(namesIn(proposed), repo));

/**
 * Why the new lines of a proposed list can't be accepted. No text of a repository is in the answer: it goes to a log
 * that GitHub reads commands from.
 */
export async function problemsIn(
	{ repos, badLines }: Submissions,
	{ gitHub, curation, listed }: Checking,
): Promise<LineProblem[]> {
	const problems = badLines.map((line): LineProblem => ({ line, problem: "not one owner/name" }));
	const accepted = namesIn(curation.submitted);
	const added = repos.filter(({ line, repo }) => {
		const isTwice = repos.some((other) => other.line < line && isIn([other.repo], repo));
		if (isTwice) problems.push({ line, problem: "in the list already" });
		return !isTwice && !isIn(accepted, repo);
	});
	if (added.length > NEW_LINES_MAX)
		return [
			...problems,
			{ line: added[NEW_LINES_MAX]!.line, problem: `more than ${NEW_LINES_MAX} new lines at once` },
		];

	const answers = await gitHub.facts([
		...new Set([...added.map(({ repo }) => repo), ...curation.removed.map(({ repo }) => repo)]),
	]);
	const rules = { ...curation, removed: [...curation.removed, ...removalsNow(curation, answers)] };
	const holdsPlugin = async (facts: RepoFacts): Promise<string | null> => {
		const files = facts.head === null ? NO_FILES : await fetchRepo(gitHub, facts, facts.head, NO_FILES);
		const { selected, excluded } = select([{ facts, files }], rules, (_repo, error) => {
			throw error;
		});
		if (selected.some(({ type }) => type === "plugin")) return null;
		const reasons = [...new Set(excluded.map(({ reason }) => reason))];
		return `no plugin to list${reasons.length === 0 ? "" : `: ${reasons.join("; ")}`}`;
	};
	for (const { line, repo } of added) {
		const facts = answers.get(repo) ?? "unknown";
		const say = (problem: string) => problems.push({ line, problem });
		if (facts === "gone") say("no public repository on GitHub");
		else if (facts === "unknown") say("GitHub gave no answer, run this check again");
		else if (isRepoRemoved(rules, repo) || isRepoRemoved(rules, facts.repo)) say("removed from the catalogue");
		else if (isIn(listed, facts.repo)) say("listed already");
		else
			try {
				const problem = await holdsPlugin(facts);
				if (problem !== null) say(problem);
			} catch (error) {
				reasonOf(error);
				say("its files couldn't be read, run this check again");
			}
	}
	return problems.sort((a, b) => a.line - b.line);
}
