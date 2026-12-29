import type { Curation, Removal } from "./curation.ts";
import { isRepoRemoved } from "./curation.ts";
import { type Candidates, FIRST_DAY } from "./discover.ts";
import { evidenceOf } from "./evidence.ts";
import { hash, inTurns, pooled } from "./folder.ts";
import type { GitHub, Unanswered } from "./github.ts";
import { areTooMany, type Note, Problem, reasonOf } from "./problem.ts";
import { RELATED_VERSION } from "./questions.ts";
import { secretsIn } from "./secrets.ts";
import type { Decision, RelatedQuestion, RepoFacts } from "./types.ts";

export type Unclear = Required<Pick<Decision, "seen" | "evidence">> & { readonly question: RelatedQuestion };

export type Gate = {
	/** Repositories whose files may be fetched: public, and related to Pi Roam. */
	readonly related: readonly RepoFacts[];
	readonly decisions: Readonly<Record<string, Decision>>;
	/** Repositories a model has to judge, in the order to ask in, with what their decision will be made from. */
	readonly unclear: readonly Unclear[];
	/** Repositories GitHub gave no whole answer for: nothing is decided about them. */
	readonly unknown: readonly string[];
	/** The removals of renamed repositories, by their present names. */
	readonly renamed: readonly Removal[];
	/** The present names of repositories that had another one, by that in lower case. */
	readonly names: Readonly<Record<string, string>>;
};

/** Whether anything in a repository can be made for Pi Roam. */
const isInItsTime = ({ createdAt, pushedAt }: RepoFacts): boolean => createdAt >= FIRST_DAY || pushedAt >= FIRST_DAY;

/** The removals of repositories that have another name by now, by that name. */
export const removalsNow = ({ removed }: Curation, answers: ReadonlyMap<string, RepoFacts | Unanswered>): Removal[] =>
	removed.flatMap((removal) => {
		const facts = answers.get(removal.repo);
		if (facts === "unknown") throw new Problem("github", `no answer for ${removal.repo}, which has removed entries`);
		return typeof facts === "object" && facts.repo !== removal.repo ? [{ ...removal, repo: facts.repo }] : [];
	});

/**
 * Decides from names and dates before any file is asked for. Only a repository that somebody pushed to since Pi Roam's
 * first day, and that nothing says anything about yet, has its files looked at. An answer stands until a model gives
 * another one. No model is asked about an older repository: only its plugins are listed, and those show by themselves.
 */
export async function gate(
	candidates: Candidates,
	decided: Readonly<Record<string, Decision>>,
	curation: Curation,
	gitHub: GitHub,
	note: Note,
	signal?: AbortSignal,
): Promise<Gate> {
	const submitted = new Set(curation.submitted.repos.map(({ repo }) => repo.toLowerCase()));
	for (const line of curation.submitted.badLines)
		note("line of submissions.txt left out", `line ${line}: no owner/name`);
	const found = new Set(Object.keys(candidates).map((name) => name.toLowerCase()));
	const names = [
		...Object.keys(candidates),
		...curation.submitted.repos.flatMap(({ repo }) => {
			if (found.has(repo.toLowerCase())) return [];
			found.add(repo.toLowerCase());
			return [repo];
		}),
	];
	const answers = await gitHub.facts([...new Set([...names, ...curation.removed.map(({ repo }) => repo)])]);
	// GitHub answers for an old name with the new one, so what was removed stays out after a rename.
	const renamed = removalsNow(curation, answers);
	const rules = { ...curation, removed: [...curation.removed, ...renamed] };

	const decisions: Record<string, Decision> = {};
	const unknown: string[] = [];
	const leaveOpen = (repo: string, before: Decision | undefined) => {
		unknown.push(repo);
		if (before !== undefined) decisions[repo] = before;
	};
	const open = new Map<
		string,
		{ readonly facts: RepoFacts; readonly names: string[]; readonly sources: Set<string>; isSubmitted: boolean }
	>();
	for (const name of names) {
		const facts = answers.get(name) ?? "unknown";
		if (isRepoRemoved(rules, name)) continue;
		const present = typeof facts === "object" ? facts.repo : name;
		const isSubmitted = [name, present].some((each) => submitted.has(each.toLowerCase()));
		if (facts === "gone" && isSubmitted) note("submission left out", `${name}: no public repository`);
		if (facts === "unknown") leaveOpen(name, decided[name]);
		else if (facts !== "gone" && !isRepoRemoved(rules, facts.repo) && (isInItsTime(facts) || isSubmitted)) {
			// What was found under a harmless name may have been renamed since.
			const secrets = secretsIn(facts.repo);
			if (secrets.length > 0) {
				note("repository left out", `${name}: possible secret (${secrets.join(", ")}) in its present name`);
				continue;
			}
			const known = open.get(facts.repo) ?? { facts, names: [], sources: new Set(), isSubmitted: false };
			open.set(facts.repo, known);
			known.names.push(name);
			known.isSubmitted ||= isSubmitted;
			for (const source of candidates[name] ?? []) known.sources.add(source);
		}
	}

	const unjudged: { readonly facts: RepoFacts; readonly seen: string; readonly before: Decision | undefined }[] = [];
	for (const { facts, names, sources, isSubmitted } of open.values()) {
		const { repo } = facts;
		const seen = hash([RELATED_VERSION, facts.description, facts.topics, facts.head]);
		const before = decided[repo] ?? names.map((name) => decided[name]).find((decision) => decision !== undefined);
		const byHand = curation.repos.related[repo];
		if (byHand === "no") continue;
		if (byHand === "yes" || isSubmitted || ["schema", "package", "directory"].some((source) => sources.has(source)))
			decisions[repo] = { related: "yes", by: "listing", seen: "" };
		else if (before?.related === "yes" || before?.seen === seen) decisions[repo] = before;
		else unjudged.push({ facts, seen, before });
	}

	const unclear: Unclear[] = [];
	let unread = 0;
	await pooled(unjudged, 6, async ({ facts, seen, before }) => {
		const { repo } = facts;
		try {
			const question = await evidenceOf(gitHub, facts);
			if (question === "clear") {
				decisions[repo] = { related: "yes", by: "listing", seen: "" };
				return;
			}
			if (facts.createdAt < FIRST_DAY) {
				decisions[repo] = { related: "no", by: "listing", seen };
				return;
			}
			const evidence = hash([RELATED_VERSION, question]);
			if (before !== undefined) decisions[repo] = before;
			if (before?.evidence === evidence) decisions[repo] = { ...before, seen };
			else unclear.push({ seen, evidence, question });
		} catch (error) {
			const why = reasonOf(error, signal);
			leaveOpen(repo, before);
			unread += 1;
			if (areTooMany(unread, unjudged.length))
				throw new Problem("github", `${unread} repositories couldn't be read: ${why}`);
		}
	});
	unclear.sort((a, b) => (a.question.repo < b.question.repo ? -1 : 1));
	const isJudged = ({ question }: Unclear) => decisions[question.repo] !== undefined;
	const ownerOf = ({ question }: Unclear) => question.repo.split("/")[0]!;
	const asking = [
		...inTurns(
			unclear.filter((each) => !isJudged(each)),
			ownerOf,
		),
		...inTurns(unclear.filter(isJudged), ownerOf),
	];
	// No search finds everything every time.
	for (const [repo, decision] of Object.entries(decided))
		if (decision.related !== "yes" && !names.includes(repo) && !isRepoRemoved(rules, repo))
			decisions[repo] ??= decision;

	const related = [...open.values()]
		.map(({ facts }) => facts)
		.filter(({ repo }) => decisions[repo]?.related === "yes");
	const renames = names.flatMap((name): [string, string][] => {
		const facts = answers.get(name);
		return typeof facts === "object" && facts.repo.toLowerCase() !== name.toLowerCase()
			? [[name.toLowerCase(), facts.repo]]
			: [];
	});
	return { related, decisions, unclear: asking, unknown, renamed, names: Object.fromEntries(renames) };
}
