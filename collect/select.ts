import type { Curation } from "./curation.ts";
import { isEntryRemoved } from "./curation.ts";
import { FIRST_DAY } from "./discover.ts";
import type { RepoFiles } from "./fetch.ts";
import { isBuiltIn, type Manifest, pluginsIn } from "./plugin-rules.ts";
import type { Excluded, RepoFacts } from "./types.ts";

export type Repo = { readonly facts: RepoFacts; readonly files: RepoFiles };
export type Selected = { readonly repo: Repo; readonly path: string } & (
	| { readonly type: "plugin"; readonly manifest: Manifest }
	| { readonly type: "project" }
);

type Plugin = Extract<Selected, { type: "plugin" }>;

const EXAMPLE =
	/(^|\/)(examples?|templates?|recipes|samples?|dev|stage|integration|testing|spikes|test-support|test-fixtures|page-tests|host-stub)(\/|$)/;

const BUILT_IN = "copy of one of Pi's built-in plugins";

/** What went wrong with one repository; the others go on. */
export type Failed = (repo: string, error: unknown) => void;

/** Which plugins and repositories the catalogue lists, and why the others are left out. */
export function select(
	repos: readonly Repo[],
	curation: Curation,
	failed: Failed,
): { selected: Selected[]; excluded: Excluded[] } {
	const excluded: Excluded[] = [];
	const leaveOut = (repo: Repo, path: string, name: string | null, reason: string, original?: string) => {
		const id = `${repo.facts.repo}#${path}`;
		excluded.push({ id, repo: repo.facts.repo, path, name, reason, ...(original === undefined ? {} : { original }) });
	};

	const plugins: Plugin[] = [];
	const wholeOut = new Set<Repo>();
	const holdsCopies = new Set<Repo>();
	const pluginsOf = (repo: Repo): Plugin[] => {
		const { facts, files } = repo;
		const found: Plugin[] = [];
		const reason = curation.repos.notListed[facts.repo];
		if (facts.parent !== null && !curation.repos.ownForks.includes(facts.repo)) {
			const why =
				files.ahead === 0 ? "fork without changes" : "fork that nobody has looked at, or with small changes";
			leaveOut(repo, "", null, why, facts.parent.repo);
			wholeOut.add(repo);
			return [];
		}
		if (reason !== undefined) {
			leaveOut(repo, "", null, reason);
			wholeOut.add(repo);
		}
		const isRemoved = (path: string) => isEntryRemoved(curation, { repo: facts.repo, path, type: "plugin" });
		const { plugins, refused } = pluginsIn(files);
		for (const { path, name, reason, outer } of refused)
			if (!isRemoved(path) && (outer === undefined || !isRemoved(outer)))
				leaveOut(repo, path, name, isBuiltIn(name) ? BUILT_IN : reason);
		for (const { path, manifest } of plugins) {
			const { name } = manifest;
			if (isRemoved(path)) continue;
			const prefix = Object.keys(curation.plugins.originalPrefixes).find((each) => name.startsWith(each));
			const original =
				(Object.hasOwn(curation.plugins.originals, name) ? curation.plugins.originals[name] : undefined) ??
				(prefix === undefined || facts.repo.startsWith(`${prefix.slice(0, -1)}/`)
					? undefined
					: curation.plugins.originalPrefixes[prefix]);
			if (isBuiltIn(name)) leaveOut(repo, path, name, BUILT_IN);
			else if (EXAMPLE.test(path) || curation.plugins.examples.includes(name))
				leaveOut(repo, path, name, "example, template or test plugin");
			else if (path.startsWith("archive/")) leaveOut(repo, path, name, "in the repository's archive folder");
			else if (original !== undefined && original !== facts.repo) {
				const own = original.split("/")[0] === facts.repo.split("/")[0];
				leaveOut(
					repo,
					path,
					name,
					own ? "older copy of the author's own plugin" : "copy of another plugin",
					original,
				);
				holdsCopies.add(repo);
			} else found.push({ type: "plugin", repo, path, manifest });
		}
		return found;
	};
	for (const repo of repos)
		try {
			plugins.push(...pluginsOf(repo));
		} catch (error) {
			failed(repo.facts.repo, error);
			wholeOut.add(repo);
		}

	const kept = withoutTwins(plugins, (twin, first) => {
		leaveOut(twin.repo, twin.path, twin.manifest.name, "identical copy", first.repo.facts.repo);
		holdsCopies.add(twin.repo);
	});
	const listed = new Set(kept.map(({ repo }) => repo));
	const projects = repos.flatMap((repo): Selected[] => {
		const name = repo.facts.repo;
		const also = curation.repos.alsoProjects.includes(name);
		if (wholeOut.has(repo) || (listed.has(repo) && !also)) return [];
		if (isEntryRemoved(curation, { repo: name, path: "", type: "project" })) return [];
		if (repo.facts.createdAt < FIRST_DAY) {
			if (!listed.has(repo)) leaveOut(repo, "", null, "older than Pi Roam and without a plugin for it");
			return [];
		}
		if (holdsCopies.has(repo) && !also) {
			leaveOut(repo, "", null, "holds only copies listed elsewhere");
			return [];
		}
		if (repo.facts.description === "" && !Object.keys(repo.files.texts).some((path) => /readme/i.test(path))) {
			leaveOut(repo, "", null, "says nothing about itself");
			return [];
		}
		return [{ type: "project", repo, path: "" }];
	});
	return { selected: [...kept, ...projects], excluded };
}

/** Older repositories come last: a plugin was in one of its own before anybody added it to their dotfiles. */
const isMadeBefore = ({ createdAt: one }: RepoFacts, { createdAt: other }: RepoFacts): boolean =>
	one < FIRST_DAY === other < FIRST_DAY ? one < other : other < FIRST_DAY;

/** Folders with the same content: the oldest repository's stays. */
function withoutTwins(plugins: readonly Plugin[], drop: (twin: Plugin, first: Selected) => void): Plugin[] {
	const contentOf = ({ repo, path }: Selected) =>
		path === "" ? repo.files.root : Object.hasOwn(repo.files.folders, path) ? repo.files.folders[path] : undefined;
	const first = new Map<string, Selected>();
	for (const plugin of plugins) {
		const content = contentOf(plugin);
		const before = content === undefined ? undefined : first.get(content);
		if (content !== undefined && (before === undefined || isMadeBefore(plugin.repo.facts, before.repo.facts)))
			first.set(content, plugin);
	}
	return plugins.filter((plugin) => {
		const original = first.get(contentOf(plugin) ?? "");
		if (original === undefined || original === plugin) return true;
		drop(plugin, original);
		return false;
	});
}
