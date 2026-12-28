import type { EntryBase } from "./types.ts";

/** What a README's install command names, `at` which branch, tag or version. Nothing else of the command is kept. */
type Source = ({ readonly npm: string } | { readonly gitHub: string }) & { readonly at: string | null };

const NPM_NAME = /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/;
const NPM_NAME_MAX = 214;
const GITHUB_REPO = /^[A-Za-z0-9][A-Za-z0-9_-]*\/[A-Za-z0-9_.][A-Za-z0-9_.-]*$/;
const SAFE_PATH = /^(?:[A-Za-z0-9_][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
const REF_MAX = 100;
const COMMIT = /^[0-9a-f]{7,64}$/i;
const PLACEHOLDER = /^(?:ref|tag|branch|version|commit|sha)$/i;

const isNpmName = (name: string): boolean => name.length <= NPM_NAME_MAX && NPM_NAME.test(name);
/** Whether this is plainly the name of a branch or tag. A commit is none: it would keep people on it for good. */
const isRef = (ref: string): boolean =>
	ref.length <= REF_MAX &&
	SAFE_PATH.test(ref) &&
	!ref.includes("..") &&
	!ref.endsWith(".") &&
	!COMMIT.test(ref) &&
	!PLACEHOLDER.test(ref);
/** A version or dist-tag of a package. */
const isVersion = (version: string): boolean => isRef(version) && !version.includes("/");

const withAt = (at: string | null): string => (at === null ? "" : `@${at}`);
const isScopeOf = (repo: string, name: string): boolean => name.startsWith(`@${repo.split("/")[0]!.toLowerCase()}/`);
const fromNpm = (name: string, at: string | null): string => `pi-roam plugin install npm:${name}${withAt(at)}`;
const fromGitHub = (repo: string, at: string | null): string =>
	`pi-roam plugin install git:github.com/${repo}${withAt(at)}`;
const fromFolder = (repo: string, path: string): string =>
	`git clone https://github.com/${repo}\ncd ${repo.split("/")[1]}\npi-roam plugin install ./${path}`;

/** Whether a command is one that this file makes for `repo`. */
export function isPlainInstall(command: string, repo: string): boolean {
	const npm = /^pi-roam plugin install npm:(@?[^@\s]+)(?:@(\S+))?$/.exec(command);
	if (npm !== null) return isNpmName(npm[1]!) && (npm[2] === undefined || isVersion(npm[2]));
	if (!GITHUB_REPO.test(repo)) return false;
	const plain = fromGitHub(repo, null);
	if (command.startsWith(`${plain}@`)) return isRef(command.slice(plain.length + 1));
	const path = command.split("\npi-roam plugin install ./")[1];
	return command === plain || (path !== undefined && SAFE_PATH.test(path) && command === fromFolder(repo, path));
}

function sourceOf(written: string): Source | null {
	const npm = /^npm:(@?[^@\s]+)(?:@(\S*))?$/.exec(written);
	if (npm !== null) {
		const [, name = "", version = ""] = npm;
		return isNpmName(name) ? { npm: name, at: isVersion(version) ? version : null } : null;
	}
	const address =
		/^(?:git:(?:https:\/\/)?|https:\/\/)github\.com\/([^/\s]+\/[^/@\s]+?)(?:\.git)?\/?(?:@(\S*))?$/i.exec(written);
	const [, gitHub = "", ref = ""] = address ?? [];
	return GITHUB_REPO.test(gitHub) ? { gitHub, at: isRef(ref) ? ref : null } : null;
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
	/** Whether the repository is a fork: its `package.json` may still name the original's package. */
	readonly isFork: boolean;
};

/**
 * How to install an entry: from npm, where the entry's text names a package that the repository itself declares, from
 * its repository on GitHub, or from a folder of it. `null` where the text doesn't make it clear.
 */
export function installOf({ entry, packages, own, root, listed, isSingle, isFork }: Installing): string | null {
	const { repo, path, type } = entry;
	if (!GITHUB_REPO.test(repo)) return null;
	const declared = packages.map(({ name, private: isPrivate }) => (isPrivate === true ? null : name));
	const isUsable = (source: Source) =>
		"npm" in source
			? declared.includes(source.npm) && (!isFork || isScopeOf(repo, source.npm))
			: source.gitHub.toLowerCase() === repo.toLowerCase();
	const usable = (texts: readonly (readonly Source[])[]) => texts.map((sources) => sources.filter(isUsable));
	const [ofItsOwn = [], ...others] = usable([own, root, listed].map(({ installed }) => installed));
	const [addressed = [], ...rest] = usable([own, ...(isSingle ? [root] : [])].map(({ addresses }) => addresses));
	const command = commandFrom(ofItsOwn, others.flat(), repo) ?? commandFrom(addressed, rest.flat(), repo);
	if (command !== null) return command;
	if (type !== "plugin") return null;
	if (path === "") return fromGitHub(repo, null);
	const isNamed = [own, root, listed].some(({ folders }) =>
		folders.some((folder) => folder === path || folder.endsWith(`/${path}`)),
	);
	return isNamed && SAFE_PATH.test(path) ? fromFolder(repo, path) : null;
}

/**
 * The command for the first source. The entry's own README says which branch, tag or version; where it names no source,
 * the others count only if all say the same: a repository may have tags for each of its plugins.
 */
function commandFrom(own: readonly Source[], others: readonly Source[], repo: string): string | null {
	const first = own[0] ?? others[0];
	if (first === undefined) return null;
	const same = others.filter((other) =>
		"npm" in first ? "npm" in other && other.npm === first.npm : "gitHub" in other,
	);
	const at = own.length > 0 || same.every((other) => other.at === first.at) ? first.at : null;
	return "npm" in first ? fromNpm(first.npm, at) : fromGitHub(repo, at);
}
