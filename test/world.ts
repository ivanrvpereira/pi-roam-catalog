import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Folder, folderAt, write } from "../collect/folder.ts";
import type { GitHub } from "../collect/github.ts";
import type { AskModel } from "../collect/questions.ts";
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

/** A plugin's repository, public since the first days and open to copy unless said otherwise. */
export const plugin = (repo: string, more: Partial<Repo> = {}): Repo => ({
	repo,
	createdAt: "2026-12-20T10:00:00Z",
	licence: "MIT",
	...more,
	files: {
		"plugin.json": JSON.stringify({
			$schema: "https://pi.dev/schemas/pi-roam-plugin.schema.json",
			name: `${repo.split("/")[0]}.${repo.split("/")[1]}`,
			title: `The ${repo.split("/")[1]}`,
			description: "Counts things.",
		}),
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
	/** What the model is asked, one list of titles or repositories for each call. */
	readonly asked: string[][];
	/** GitHub calls that hand over file names or content, as `kind repo`. */
	readonly read: string[];
	readonly factsAsked: string[];
	readonly folder: Folder;
	tools(askModel?: AskModel | null): Tools;
	close(): void;
};

export function world(...repos: Repo[]): World {
	const root = mkdtempSync(join(tmpdir(), "catalog-test-"));
	cpSync(PAGE, join(root, "page"), { recursive: true });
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
	const gitHub: GitHub = {
		searchRepos: async () => ({ total: made.repos.length, repos: made.repos.map(({ repo }) => repo), next: null }),
		searchCode: async () => ({ total: 0, repos: [] }),
		facts: async (names) => {
			made.factsAsked.push(...names);
			return new Map(
				names.map((name) => {
					const repo = found(name);
					return [name, repo === undefined || repo.isPrivate ? null : factsOf(repo)];
				}),
			);
		},
		evidence: async (names) => {
			made.read.push(...names.map((name) => `evidence ${name}`));
			return new Map(
				names.map((name) => {
					const { files } = found(name)!;
					const rootFiles = Object.keys(files);
					return [
						name,
						{ rootFiles, pluginJson: files["plugin.json"] ?? "", packageJson: files["package.json"] ?? "" },
					];
				}),
			);
		},
		tree: async (name) => {
			made.read.push(`tree ${name}`);
			const { files } = found(name)!;
			const blobs = Object.fromEntries(
				Object.entries(files).map(([path, text]) => [path, [id(text), 9000] as const]),
			);
			return { root: id(JSON.stringify(files)), blobs, folders: {} };
		},
		texts: async (name, ids) => {
			made.read.push(`texts ${name}`);
			const byId = new Map(Object.values(found(name)!.files).map((text) => [id(text), text]));
			return new Map(ids.map((each) => [each, byId.get(each)!]));
		},
		ahead: async () => 0,
		file: async () => "[]",
		attachments: async () => new Map(),
	};
	const describe: AskModel = async ({ user }) => {
		const items = JSON.parse(user).items as { i: number; title?: string; repo?: string }[];
		made.asked.push(items.map(({ title, repo }) => title ?? repo!));
		return JSON.stringify({
			answers: items.map(({ i }) => ({
				i,
				related: "unsure",
				category: "Fun & games",
				summary: "Counts the things you own.",
				tags: ["counter", "things"],
			})),
		});
	};
	const made: World = {
		repos,
		asked: [],
		read: [],
		factsAsked: [],
		folder: folderAt(root),
		tools: (askModel = describe) => ({
			run: async () => ({ code: 0, stdout: Buffer.from(""), stderr: "" }),
			gitHub,
			repository: {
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
