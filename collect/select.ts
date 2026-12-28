import type { Curation } from "./curation.ts";
import { isEntryRemoved } from "./curation.ts";
import type { RepoFiles } from "./fetch.ts";
import type { Excluded, RepoFacts } from "./types.ts";

export type Repo = { readonly facts: RepoFacts; readonly files: RepoFiles };
export type Manifest = { readonly name: string; readonly [field: string]: unknown };
export type Selected = { readonly repo: Repo; readonly path: string } & (
	| { readonly type: "plugin"; readonly manifest: Manifest }
	| { readonly type: "project" }
);

type Plugin = Extract<Selected, { type: "plugin" }>;

const EXAMPLE =
	/(^|\/)(examples?|templates?|recipes|samples?|dev|stage|integration|testing|spikes|test-support|test-fixtures|page-tests|host-stub)(\/|$)/;

export const parsed = (text: string | undefined): Readonly<Record<string, unknown>> => {
	try {
		const value: unknown = JSON.parse(text ?? "{}");
		return typeof value === "object" && value !== null && !Array.isArray(value)
			? (value as Record<string, unknown>)
			: {};
	} catch {
		return {};
	}
};

const NAME_MAX = 200;
const isName = (value: unknown): boolean => typeof value === "string" && value.length <= NAME_MAX;

function manifestsOf({ files }: Repo): { readonly path: string; readonly manifest: Manifest }[] {
	return Object.keys(files.texts)
		.filter((path) => /(^|\/)plugin\.json$/.test(path))
		.map((path) => ({ path: path.replace(/\/?plugin\.json$/, ""), manifest: parsed(files.texts[path]) }))
		.filter((each): each is { path: string; manifest: Manifest } => isName(each.manifest.name))
		.sort((a, b) => (a.path < b.path ? -1 : 1));
}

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
		for (const { path, manifest } of manifestsOf(repo)) {
			const { name } = manifest;
			if (isEntryRemoved(curation, { repo: facts.repo, path, type: "plugin" })) continue;
			const prefix = Object.keys(curation.plugins.originalPrefixes).find((each) => name.startsWith(each));
			const original =
				(Object.hasOwn(curation.plugins.originals, name) ? curation.plugins.originals[name] : undefined) ??
				(prefix === undefined || facts.repo.startsWith(`${prefix.slice(0, -1)}/`)
					? undefined
					: curation.plugins.originalPrefixes[prefix]);
			const why = curation.plugins.notListed[`${facts.repo}#${path}`];
			if (why !== undefined) leaveOut(repo, path, name, why);
			else if (name.startsWith("pi.")) leaveOut(repo, path, name, "copy of one of Pi's built-in plugins");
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

/** Folders with the same content: the oldest repository's stays. */
function withoutTwins(plugins: readonly Plugin[], drop: (twin: Plugin, first: Selected) => void): Plugin[] {
	const contentOf = ({ repo, path }: Selected) =>
		path === "" ? repo.files.root : Object.hasOwn(repo.files.folders, path) ? repo.files.folders[path] : undefined;
	const first = new Map<string, Selected>();
	for (const plugin of plugins) {
		const content = contentOf(plugin);
		const before = content === undefined ? undefined : first.get(content);
		if (content !== undefined && (before === undefined || plugin.repo.facts.createdAt < before.repo.facts.createdAt))
			first.set(content, plugin);
	}
	return plugins.filter((plugin) => {
		const original = first.get(contentOf(plugin) ?? "");
		if (original === undefined || original === plugin) return true;
		drop(plugin, original);
		return false;
	});
}
