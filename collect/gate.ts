import type { Curation, Removal } from "./curation.ts";
import { isRepoRemoved } from "./curation.ts";
import { type Candidates, FIRST_DAY } from "./discover.ts";
import { hash } from "./folder.ts";
import type { GitHub } from "./github.ts";
import { type Note, Problem } from "./problem.ts";
import { secretsIn } from "./secrets.ts";
import type { Decision, RelatedQuestion, RepoFacts } from "./types.ts";

export type Gate = {
	/** Repositories whose files may be fetched: public, young enough and related to Pi Roam. */
	readonly related: readonly RepoFacts[];
	readonly decisions: Readonly<Record<string, Decision>>;
	/** Repositories a model has to judge, with what their decision will be made from. */
	readonly unclear: readonly { readonly seen: string; readonly question: RelatedQuestion }[];
	/** Repositories GitHub gave no whole answer for: nothing is decided about them. */
	readonly unknown: readonly string[];
	/** The removals of renamed repositories, by their present names. */
	readonly renamed: readonly Removal[];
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
	note: Note,
): Promise<Gate> {
	const names = Object.keys(candidates);
	const answers = await gitHub.facts([...new Set([...names, ...curation.removed.map(({ repo }) => repo)])]);
	// GitHub answers for an old name with the new one, so what was removed stays out after a rename.
	const renamed = curation.removed.flatMap((removal): Removal[] => {
		const facts = answers.get(removal.repo);
		if (facts === "unknown") throw new Problem("github", `no answer for ${removal.repo}, which has removed entries`);
		return typeof facts === "object" && facts.repo !== removal.repo ? [{ ...removal, repo: facts.repo }] : [];
	});
	const rules = { ...curation, removed: [...curation.removed, ...renamed] };

	const decisions: Record<string, Decision> = {};
	const unknown: string[] = [];
	const leaveOpen = (repo: string, before: Decision | undefined) => {
		unknown.push(repo);
		if (before !== undefined) decisions[repo] = before;
	};
	const young = new Map<
		string,
		{ readonly facts: RepoFacts; readonly names: string[]; readonly sources: Set<string> }
	>();
	for (const name of names) {
		const facts = answers.get(name) ?? "unknown";
		if (isRepoRemoved(rules, name)) continue;
		if (facts === "unknown") leaveOpen(name, decided[name]);
		else if (facts !== "gone" && !isRepoRemoved(rules, facts.repo) && facts.createdAt >= FIRST_DAY) {
			// What was found under a harmless name may have been renamed since.
			const secrets = secretsIn(facts.repo);
			if (secrets.length > 0) {
				note("repository left out", `${name}: possible secret (${secrets.join(", ")}) in its present name`);
				continue;
			}
			const known = young.get(facts.repo) ?? { facts, names: [], sources: new Set() };
			young.set(facts.repo, known);
			known.names.push(name);
			for (const source of candidates[name] ?? []) known.sources.add(source);
		}
	}

	const unjudged: { readonly facts: RepoFacts; readonly seen: string; readonly before: Decision | undefined }[] = [];
	for (const { facts, names, sources } of young.values()) {
		const { repo } = facts;
		const seen = hash([facts.description, facts.topics, facts.head]);
		const before = decided[repo] ?? names.map((name) => decided[name]).find((decision) => decision !== undefined);
		const byHand = curation.repos.related[repo];
		if (byHand === "no") continue;
		if (byHand === "yes" || ["schema", "package", "directory"].some((source) => sources.has(source)))
			decisions[repo] = { related: "yes", by: "listing", seen: "" };
		else if (before?.related === "yes" || before?.seen === seen) decisions[repo] = before;
		else unjudged.push({ facts, seen, before });
	}

	const evidence = await gitHub.evidence(unjudged.map(({ facts }) => facts.repo));
	const unclear: { seen: string; question: RelatedQuestion }[] = [];
	for (const { facts, seen, before } of unjudged) {
		const found = evidence.get(facts.repo) ?? "unknown";
		if (typeof found === "string") {
			leaveOpen(facts.repo, before);
			continue;
		}
		const { rootFiles, pluginJson, packageJson } = found;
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
	return { related, decisions, unclear, unknown, renamed };
}
