import type { EntryBase } from "./types.ts";

/** What a README's install command names. Nothing else of the command is kept. */
type Source = { readonly npm: string } | { readonly gitHub: string };

const NPM_NAME = /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/;
const NPM_NAME_MAX = 214;
const GITHUB_REPO = /^[A-Za-z0-9][A-Za-z0-9_-]*\/[A-Za-z0-9_.][A-Za-z0-9_.-]*$/;
const SAFE_PATH = /^(?:[A-Za-z0-9_][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_][A-Za-z0-9_.-]*$/;

const isNpmName = (name: string): boolean => name.length <= NPM_NAME_MAX && NPM_NAME.test(name);
const fromNpm = (name: string): string => `pi-roam plugin install npm:${name}`;
const fromGitHub = (repo: string): string => `pi-roam plugin install git:github.com/${repo}`;
const fromFolder = (repo: string, path: string): string =>
	`git clone https://github.com/${repo}\ncd ${repo.split("/")[1]}\npi-roam plugin install ./${path}`;

/** Whether a command is one that this file makes for `repo`. */
export function isPlainInstall(command: string, repo: string): boolean {
	const source = /^pi-roam plugin install npm:(\S+)$/.exec(command)?.[1];
	if (source !== undefined) return isNpmName(source);
	if (!GITHUB_REPO.test(repo)) return false;
	const path = command.split("\npi-roam plugin install ./")[1];
	return (
		command === fromGitHub(repo) || (path !== undefined && SAFE_PATH.test(path) && command === fromFolder(repo, path))
	);
}

function sourceOf(written: string): Source | null {
	const npm = /^npm:(@?[^@\s]+)(?:@[\w.^~-]+)?$/.exec(written)?.[1];
	if (npm !== undefined) return isNpmName(npm) ? { npm } : null;
	const gitHub =
		/^(?:git:(?:https:\/\/)?|https:\/\/)github\.com\/([^/\s]+\/[^/@\s]+?)(?:\.git)?\/?(?:@[\w./-]+)?$/i.exec(
			written,
		)?.[1];
	return gitHub !== undefined && GITHUB_REPO.test(gitHub) ? { gitHub } : null;
}

const INSTALL = /\bplugin install\s+(?:--yes\s+)?(["']?)([^\s"'`]+)\1(?=[\s`]|$)/g;
const ADDRESS = /`((?:git:|https:\/\/)github\.com\/[^\s`]+)`/g;

const FOLDER = /\bplugin install\s+(?:--yes\s+)?["']?([^\s"'`]+)/g;

/** What a text says about installing, in its order. */
export type Commands = {
	/** What its install commands name. */
	readonly installed: readonly Source[];
	/** Addresses on GitHub written as code, without a command. */
	readonly addresses: readonly Source[];
	/** The folders its install commands name, or anything else they do. */
	readonly folders: readonly string[];
};

export function commandsIn(text: string): Commands {
	const lines = text.split("\n");
	const named = (shape: RegExp, group: number) =>
		lines.flatMap((line) => [...line.matchAll(shape)].map((found) => found[group]!));
	const sources = (written: readonly string[]) => written.map(sourceOf).filter((source) => source !== null);
	return {
		installed: sources(named(INSTALL, 2)),
		addresses: sources(named(ADDRESS, 1)),
		folders: named(FOLDER, 1).map((folder) => folder.replace(/\/$/, "")),
	};
}

export type Installing = {
	readonly entry: Pick<EntryBase, "repo" | "path" | "type">;
	/** The entry's own `package.json` and the repository's. */
	readonly packages: readonly Readonly<Record<string, unknown>>[];
	/** What the README says about this entry, and what the repository's own README says. */
	readonly own: Commands;
	readonly root: Commands;
	/** The command pi-roam-directory lists. */
	readonly listed: Commands;
	/** Whether the repository holds no other plugin. */
	readonly isSingle: boolean;
};

/**
 * How to install an entry: from npm, where the entry's text names a package that the repository itself declares, from
 * its repository on GitHub, or from a folder of it. `null` where the text doesn't make it clear.
 */
export function installOf({ entry, packages, own, root, listed, isSingle }: Installing): string | null {
	const { repo, path, type } = entry;
	if (!GITHUB_REPO.test(repo)) return null;
	const declared = packages.map(({ name, private: isPrivate }) => (isPrivate === true ? null : name));
	const isUsable = (source: Source) =>
		"npm" in source ? declared.includes(source.npm) : source.gitHub.toLowerCase() === repo.toLowerCase();
	const source =
		[own, root, listed].flatMap(({ installed }) => installed).find(isUsable) ??
		[own, ...(isSingle ? [root] : [])].flatMap(({ addresses }) => addresses).find(isUsable);
	if (source !== undefined) return "npm" in source ? fromNpm(source.npm) : fromGitHub(repo);
	if (type !== "plugin") return null;
	if (path === "") return fromGitHub(repo);
	return SAFE_PATH.test(path) &&
		[own, root, listed].some(({ folders }) =>
			folders.some((folder) => folder === path || folder.endsWith(`/${path}`)),
		)
		? fromFolder(repo, path)
		: null;
}
