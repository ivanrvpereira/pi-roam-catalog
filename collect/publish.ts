import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { isChecked, type Published } from "./check.ts";
import type { Folder } from "./folder.ts";
import { locked } from "./lock.ts";
import { Problem } from "./problem.ts";
import type { Run } from "./run.ts";
import type { CatalogEntry } from "./types.ts";

/** The branch GitHub Pages serves: always one commit, so that replaced and removed pictures don't pile up. */
export const PAGES_BRANCH = "gh-pages";
const CODE_BRANCH = "main";
type Rules = { readonly version: number };
/** What a page was made by that doesn't say it. */
const FIRST_RULES: Rules = { version: 1 };
const AUTHOR = { name: "Pi Roam catalogue", email: "catalogue@pi-roam-catalog.invalid" };

/** Lets git use the account `gh` is signed in to, for GitHub alone and without storing anything. */
const WITH_GH = [
	"-c",
	"credential.https://github.com.helper=",
	"-c",
	"credential.https://github.com.helper=!gh auth git-credential",
];

export type Repository = {
	/** Makes a clone of `repo` where there is nothing yet. Never touches a folder that holds something else. */
	claim(repo: string): Promise<void>;
	/** Runs `work` in the clone, which has to be of `repo`, while nothing else works in it. */
	hold<T>(repo: string, work: () => Promise<T>): Promise<T>;
	/** Brings the hand-made decisions up to date. */
	prepare(): Promise<void>;
	/** Puts the published page into the folder where there is none yet: its data is what the next run goes on from. */
	restore(): Promise<void>;
	/** What the public page has; `null` before the first time. */
	published(): Promise<Published | null>;
	/** Puts the checked page online at `repo`. Answers `false` when it is online already. */
	publish(repo: string): Promise<boolean>;
};

export function repositoryAt(folder: Folder, run: Run, signal?: AbortSignal): Repository {
	const attempt = (args: readonly string[], env?: Record<string, string>) =>
		run("git", [...WITH_GH, "-C", folder.root, ...args], { signal, ...(env === undefined ? {} : { env }) });
	/** Runs git on the page's files, with a list of files of its own instead of the clone's. */
	const onSite = async (args: readonly string[]): Promise<string> =>
		git(["--git-dir", join(folder.root, ".git"), "--work-tree", folder.site(), "-C", "site", ...args], {
			GIT_INDEX_FILE: folder.work("site-index"),
		});
	const freshIndex = () => {
		mkdirSync(folder.work(), { recursive: true });
		rmSync(folder.work("site-index"), { force: true });
	};
	const git = async (args: readonly string[], env?: Record<string, string>): Promise<string> => {
		const { code, stdout, stderr } = await attempt(args, env);
		if (code === 0) return stdout.toString("utf8").trim();
		if (/requested URL returned error/i.test(stderr)) throw new Problem("github", lastLine(stderr));
		if (/could not resolve host|unable to access|timed out/i.test(stderr)) throw new Problem("offline");
		throw new Problem("git", `git ${args[0]}: ${lastLine(stderr)}`);
	};
	const commitOf = async (ref: string): Promise<string | null> => {
		const { code, stdout } = await attempt(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
		return code === 0 ? stdout.toString("utf8").trim() : null;
	};
	const publishedCommit = () => commitOf(`refs/remotes/origin/${PAGES_BRANCH}`);
	const requireCloneOf = async (repo: string): Promise<void> => {
		const { stdout } = await attempt(["config", "--get-regexp", "^remote\\.origin\\.(url|pushurl)$"]);
		const addresses = stdout.toString("utf8").trim().split("\n");
		if (!addresses.every((line) => repoAt(line.slice(line.indexOf(" ") + 1)) === repo.toLowerCase()))
			throw new Problem("folder", folder.root);
	};

	return {
		async claim(repo) {
			if (existsSync(join(folder.root, ".git"))) return;
			if (existsSync(folder.root) && (!statSync(folder.root).isDirectory() || readdirSync(folder.root).length > 0))
				throw new Problem("folder", folder.root);
			mkdirSync(folder.root, { recursive: true });
			await git(["init", "--quiet", "--initial-branch", CODE_BRANCH]);
			await git(["remote", "add", "origin", `https://github.com/${repo}.git`]);
			const { code, stderr } = await attempt(["fetch", "--quiet", "origin"]);
			if (code === 0) return;
			rmSync(join(folder.root, ".git"), { recursive: true, force: true });
			throw new Problem("clone", lastLine(stderr));
		},
		async hold(repo, work) {
			if (!existsSync(join(folder.root, ".git"))) throw new Problem("folder", folder.root);
			await requireCloneOf(repo);
			return locked(folder, work);
		},
		async prepare() {
			const branch = await attempt(["symbolic-ref", "--quiet", "--short", "HEAD"]);
			const isOnMain = branch.stdout.toString("utf8").trim() === CODE_BRANCH;
			if (!isOnMain || (await git(["status", "--porcelain", "--untracked-files=no"])) !== "")
				throw new Problem("folder", folder.root);
			await git(["fetch", "--quiet", "--prune", "origin"]);
			await git(["merge", "--quiet", "--ff-only", `refs/remotes/origin/${CODE_BRANCH}`]);
		},
		async restore() {
			const commit = await publishedCommit();
			if (commit === null || existsSync(folder.site("data", "catalog.json"))) return;
			mkdirSync(folder.site(), { recursive: true });
			freshIndex();
			await onSite(["read-tree", commit]);
			await onSite(["checkout-index", "--all", "--force"]);
		},
		async published() {
			const commit = await publishedCommit();
			if (commit === null) return null;
			const entries = JSON.parse(await git(["show", `${commit}:data/catalog.json`])) as CatalogEntry[];
			const { code, stdout } = await attempt(["show", `${commit}:data/rules.json`]);
			const { version } = code === 0 ? (JSON.parse(stdout.toString("utf8")) as Rules) : FIRST_RULES;
			return { entries, rules: version };
		},
		async publish(repo) {
			if (!isChecked(folder)) throw new Problem("not-checked");
			freshIndex();
			await onSite(["add", "--all", "--force", "."]);
			const tree = await onSite(["write-tree"]);
			if (!isChecked(folder)) throw new Problem("not-checked");
			const online = await publishedCommit();
			if (online !== null && (await git(["rev-parse", `${online}^{tree}`])) === tree) return false;
			const commit = await git(["commit-tree", tree, "-m", "chore: update the catalogue"], {
				GIT_AUTHOR_NAME: AUTHOR.name,
				GIT_AUTHOR_EMAIL: AUTHOR.email,
				GIT_COMMITTER_NAME: AUTHOR.name,
				GIT_COMMITTER_EMAIL: AUTHOR.email,
			});
			const lease = `--force-with-lease=refs/heads/${PAGES_BRANCH}:${online ?? ""}`;
			await requireCloneOf(repo);
			await git(["push", "--quiet", lease, "origin", `${commit}:refs/heads/${PAGES_BRANCH}`]);
			await git(["update-ref", `refs/remotes/origin/${PAGES_BRANCH}`, commit]);
			return true;
		},
	};
}

/** The repository an address on GitHub names, in lower case; `null` for any other address. */
function repoAt(address: string): string | null {
	const at =
		/^(?:https:\/\/(?:[^/@]+@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([^/]+\/[^/]+?)(?:\.git)?\/?$/i.exec(
			address,
		);
	return at === null ? null : at[1]!.toLowerCase();
}

const lastLine = (text: string): string => text.trim().split("\n").at(-1) ?? "";
