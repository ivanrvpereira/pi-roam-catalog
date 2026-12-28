import type { RepoFiles } from "./fetch.ts";
import { parsed } from "./select.ts";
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

const sourcesIn = (text: string, shape: RegExp, group: number): Source[] =>
	text.split("\n").flatMap((line) =>
		[...line.matchAll(shape)].flatMap((found) => {
			const source = sourceOf(found[group]!);
			return source === null ? [] : [source];
		}),
	);

export type Installing = {
	readonly entry: Pick<EntryBase, "repo" | "path" | "type">;
	readonly files: RepoFiles;
	/** What the README says about this entry, and what the repository's own README says. */
	readonly own: string;
	readonly root: string;
	/** The command pi-roam-directory lists. */
	readonly listed: string;
	/** Whether the repository holds no other plugin. */
	readonly isSingle: boolean;
};

/**
 * How to install an entry: from npm, where the entry's text names a package that the repository itself declares, from
 * its repository on GitHub, or from a folder of it. `null` where the text doesn't make it clear.
 */
export function installOf({ entry, files, own, root, listed, isSingle }: Installing): string | null {
	const { repo, path, type } = entry;
	if (!GITHUB_REPO.test(repo)) return null;
	const packageAt = (folder: string) => {
		const { name, private: isPrivate } = parsed(
			files.texts[folder === "" ? "package.json" : `${folder}/package.json`],
		);
		return typeof name === "string" && isPrivate !== true ? name : null;
	};
	const declared = [packageAt(path), packageAt("")];
	const isUsable = (source: Source) =>
		"npm" in source ? declared.includes(source.npm) : source.gitHub.toLowerCase() === repo.toLowerCase();
	const source =
		[own, root, listed].flatMap((text) => sourcesIn(text, INSTALL, 2)).find(isUsable) ??
		[own, ...(isSingle ? [root] : [])].flatMap((text) => sourcesIn(text, ADDRESS, 1)).find(isUsable);
	if (source !== undefined) return "npm" in source ? fromNpm(source.npm) : fromGitHub(repo);
	if (type !== "plugin") return null;
	if (path === "") return fromGitHub(repo);
	return SAFE_PATH.test(path) && [own, root, listed].some((text) => installsFolder(text, path))
		? fromFolder(repo, path)
		: null;
}

/** Whether a command installs a folder that ends in `path`. */
const installsFolder = (text: string, path: string): boolean =>
	text
		.split("\n")
		.flatMap((line) => [...line.matchAll(/\bplugin install\s+(?:--yes\s+)?["']?([^"'`]+)/g)])
		.some(([, written]) => {
			const folder = written!.replace(/\s.*$/, "").replace(/\/$/, "");
			return folder === path || folder.endsWith(`/${path}`);
		});
