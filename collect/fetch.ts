import { existsSync, readdirSync, rmSync } from "node:fs";
import { posix } from "node:path";
import { type Folder, pooled, readJson, write } from "./folder.ts";
import type { GitHub } from "./github.ts";
import type { RepoFacts } from "./types.ts";

/** What is kept of one repository: names and ids of its files, and the text of its manifests and READMEs. */
export type RepoFiles = {
	readonly head: string | null;
	readonly root: string;
	readonly blobs: Readonly<Record<string, readonly [sha: string, size: number]>>;
	readonly folders: Readonly<Record<string, string>>;
	readonly texts: Readonly<Record<string, string>>;
	/** Commits a fork has that its parent doesn't. */
	readonly ahead: number;
};

export const NO_FILES: RepoFiles = { head: null, root: "", blobs: {}, folders: {}, texts: {}, ahead: 0 };
const NOT_ITS_OWN =
	/(^|\/)(node_modules|vendor|dist|build|\.git|test|tests|__tests__|fixtures?|__fixtures__|testdata|third[-_]party)(\/|$)/i;
const README = /(^|\/)readme(\.(md|markdown|mdx|rst|txt))?$/i;
const TEXT_MAX = 400_000;

const folderOf = (path: string): string => (path.includes("/") ? posix.dirname(path) : "");

/** The manifests, their package files, and the READMEs beside or above them. */
export function wantedTexts(blobs: RepoFiles["blobs"]): string[] {
	const paths = Object.keys(blobs);
	const manifests = paths.filter((path) => posix.basename(path) === "plugin.json" && !NOT_ITS_OWN.test(path));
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
	return [...new Set([...manifests, ...packages, ...readmes])].filter((path) => blobs[path]![1] < TEXT_MAX);
}

const fileOf = (repo: string): string => `${repo.replace("/", "__")}.json`;

/** Fetches the repositories that changed, and answers the files of all. Files that stayed the same aren't fetched. */
export async function fetchRepos(
	folder: Folder,
	gitHub: GitHub,
	repos: readonly RepoFacts[],
	done: (count: number) => void = () => {},
): Promise<{ files: Map<string, RepoFiles>; fetched: string[] }> {
	const files = new Map<string, RepoFiles>();
	const fetched: string[] = [];
	await pooled(repos, 6, async (facts) => {
		const file = folder.work("repos", fileOf(facts.repo));
		const before = readJson<RepoFiles>(file, NO_FILES);
		if (facts.head === null) return void files.set(facts.repo, NO_FILES);
		if (before.head === facts.head) return void files.set(facts.repo, before);
		const now = await fetchRepo(gitHub, facts, facts.head, before);
		write(file, JSON.stringify(now));
		files.set(facts.repo, now);
		fetched.push(facts.repo);
		done(fetched.length);
	});
	const kept = new Set(repos.map(({ repo }) => fileOf(repo)));
	if (existsSync(folder.work("repos")))
		for (const name of readdirSync(folder.work("repos"))) if (!kept.has(name)) rmSync(folder.work("repos", name));
	return { files, fetched: fetched.sort() };
}

async function fetchRepo(gitHub: GitHub, facts: RepoFacts, head: string, before: RepoFiles): Promise<RepoFiles> {
	const [tree, ahead] = await Promise.all([gitHub.tree(facts.repo, head), gitHub.ahead(facts)]);
	if (tree === null) return { ...NO_FILES, head };
	const known = new Map(
		Object.entries(before.texts).flatMap(([path, text]) => {
			const id = before.blobs[path]?.[0];
			return id === undefined ? [] : [[id, text] as const];
		}),
	);
	const wanted = wantedTexts(tree.blobs).map((path) => ({ path, id: tree.blobs[path]![0] }));
	const missing = [...new Set(wanted.map(({ id }) => id))].filter((id) => !known.has(id));
	const got = missing.length === 0 ? new Map<string, string>() : await gitHub.texts(facts.repo, missing);
	const texts = Object.fromEntries(
		wanted.flatMap(({ path, id }) => {
			const text = known.get(id) ?? got.get(id);
			return text === undefined ? [] : [[path, text]];
		}),
	);
	return { head, ...tree, texts, ahead };
}
