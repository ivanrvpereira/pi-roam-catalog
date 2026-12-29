import { existsSync, readdirSync, rmSync } from "node:fs";
import { posix } from "node:path";
import { type Folder, pooled, readJson, write } from "./folder.ts";
import type { GitHub } from "./github.ts";
import { areTooMany, Problem, reasonOf } from "./problem.ts";
import type { RepoFacts } from "./types.ts";

/** What is kept of one repository: names and ids of its files, and the text of its manifests and READMEs. */
export type RepoFiles = {
	readonly head: string | null;
	readonly root: string;
	readonly blobs: Readonly<Record<string, readonly [sha: string, size: number]>>;
	readonly folders: Readonly<Record<string, string>>;
	readonly texts: Readonly<Record<string, string>>;
	/** The files Pi Roam would run, in and below the folders with a manifest. Unknown in what was read before they were noted. */
	readonly facets?: readonly string[];
	/** Commits a fork has that its parent doesn't; `null` where GitHub doesn't say. */
	readonly ahead: number | null;
};

export const NO_FILES: RepoFiles = { head: null, root: "", blobs: {}, folders: {}, texts: {}, facets: [], ahead: 0 };
const NOT_ITS_OWN =
	/(^|\/)(node_modules|vendor|dist|build|\.git|test|tests|__tests__|fixtures?|__fixtures__|testdata|third[-_]party)(\/|$)/i;
export const README = /(^|\/)readme(\.(md|markdown|mdx|rst|txt))?$/i;
/** What is read of one repository, far more than any that isn't made to take long has. */
export const TEXT_MAX = 400_000;
const TEXTS_MAX = 10_000_000;
export const PLUGINS_MAX = 500;
const PATH_MAX = 500;

export const folderOf = (path: string): string => (path.includes("/") ? posix.dirname(path) : "");

export const manifestsIn = (paths: readonly string[]): string[] =>
	paths.filter((path) => posix.basename(path) === "plugin.json" && !NOT_ITS_OWN.test(path));

/** Plugins that are left out because their repository has too many. */
export const pluginsUnread = ({ blobs }: RepoFiles): number =>
	Math.max(0, manifestsIn(Object.keys(blobs)).length - PLUGINS_MAX);

/** The manifests, their package files, and the READMEs beside or above them. */
export function wantedTexts(blobs: RepoFiles["blobs"]): string[] {
	const paths = Object.keys(blobs);
	const manifests = manifestsIn(paths).slice(0, PLUGINS_MAX);
	const folders = new Set(["", ...manifests.map(folderOf)]);
	const near = new Set(folders);
	for (let folder of folders)
		while (folder !== "") {
			folder = folderOf(folder);
			near.add(folder);
		}
	const packages = paths.filter((path) => posix.basename(path) === "package.json" && folders.has(folderOf(path)));
	const readmes = paths.filter(
		(path) =>
			README.test(path) &&
			(near.has(folderOf(path)) || [".github/readme.md", "docs/readme.md"].includes(path.toLowerCase())),
	);
	let size = 0;
	return [...new Set([...manifests, ...packages, ...readmes])].filter((path) => {
		if (blobs[path]![1] >= TEXT_MAX || size + blobs[path]![1] > TEXTS_MAX) return false;
		size += blobs[path]![1];
		return true;
	});
}

const fileOf = (repo: string): string => `${repo.replace("/", "__")}.json`;

/**
 * Fetches the repositories that changed, and answers the files of all. Files that stayed the same aren't fetched. One
 * that GitHub gives no whole answer for has the files known from before, or none, and is fetched again the next time.
 */
export async function fetchRepos(
	folder: Folder,
	gitHub: GitHub,
	repos: readonly RepoFacts[],
	{ done, signal }: { readonly done: (count: number, repo: string) => void; readonly signal: AbortSignal | undefined },
): Promise<{ readonly files: Map<string, RepoFiles>; readonly failed: Map<string, string> }> {
	const files = new Map<string, RepoFiles>();
	const failed = new Map<string, string>();
	let fetched = 0;
	await pooled(repos, 6, async (facts) => {
		const file = folder.work("repos", fileOf(facts.repo));
		const before = readJson<RepoFiles>(file, NO_FILES);
		if (facts.head === null) return void files.set(facts.repo, NO_FILES);
		if (before.head === facts.head && before.facets !== undefined) return void files.set(facts.repo, before);
		try {
			const now = await fetchRepo(gitHub, facts, facts.head, before);
			write(file, JSON.stringify(now));
			files.set(facts.repo, now);
			fetched += 1;
			done(fetched, facts.repo);
		} catch (error) {
			failed.set(facts.repo, reasonOf(error, signal));
			if (areTooMany(failed.size, repos.length))
				throw new Problem("github", `${failed.size} repositories couldn't be read: ${reasonOf(error)}`);
			if (before.head !== null) files.set(facts.repo, before);
		}
	});
	const kept = new Set(repos.map(({ repo }) => fileOf(repo)));
	if (existsSync(folder.work("repos")))
		for (const name of readdirSync(folder.work("repos"))) if (!kept.has(name)) rmSync(folder.work("repos", name));
	return { files, failed };
}

/** The files of one repository. What is the same as `before` isn't asked for again. */
export async function fetchRepo(gitHub: GitHub, facts: RepoFacts, head: string, before: RepoFiles): Promise<RepoFiles> {
	const { root, folders, isWhole, ...tree } = await gitHub.tree(facts.repo, head);
	if (!isWhole) throw new Problem("github", "more files than GitHub lists");
	const ahead = await gitHub.ahead(facts);
	const known = new Map(
		Object.entries(before.texts).flatMap(([path, text]) => {
			const id = before.blobs[path]?.[0];
			return id === undefined ? [] : [[id, text] as const];
		}),
	);
	const blobs = Object.fromEntries(Object.entries(tree.blobs).filter(([path]) => path.length <= PATH_MAX));
	const withManifest = new Set(manifestsIn(Object.keys(blobs)).map(folderOf));
	const facets = tree.facets.filter((path) => {
		const folder = folderOf(path);
		return withManifest.has(folder) || (posix.basename(folder) === "src" && withManifest.has(folderOf(folder)));
	});
	const wanted = wantedTexts(blobs).map((path) => ({ path, id: blobs[path]![0] }));
	const missing = [...new Set(wanted.map(({ id }) => id))].filter((id) => !known.has(id));
	const got = missing.length === 0 ? new Map<string, string>() : await gitHub.texts(facts.repo, missing);
	const texts = Object.fromEntries(
		wanted.flatMap(({ path, id }) => {
			const text = known.get(id) ?? got.get(id);
			return text === undefined ? [] : [[path, text]];
		}),
	);
	return { head, root, folders, blobs, texts, facets, ahead };
}
