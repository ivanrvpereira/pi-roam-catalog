import { join } from "node:path";
import { type Folder, readJson } from "./folder.ts";
import { NO_SUBMISSIONS, readSubmissions, SUBMISSIONS, type Submissions } from "./submissions.ts";
import type { EntryBase } from "./types.ts";

export type Removal = { readonly repo: string; readonly path?: string; readonly why: string };

/** A plugin a person tried and picked, or a whole repository that is more than the plugins the catalogue lists of it. */
export type Featured = {
	readonly repo: string;
	/** The plugin's folder; without it, the top of the repository. */
	readonly path?: string;
	readonly whole?: {
		readonly title: string;
		readonly summary: string;
		readonly category: string;
		readonly install: string;
		readonly picture: {
			readonly path: string;
			readonly alt: string;
			readonly width: number;
			readonly height: number;
		};
	};
};

/** What a person decided by hand, in `curation/` and `submissions.txt` on the main branch. */
export type Curation = {
	/** Repositories people suggested and a person accepted. */
	readonly submitted: Submissions;
	readonly removed: readonly Removal[];
	/** In the order the page shows them. */
	readonly featured: readonly Featured[];
	readonly repos: {
		readonly related: Readonly<Record<string, "yes" | "no">>;
		/** Forks that became projects of their own. */
		readonly ownForks: readonly string[];
		/** Repositories listed as a project beside their plugins. */
		readonly alsoProjects: readonly string[];
		readonly notListed: Readonly<Record<string, string>>;
	};
	readonly plugins: {
		/** Plugin name → the repository it comes from; the same name elsewhere is a copy. */
		readonly originals: Readonly<Record<string, string>>;
		/** Start of a plugin name → the repository all such plugins come from. */
		readonly originalPrefixes: Readonly<Record<string, string>>;
		readonly examples: readonly string[];
	};
	readonly pictures: {
		readonly skip: readonly { readonly repo: string; readonly picture: string }[];
		readonly add: readonly { readonly repo: string; readonly path: string; readonly picture: string }[];
		/** Animation's file name → which part of it to show, 0 to 1. */
		readonly frames: Readonly<Record<string, number>>;
	};
};

export const NO_CURATION: Curation = {
	submitted: NO_SUBMISSIONS,
	removed: [],
	featured: [],
	repos: { related: {}, ownForks: [], alsoProjects: [], notListed: {} },
	plugins: { originals: {}, originalPrefixes: {}, examples: [] },
	pictures: { skip: [], add: [], frames: {} },
};

export function readCuration({ root }: Folder): Curation {
	const read = <Part extends keyof Curation>(part: Part): Curation[Part] => ({
		...NO_CURATION[part],
		...readJson<Curation[Part]>(join(root, "curation", `${part}.json`), NO_CURATION[part]),
	});
	return {
		submitted: readSubmissions(join(root, SUBMISSIONS)),
		removed: readJson(join(root, "curation", "removed.json"), NO_CURATION.removed),
		featured: readJson(join(root, "curation", "featured.json"), NO_CURATION.featured),
		repos: read("repos"),
		plugins: read("plugins"),
		pictures: read("pictures"),
	};
}

export const same = (one: string, other: string) => one.toLowerCase() === other.toLowerCase();
export const folder = (path: string) => path.replace(/^(\.?\/)+|\/+$/g, "");

export const isRepoRemoved = ({ removed }: Curation, repo: string): boolean =>
	removed.some((each) => each.path === undefined && same(each.repo, repo));

/** Whether a person decided that this entry stays out. */
export const isLeftOutByHand = (
	curation: Curation,
	entry: Pick<EntryBase, "repo" | "path" | "type" | "name">,
): boolean =>
	isEntryRemoved(curation, entry) ||
	curation.repos.related[entry.repo] === "no" ||
	curation.repos.notListed[entry.repo] !== undefined ||
	(entry.type === "plugin" && curation.plugins.examples.includes(entry.name));

/**
 * Whether a removal keeps this entry out. Where a plugin of a repository was removed, the repository itself isn't listed
 * in its place.
 */
export const isEntryRemoved = (
	{ removed, repos }: Curation,
	{ repo, path, type }: Pick<EntryBase, "repo" | "path" | "type">,
): boolean =>
	removed.some(
		(each) =>
			same(each.repo, repo) &&
			(each.path === undefined ||
				folder(each.path) === path ||
				(type === "project" && !repos.alsoProjects.some((also) => same(also, repo)))),
	);
