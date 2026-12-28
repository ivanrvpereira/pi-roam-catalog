import { setTimeout as sleep } from "node:timers/promises";
import { chunks, pooled } from "./folder.ts";
import { isFacet } from "./plugin-rules.ts";
import { areTooMany, Problem, reasonOf } from "./problem.ts";
import type { Run } from "./run.ts";
import type { RepoFacts } from "./types.ts";

export type Evidence = { readonly rootFiles: string[]; readonly pluginJson: string; readonly packageJson: string };
export type Tree = {
	readonly root: string;
	/** Path → content id and size, of manifests, READMEs and pictures alone. */
	readonly blobs: Readonly<Record<string, readonly [sha: string, size: number]>>;
	readonly folders: Readonly<Record<string, string>>;
	/** The files with a name Pi Roam runs a plugin's code from. */
	readonly facets: readonly string[];
};
export type Found = { readonly total: number; readonly repos: string[]; readonly next: string | null };

/** `"gone"`: GitHub says that there is no such repository. `"unknown"`: it gave no whole answer. */
export type Unanswered = "gone" | "unknown";

/** What a run asks of GitHub. A question about one repository that GitHub doesn't answer throws. Repository names go in and come out as `owner/name`. */
export type GitHub = {
	searchRepos(query: string, after: string | null): Promise<Found>;
	searchCode(query: string, page: number): Promise<{ readonly total: number; readonly repos: string[] }>;
	/** By the name asked for. A renamed repository has its new name in it, one that isn't public is `"gone"`. */
	facts(repos: readonly string[]): Promise<Map<string, RepoFacts | Unanswered>>;
	evidence(repos: readonly string[]): Promise<Map<string, Evidence | Unanswered>>;
	tree(repo: string, head: string): Promise<Tree>;
	/** Text by content id; one that is no text is left out. */
	texts(repo: string, ids: readonly string[]): Promise<Map<string, string>>;
	/** Commits a fork has that its parent doesn't; `null` where GitHub doesn't say. */
	ahead(fork: RepoFacts): Promise<number | null>;
	file(repo: string, path: string): Promise<string>;
	/** The signed address GitHub's own page of the README uses for each attached picture, by the picture's id. */
	attachments(repo: string): Promise<Map<string, string>>;
};

const PICTURE = /\.(png|jpe?g|webp|gif)$/i;
export const isWanted = (path: string): boolean =>
	/(^|\/)(plugin\.json|package\.json|readme[^/]*)$/i.test(path) || PICTURE.test(path);

// biome-ignore lint/suspicious/noExplicitAny: GitHub's answers, in the shape each query asks for.
type Json = { readonly [key: string]: any };
type GraphError = { readonly type?: string; readonly path?: readonly (string | number)[]; readonly message: string };

const FACTS = `nameWithOwner isPrivate description isFork isArchived createdAt pushedAt stargazerCount
licenseInfo{spdxId} defaultBranchRef{name target{oid}} owner{login} parent{nameWithOwner defaultBranchRef{name}}
repositoryTopics(first:20){nodes{topic{name}}}`;
const EVIDENCE = `tree:object(expression:"HEAD:"){... on Tree{entries{name}}}
plugin:object(expression:"HEAD:plugin.json"){... on Blob{text}} pkg:object(expression:"HEAD:package.json"){... on Blob{text}}`;

const CODE_SEARCH_GAP_MS = 6_700;
const TRIES = 6;
/** What `gh` says when it couldn't connect at all. A connection that then breaks or times out may be about one question. */
const NO_CONNECTION = /dial tcp|error connecting to/i;

export type Wait = (ms: number) => Promise<unknown>;

export function gitHub(
	run: Run,
	signal?: AbortSignal,
	wait: Wait = (ms) => sleep(ms, undefined, signal === undefined ? {} : { signal }),
): GitHub {
	async function api(args: readonly string[]): Promise<{ readonly text: string; readonly status: number }> {
		let words = "";
		for (let tried = 0; tried < TRIES; tried++) {
			const { code, stdout, stderr } = await run("gh", ["api", "--hostname", "github.com", ...args], { signal });
			const text = stdout.toString("utf8");
			if (code === 0) return { text, status: 200 };
			words = stderr.trim();
			if (code === 4 || /gh auth login|Bad credentials|HTTP 401/.test(words)) throw new Problem("signed-out");
			const status = Number(/HTTP (\d{3})/.exec(words)?.[1] ?? 0);
			const limited = /rate limit/i.test(words) || status === 429;
			// A query answered in part comes with an error code and its data.
			if (!limited && /^\s*\{"data":\{/.test(text)) return { text, status: 200 };
			if (!limited && [403, 404, 409, 422, 451].includes(status)) return { text, status };
			await wait(limited ? 65_000 : 4_000 * (tried + 1));
		}
		if (/rate limit|HTTP 429/i.test(words)) throw new Problem("rate-limit");
		if (!/HTTP \d{3}/.test(words) && NO_CONNECTION.test(words)) throw new Problem("offline");
		throw new Problem("github", words.split("\n")[0]);
	}

	async function graph(query: string): Promise<{ readonly data: Json; readonly errors: readonly GraphError[] }> {
		const { text } = await api(["graphql", "-f", `query=${query}`]);
		const { data, errors = [] } = JSON.parse(text || "{}") as { data?: Json; errors?: GraphError[] };
		if (data === undefined || data === null) throw new Problem("github", errors[0]?.message ?? "no answer");
		return { data, errors };
	}

	/** One query for several repositories. One GitHub fails to answer for whole is asked for once more, alone. */
	async function each(
		repos: readonly string[],
		fields: string,
		size: number,
	): Promise<Map<string, Json | Unanswered>> {
		const ask = async (some: readonly string[]): Promise<(readonly [string, Json | Unanswered])[]> => {
			const aliased = some.map((repo, at) => `a${at}:${repository(repo)}{${fields}}`);
			const { data, errors } = await graph(`query{${aliased.join(" ")}}`);
			return some.map((repo, at) => {
				const about = errors.filter(({ path }) => path === undefined || path[0] === `a${at}`);
				if (about.some(({ type, path }) => type === "NOT_FOUND" && path?.length === 1)) return [repo, "gone"];
				const found = data[`a${at}`] as Json | null | undefined;
				return [repo, about.length > 0 || !found ? "unknown" : found];
			});
		};
		const answers = new Map<string, Json | Unanswered>();
		const askFor = async (some: readonly string[]): Promise<void> => {
			try {
				for (const [repo, answer] of await ask(some)) answers.set(repo, answer);
			} catch (error) {
				reasonOf(error, signal);
				for (const repo of some) answers.set(repo, "unknown");
			}
		};
		await pooled(chunks(repos, size), 5, askFor);
		let unknown = 0;
		await pooled(
			repos.filter((repo) => answers.get(repo) === "unknown"),
			5,
			async (repo) => {
				await askFor([repo]);
				if (answers.get(repo) === "unknown") unknown += 1;
				if (areTooMany(unknown, repos.length)) throw new Problem("github", `no answer for ${unknown} repositories`);
			},
		);
		return answers;
	}

	return {
		async searchRepos(query, after) {
			const from = after === null ? "" : `,after:${JSON.stringify(after)}`;
			const { data, errors } = await graph(
				`query{search(type:REPOSITORY,query:${JSON.stringify(query)},first:100${from}){repositoryCount pageInfo{hasNextPage endCursor} nodes{... on Repository{nameWithOwner}}}}`,
			);
			if (!data.search) throw new Problem("github", errors[0]?.message);
			const { repositoryCount, pageInfo, nodes } = data.search;
			return {
				total: repositoryCount,
				repos: nodes.flatMap((node: Json | null) => (node?.nameWithOwner ? [node.nameWithOwner] : [])),
				next: pageInfo.hasNextPage ? pageInfo.endCursor : null,
			};
		},
		async searchCode(query, page) {
			await wait(CODE_SEARCH_GAP_MS);
			const search = new URLSearchParams({ q: query, per_page: "100", page: String(page) });
			const { text, status } = await api([`search/code?${search}`]);
			if (status !== 200) throw new Problem("github", `HTTP ${status}`);
			const { total_count, items } = JSON.parse(text);
			return { total: total_count, repos: items.map((item: Json) => item.repository.full_name) };
		},
		async facts(repos) {
			const answers = await each(repos, FACTS, 60);
			return new Map(
				[...answers].map(([repo, answer]) => [repo, typeof answer === "string" ? answer : factsOf(answer)]),
			);
		},
		async evidence(repos) {
			const answers = await each(repos, EVIDENCE, 30);
			return new Map(
				[...answers].map(([repo, answer]) => [
					repo,
					typeof answer === "string"
						? answer
						: {
								rootFiles: (answer.tree?.entries ?? []).map(({ name }: Json) => name),
								pluginJson: answer.plugin?.text ?? "",
								packageJson: answer.pkg?.text ?? "",
							},
				]),
			);
		},
		async tree(repo, head) {
			const { text, status } = await api([`repos/${repo}/git/trees/${head}?recursive=1`]);
			if (status !== 200) throw new Problem("github", `no list of files, HTTP ${status}`);
			const { sha, tree, truncated } = JSON.parse(text) as { sha: string; tree: Json[]; truncated?: boolean };
			if (truncated) throw new Problem("github", "more files than GitHub lists");
			const blobs: Record<string, [string, number]> = {};
			const folders: Record<string, string> = {};
			const facets: string[] = [];
			for (const { type, path, sha: id, size } of tree) {
				if (type === "tree") folders[path] = id;
				else if (type === "blob" && isWanted(path)) blobs[path] = [id, size];
				else if (type === "blob" && isFacet(path)) facets.push(path);
			}
			return { root: sha, blobs, folders, facets };
		},
		async texts(repo, ids) {
			const texts = new Map<string, string>();
			for (const some of chunks(ids, 40)) {
				const { data, errors } = await graph(
					`query{r:${repository(repo)}{${some.map((id, at) => `f${at}:object(oid:"${id}"){... on Blob{text}}`).join(" ")}}}`,
				);
				some.forEach((id, at) => {
					const file = data.r?.[`f${at}`];
					if (!file) throw new Problem("github", errors[0]?.message ?? "a file is missing");
					if (typeof file.text === "string") texts.set(id, file.text);
				});
			}
			return texts;
		},
		async ahead({ parent, owner, branch }) {
			if (parent === null || branch === null) return 0;
			const { data } = await graph(
				`query{r:${repository(parent.repo)}{defaultBranchRef{compare(headRef:${JSON.stringify(`${owner}:${branch}`)}){aheadBy}}}}`,
			);
			return data.r?.defaultBranchRef?.compare?.aheadBy ?? null;
		},
		async file(repo, path) {
			const { text, status } = await api([
				`repos/${repo}/contents/${path}`,
				"-H",
				"Accept: application/vnd.github.raw+json",
			]);
			if (status !== 200) throw new Problem("github", `${repo} has no ${path}`);
			return text;
		},
		async attachments(repo) {
			const { text, status } = await api([`repos/${repo}/readme`, "-H", "Accept: application/vnd.github.html+json"]);
			if (status !== 200 && status !== 404) throw new Problem("github", `HTTP ${status}`);
			const addresses = text.matchAll(/https:\/\/private-user-images\.githubusercontent\.com\/[^"\s]+/g);
			const byId = new Map<string, string>();
			for (const [address] of addresses) {
				const id = /\/\d+-([0-9a-f-]{36})\./.exec(address)?.[1];
				if (id !== undefined && !byId.has(id)) byId.set(id, address.replaceAll("&amp;", "&"));
			}
			return byId;
		},
	};
}

function repository(repo: string): string {
	const [owner, name] = repo.split("/");
	return `repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(name)})`;
}

function factsOf(answer: Json): RepoFacts | "gone" {
	// The account `gh` is signed in to may see repositories nobody else does.
	if (answer.isPrivate) return "gone";
	const branch = answer.defaultBranchRef;
	return {
		repo: answer.nameWithOwner,
		owner: answer.owner.login,
		description: answer.description ?? "",
		topics: answer.repositoryTopics.nodes.map(({ topic }: Json) => topic.name),
		createdAt: answer.createdAt,
		pushedAt: answer.pushedAt ?? answer.createdAt,
		stars: answer.stargazerCount,
		archived: answer.isArchived,
		licence: answer.licenseInfo?.spdxId ?? null,
		branch: branch?.name ?? null,
		head: branch?.target?.oid ?? null,
		parent:
			answer.isFork && answer.parent
				? { repo: answer.parent.nameWithOwner, branch: answer.parent.defaultBranchRef?.name ?? "" }
				: null,
	};
}
