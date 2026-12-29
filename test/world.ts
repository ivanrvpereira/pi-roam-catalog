import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NO_DECIDERS } from "../collect/decider.ts";
import { type Folder, folderAt, write } from "../collect/folder.ts";
import type { GitHub, Unanswered } from "../collect/github.ts";
import { runLog } from "../collect/log.ts";
import { isFacet } from "../collect/plugin-rules.ts";
import { Problem } from "../collect/problem.ts";
import type { AskModel } from "../collect/questions.ts";
import { SUBMISSIONS } from "../collect/submissions.ts";
import type { RepoFacts } from "../collect/types.ts";
import type { Tools } from "../collect/update.ts";

const PAGE = new URL("../page", import.meta.url).pathname;
const id = (text: string): string => createHash("sha1").update(text).digest("hex");

export type Repo = Partial<RepoFacts> & {
	readonly repo: string;
	files: Record<string, string>;
	readonly isPrivate?: boolean;
	/** The name it had before it was renamed. */
	readonly before?: string;
};

/** A `plugin.json` that Pi Roam takes. */
export const manifest = (name: string, more: object = {}): string =>
	JSON.stringify({ name, version: "1.0.0", title: name, description: "Counts things.", ...more });

/** The files of a plugin in a folder of its repository. */
export const inFolder = (folder: string, name: string, more: object = {}): Record<string, string> => ({
	[`${folder}/plugin.json`]: manifest(name, more),
	[`${folder}/server.ts`]: "",
});

/** A repository that says in its `package.json` that it is for Pi Roam and holds only what `files` has. */
export const suite = (repo: string, files: Record<string, string>, more: Partial<Repo> = {}): Repo => ({
	repo,
	createdAt: "2026-12-20T10:00:00Z",
	licence: "MIT",
	...more,
	files: { "package.json": JSON.stringify({ peerDependencies: { "@earendil-works/pi-roam": "*" } }), ...files },
});

/** A plugin's repository, public since the first days and open to copy unless said otherwise. */
export const plugin = (repo: string, more: Partial<Repo> = {}): Repo => ({
	repo,
	createdAt: "2026-12-20T10:00:00Z",
	licence: "MIT",
	...more,
	files: {
		"plugin.json": manifest(`${repo.split("/")[0]}.${repo.split("/")[1]}`.toLowerCase(), {
			$schema: "https://pi.dev/schemas/pi-roam-plugin.schema.json",
			title: `The ${repo.split("/")[1]}`,
		}),
		"server.ts": "",
		"README.md": `# ${repo}\n\nIt counts things.\n`,
		...more.files,
	},
});

export const PNG = Buffer.alloc(9000, 7);
PNG.set(Buffer.from("\x89PNG\r\n\x1a\n", "latin1"));
PNG.writeUInt32BE(1000, 16);
PNG.writeUInt32BE(600, 20);

export type World = {
	repos: Repo[];
	/** What the model is asked about: the title or repository of each call. */
	readonly asked: string[];
	/** GitHub calls that hand over file names or content, as `kind repo`. */
	readonly read: string[];
	readonly factsAsked: string[];
	/** Calls GitHub has no answer for, as `kind repo`. */
	readonly failing: Set<string>;
	directory: string;
	readonly folder: Folder;
	tools(askModel?: AskModel | null): Tools;
	close(): void;
};

export function world(...repos: Repo[]): World {
	const root = mkdtempSync(join(tmpdir(), "catalog-test-"));
	cpSync(PAGE, join(root, "page"), { recursive: true });
	write(join(root, SUBMISSIONS), "");
	const headOf = ({ files }: Repo) => id(JSON.stringify(files));
	const found = (name: string) =>
		made.repos.find(({ repo, before }) => [repo, before].some((each) => each?.toLowerCase() === name.toLowerCase()));
	const factsOf = (repo: Repo): RepoFacts => ({
		owner: repo.repo.split("/")[0]!,
		description: "",
		topics: [],
		createdAt: "2026-12-20T10:00:00Z",
		pushedAt: "2026-12-21T10:00:00Z",
		stars: 1,
		archived: false,
		licence: null,
		branch: "main",
		parent: null,
		...repo,
		head: headOf(repo),
	});
	const answer = (call: string) => {
		if (made.failing.has(call)) throw new Problem("github", "HTTP 502");
	};
	const gitHub: GitHub = {
		searchRepos: async () => ({ total: made.repos.length, repos: made.repos.map(({ repo }) => repo), next: null }),
		searchCode: async () => ({ total: 0, repos: [] }),
		facts: async (names) => {
			made.factsAsked.push(...names);
			return new Map(
				names.map((name): [string, RepoFacts | Unanswered] => {
					const repo = found(name);
					if (made.failing.has(`facts ${name}`)) return [name, "unknown"];
					return [name, repo === undefined || repo.isPrivate ? "gone" : factsOf(repo)];
				}),
			);
		},
		tree: async (name) => {
			made.read.push(`tree ${name}`);
			answer(`tree ${name}`);
			const { files } = found(name)!;
			const blobs = Object.fromEntries(
				Object.entries(files).map(([path, text]) => [path, [id(text), 9000] as const]),
			);
			const paths = Object.keys(files);
			const top = [...new Set(paths.map((path) => path.split("/")[0]!))].sort();
			return {
				root: headOf({ files } as Repo),
				blobs,
				folders: {},
				facets: paths.filter(isFacet),
				top,
				isWhole: true,
			};
		},
		texts: async (name, ids) => {
			made.read.push(`texts ${name}`);
			answer(`texts ${name}`);
			const byId = new Map(Object.values(found(name)!.files).map((text) => [id(text), text]));
			return new Map(ids.map((each) => [each, byId.get(each)!]));
		},
		ahead: async () => 0,
		file: async () => {
			answer("file");
			return made.directory;
		},
		attachments: async () => new Map(),
	};
	const describe: AskModel = async ({ user }) => {
		const { title, repo } = JSON.parse(user) as { title?: string; repo?: string };
		made.asked.push(title ?? repo!);
		return JSON.stringify({
			related: "unsure",
			category: "Fun & games",
			summary: "Counts the things you own.",
			tags: ["counter", "things"],
		});
	};
	const made: World = {
		repos,
		asked: [],
		read: [],
		factsAsked: [],
		failing: new Set(),
		directory: "[]",
		folder: folderAt(root),
		tools: (askModel = describe) => ({
			run: async () => ({ code: 0, stdout: Buffer.from(""), stderr: "" }),
			gitHub,
			repository: {
				claim: async () => {},
				hold: async (_repo, work) => work(),
				prepare: async () => {},
				restore: async () => {},
				published: async () => null,
				publish: async () => true,
			},
			pictures: {
				measure: async () => ({ width: 1000, height: 600, frames: 1, pieces: false }),
				still: async () => Buffer.from("still"),
				thumb: async () => Buffer.from("thumb"),
			},
			fetchPicture: async () => PNG,
			fetchJson: async () => ({ objects: [] }),
			now: () => new Date("2026-12-28T03:00:00Z"),
			askModel,
			deciders: NO_DECIDERS,
			log: runLog(made.folder),
		}),
		close: () => rmSync(root, { recursive: true, force: true }),
	};
	return made;
}

export const curate = ({ folder }: World, file: string, content: unknown): void =>
	write(join(folder.root, "curation", file), JSON.stringify(content));

export const readCatalog = ({ folder }: World) =>
	JSON.parse(
		readFileSync(folder.site("data", "catalog.json"), "utf8"),
	) as import("../collect/types.ts").CatalogEntry[];

const git = (folder: string, ...args: string[]): string =>
	execFileSync("git", ["-c", "user.name=Ann", "-c", "user.email=ann@example.com", "-C", folder, ...args], {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	}).trim();

export type LocalGitHub = {
	readonly place: string;
	/** Where `repo` lies. */
	at(repo: string): string;
	/** Makes `repo` with the page and the files given on its main branch, or changes these files there. */
	push(repo: string, files?: Readonly<Record<string, string>>): void;
	readonly git: typeof git;
	close(): void;
};

/** Repositories of this machine that git finds at `https://github.com/`, for everything this process runs. */
export function localGitHub(): LocalGitHub {
	const place = realpathSync(mkdtempSync(join(tmpdir(), "catalog-github-")));
	const env = {
		GIT_CONFIG_GLOBAL: "/dev/null",
		GIT_CONFIG_COUNT: "2",
		GIT_CONFIG_KEY_0: `url.${place}/.insteadOf`,
		GIT_CONFIG_VALUE_0: "https://github.com/",
		// Without an address git asks the network for this machine's name, which can take seconds for each command.
		GIT_CONFIG_KEY_1: "user.email",
		GIT_CONFIG_VALUE_1: "ann@example.com",
	};
	const before = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]]));
	Object.assign(process.env, env);
	const at = (repo: string) => join(place, `${repo}.git`);
	return {
		place,
		at,
		git,
		push(repo, files = {}) {
			const copy = join(place, "copies", repo);
			mkdirSync(copy, { recursive: true });
			mkdirSync(at(repo), { recursive: true });
			git(copy, "init", "--quiet", "--initial-branch", "main");
			git(at(repo), "init", "--quiet", "--bare", "--initial-branch", "main");
			cpSync(PAGE, join(copy, "page"), { recursive: true });
			for (const [path, text] of Object.entries({ ".gitignore": "site/\nwork/\n", [SUBMISSIONS]: "", ...files }))
				write(join(copy, path), text);
			git(copy, "add", "--all");
			git(copy, "commit", "--quiet", "--message", "Change");
			git(copy, "push", "--quiet", at(repo), "main");
		},
		close() {
			for (const [name, value] of Object.entries(before))
				if (value === undefined) delete process.env[name];
				else process.env[name] = value;
			rmSync(place, { recursive: true, force: true });
		},
	};
}
