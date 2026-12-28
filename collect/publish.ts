import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { isChecked } from "./check.ts";
import type { Folder } from "./folder.ts";
import { Problem } from "./problem.ts";
import type { Run } from "./run.ts";
import type { CatalogEntry } from "./types.ts";

/** The branch GitHub Pages serves: always one commit, so that replaced and removed pictures don't pile up. */
export const PAGES_BRANCH = "gh-pages";
const CODE_BRANCH = "main";
const AUTHOR = { name: "Pi Roam catalogue", email: "catalogue@pi-roam-catalog.invalid" };

/** Lets git use the account `gh` is signed in to, for GitHub alone and without storing anything. */
const WITH_GH = [
	"-c",
	"credential.https://github.com.helper=",
	"-c",
	"credential.https://github.com.helper=!gh auth git-credential",
];

export type Repository = {
	/** Clones the repository, or brings its hand-made decisions up to date. */
	prepare(repo: string): Promise<void>;
	/** Puts the published page into the folder where there is none yet: its data is what the next run goes on from. */
	restore(): Promise<void>;
	/** The entries of the public page; `null` before the first time. */
	published(): Promise<CatalogEntry[] | null>;
	/** Puts the checked page online. Answers `false` when it is online already. */
	publish(options: { readonly push: boolean }): Promise<boolean>;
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
		if (/could not resolve host|unable to access|timed out/i.test(stderr)) throw new Problem("offline");
		throw new Problem("git", `git ${args[0]}: ${lastLine(stderr)}`);
	};
	const commitOf = async (ref: string): Promise<string | null> => {
		const { code, stdout } = await attempt(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
		return code === 0 ? stdout.toString("utf8").trim() : null;
	};
	const publishedCommit = async () =>
		(await commitOf(`refs/remotes/origin/${PAGES_BRANCH}`)) ?? (await commitOf(`refs/heads/${PAGES_BRANCH}`));

	return {
		async prepare(repo) {
			if (!existsSync(join(folder.root, ".git"))) {
				if (existsSync(folder.root) && readdirSync(folder.root).length > 0)
					throw new Problem("folder", folder.root);
				mkdirSync(folder.root, { recursive: true });
				const address = `https://github.com/${repo}.git`;
				const { code, stderr } = await run("git", [...WITH_GH, "clone", "--quiet", address, folder.root], {
					signal,
				});
				if (code !== 0) throw new Problem("clone", lastLine(stderr));
			}
			const origin = await attempt(["remote", "get-url", "origin"]);
			const address = origin.stdout.toString("utf8").trim();
			const isIts = new RegExp(`[/:]${repo.replaceAll(".", "\\.")}(\\.git)?$`, "i").test(address);
			if (origin.code !== 0 || !isIts) throw new Problem("folder", folder.root);
			await git(["fetch", "--quiet", "--prune", "origin"]);
			await git(["merge", "--quiet", "--ff-only", `origin/${CODE_BRANCH}`]);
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
			return commit === null
				? null
				: (JSON.parse(await git(["show", `${commit}:data/catalog.json`])) as CatalogEntry[]);
		},
		async publish({ push }) {
			if (!isChecked(folder)) throw new Problem("not-checked");
			freshIndex();
			await onSite(["add", "--all", "--force", "."]);
			const tree = await onSite(["write-tree"]);
			if (!isChecked(folder)) throw new Problem("not-checked");
			const online = await commitOf(push ? `refs/remotes/origin/${PAGES_BRANCH}` : `refs/heads/${PAGES_BRANCH}`);
			if (online !== null && (await git(["rev-parse", `${online}^{tree}`])) === tree) return false;
			const commit = await git(["commit-tree", tree, "-m", "chore: update the catalogue"], {
				GIT_AUTHOR_NAME: AUTHOR.name,
				GIT_AUTHOR_EMAIL: AUTHOR.email,
				GIT_COMMITTER_NAME: AUTHOR.name,
				GIT_COMMITTER_EMAIL: AUTHOR.email,
			});
			await git(["update-ref", `refs/heads/${PAGES_BRANCH}`, commit]);
			if (!push) return true;
			const lease = `--force-with-lease=refs/heads/${PAGES_BRANCH}:${online ?? ""}`;
			await git(["push", "--quiet", lease, "origin", `${commit}:refs/heads/${PAGES_BRANCH}`]);
			await git(["update-ref", `refs/remotes/origin/${PAGES_BRANCH}`, commit]);
			return true;
		},
	};
}

const lastLine = (text: string): string => text.trim().split("\n").at(-1) ?? "";
