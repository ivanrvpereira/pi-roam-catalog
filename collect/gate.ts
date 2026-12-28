import type { Curation } from "./curation.ts";
import { isRepoRemoved } from "./curation.ts";
import { type Candidates, FIRST_DAY } from "./discover.ts";
import { hash } from "./folder.ts";
import type { GitHub } from "./github.ts";
import type { Decision, RelatedQuestion, RepoFacts } from "./types.ts";

export type Gate = {
	/** Repositories whose files may be fetched: public, young enough and related to Pi Roam. */
	readonly related: readonly RepoFacts[];
	readonly decisions: Readonly<Record<string, Decision>>;
	/** Repositories a model has to judge, with what their decision will be made from. */
	readonly unclear: readonly { readonly seen: string; readonly question: RelatedQuestion }[];
	readonly counts: { readonly removed: number; readonly gone: number; readonly old: number };
};

const PLUGIN_SCHEMA = "pi-roam-plugin.schema";
const PACKAGE = "@earendil-works/pi-roam";

/**
 * Decides from names and dates before any file is asked for. Only a repository that is young enough, and that nothing
 * says anything about yet, has its root listing and manifests looked at.
 */
export async function gate(
	candidates: Candidates,
	decided: Readonly<Record<string, Decision>>,
	curation: Curation,
	gitHub: GitHub,
): Promise<Gate> {
	const wholeRemoved = curation.removed.filter(({ path }) => path === undefined).map(({ repo }) => repo);
	const names = Object.keys(candidates);
	const answers = await gitHub.facts([...new Set([...names, ...wholeRemoved])]);
	// GitHub answers for an old name with the new one, so a removed repository stays out after a rename.
	const removed = new Set(wholeRemoved.map((name) => (answers.get(name)?.repo ?? name).toLowerCase()));
	const counts = { removed: 0, gone: 0, old: 0 };

	const young = new Map<
		string,
		{ readonly facts: RepoFacts; readonly names: string[]; readonly sources: Set<string> }
	>();
	for (const name of names) {
		const facts = answers.get(name) ?? null;
		if (isRepoRemoved(curation, name) || (facts !== null && removed.has(facts.repo.toLowerCase())))
			counts.removed += 1;
		else if (facts === null) counts.gone += 1;
		else if (facts.createdAt < FIRST_DAY) counts.old += 1;
		else {
			const known = young.get(facts.repo) ?? { facts, names: [], sources: new Set() };
			young.set(facts.repo, known);
			known.names.push(name);
			for (const source of candidates[name] ?? []) known.sources.add(source);
		}
	}

	const decisions: Record<string, Decision> = {};
	const unjudged: { readonly facts: RepoFacts; readonly seen: string }[] = [];
	for (const { facts, names, sources } of young.values()) {
		const { repo } = facts;
		const seen = hash([facts.description, facts.topics, facts.head]);
		const before = decided[repo] ?? names.map((name) => decided[name]).find((decision) => decision !== undefined);
		const byHand = curation.repos.related[repo];
		if (byHand === "no") continue;
		if (byHand === "yes" || ["schema", "package", "directory"].some((source) => sources.has(source)))
			decisions[repo] = { related: "yes", by: "listing", seen: "" };
		else if (before?.related === "yes" || before?.seen === seen) decisions[repo] = before;
		else unjudged.push({ facts, seen });
	}

	const evidence = await gitHub.evidence(unjudged.map(({ facts }) => facts.repo));
	const unclear: { seen: string; question: RelatedQuestion }[] = [];
	for (const { facts, seen } of unjudged) {
		const { rootFiles = [], pluginJson = "", packageJson = "" } = evidence.get(facts.repo) ?? {};
		if (pluginJson.includes(PLUGIN_SCHEMA) || packageJson.includes(`"${PACKAGE}"`)) {
			decisions[facts.repo] = { related: "yes", by: "listing", seen: "" };
			continue;
		}
		const question = {
			repo: facts.repo,
			created: facts.createdAt.slice(0, 10),
			description: facts.description.slice(0, 300),
			topics: facts.topics.slice(0, 12),
			rootFiles: rootFiles.slice(0, 40),
			pluginJson: pluginJson.slice(0, 400),
		};
		unclear.push({ seen, question });
	}
	const related = [...young.values()]
		.map(({ facts }) => facts)
		.filter(({ repo }) => decisions[repo]?.related === "yes");
	return { related, decisions, unclear, counts };
}
