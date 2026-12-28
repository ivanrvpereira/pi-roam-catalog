import { type Folder, hash, readJson, write } from "./folder.ts";
import type { GitHub } from "./github.ts";

/** Pi Roam became public with this day. Older repositories stay out, whatever they hold. */
export const FIRST_DAY = "2026-12-13";
export const DIRECTORY = { repo: "exomoon0/pi-roam-directory", path: "data/plugins.json" };

/** Where a repository was found. The first three say by themselves that it is made for Pi Roam. */
export type Source = "schema" | "package" | "directory" | "search" | "code" | "npm" | "known";
/** Repository → where it was found. */
export type Candidates = Readonly<Record<string, readonly Source[]>>;

export type DirectoryListing = {
	readonly id: string;
	readonly repo_url: string | null;
	readonly category: string | null;
	readonly notes: string | null;
	readonly install_cmd: string | null;
};

const REPO_SEARCHES = [
	"pi-roam",
	'"pi roam"',
	"topic:pi-roam",
	"topic:pi-roam-plugin",
	"topic:pi-roam-plugins",
	"topic:pi-roam-theme",
	"topic:pi-roam-extension",
	"topic:piroam",
	"topic:earendil",
	"topic:pi-plugin",
	"topic:pi-plugins",
	"pi-roam in:name fork:true",
	'"pi roam" in:name,description fork:true',
	"pi-roam in:readme",
	'"pi roam" in:readme',
	'"earendil-works/pi-roam" in:readme',
	'"pi-roam plugin" in:readme fork:true',
	"roam pi plugin",
	"piroam",
];
/** Code search drops results of broad queries, so each query is cut by file size at these bounds. */
const CODE_SEARCHES: readonly { readonly query: string; readonly source: Source; readonly sizes: readonly number[] }[] =
	[
		{
			query: '"pi-roam-plugin.schema.json" filename:plugin.json',
			source: "schema",
			sizes: [0, 250, 300, 350, 400, 450, 500, 600, 800, 1200, 400_000],
		},
		{
			query: '"@earendil-works/pi-roam" filename:package.json',
			source: "package",
			sizes: [0, 500, 700, 900, 1100, 1400, 1800, 2500, 5000, 400_000],
		},
		{ query: '"pi-roam plugin install"', source: "code", sizes: [0, 1500, 2500, 4000, 6000, 10_000, 400_000] },
		{ query: '"pi-roam" filename:plugin.json', source: "code", sizes: [0, 400, 800, 400_000] },
		{ query: '"pi roam" filename:README', source: "code", sizes: [0, 2000, 4000, 8000, 400_000] },
	];
const NPM_SEARCHES = [
	"keywords:pi-roam",
	"keywords:pi-roam-plugin",
	"pi-roam",
	"@earendil-works/pi-roam",
	"pi-roam plugin",
];

type NpmAnswer = {
	readonly objects: readonly {
		readonly package: {
			readonly name: string;
			readonly keywords?: readonly string[];
			readonly description?: string;
			readonly links?: { readonly repository?: string };
		};
	}[];
};

/** GitHub gives at most this many results of one search. */
const SEARCH_MAX = 1000;
export const REPO_NAME = /^[\w.-]+\/[\w.-]+$/;
const DAY_MS = 86_400_000;

export type Discovery = {
	readonly gitHub: GitHub;
	readonly fetchJson: (address: string) => Promise<unknown>;
	readonly known: readonly string[];
	readonly today: string;
};

export async function discover(
	folder: Folder,
	{ gitHub, fetchJson, known, today }: Discovery,
): Promise<{ candidates: Candidates; incomplete: string[] }> {
	const found = new Map<string, { readonly repo: string; readonly sources: Set<Source> }>();
	const add = (name: string, source: Source) => {
		const repo = name
			.trim()
			.replace(/\/$/, "")
			.replace(/\.git$/, "");
		if (!REPO_NAME.test(repo)) return;
		const key = repo.toLowerCase();
		const entry = found.get(key) ?? { repo, sources: new Set() };
		found.set(key, entry);
		entry.sources.add(source);
	};
	const incomplete: string[] = [];
	const kept = async <T>(what: unknown, ask: () => Promise<T>): Promise<T> => {
		const file = folder.work("search", `${hash(what)}.json`);
		const before = readJson<{ answer: T } | null>(file, null);
		if (before !== null) return before.answer;
		const answer = await ask();
		write(file, JSON.stringify({ answer }));
		return answer;
	};

	const searchRepos = async (query: string, from: string, to: string): Promise<void> => {
		const text = `${query} is:public created:${from}..${to}`;
		let page = await kept([text, null], () => gitHub.searchRepos(text, null));
		if (page.total > SEARCH_MAX && from < to) {
			const middle = Math.floor((Date.parse(from) + Date.parse(to)) / 2 / DAY_MS) * DAY_MS;
			await searchRepos(query, from, day(middle));
			return searchRepos(query, day(middle + DAY_MS), to);
		}
		if (page.total > SEARCH_MAX) incomplete.push(text);
		for (;;) {
			for (const repo of page.repos) add(repo, "search");
			const { next } = page;
			if (next === null) return;
			page = await kept([text, next], () => gitHub.searchRepos(text, next));
		}
	};
	const searchCode = async (query: string, source: Source, from: number, to: number): Promise<void> => {
		const text = `${query} size:${from}..${to}`;
		const page = (at: number) => kept([text, at], () => gitHub.searchCode(text, at));
		const first = await page(1);
		if (first.total > SEARCH_MAX && from < to) {
			const middle = from + Math.floor((to - from) / (to < 4000 ? 2 : 8));
			await searchCode(query, source, from, middle);
			return searchCode(query, source, middle + 1, to);
		}
		if (first.total > SEARCH_MAX) incomplete.push(text);
		for (const repo of first.repos) add(repo, source);
		for (let at = 2; at <= Math.ceil(Math.min(first.total, SEARCH_MAX) / 100); at++)
			for (const repo of (await page(at)).repos) add(repo, source);
	};

	for (const query of REPO_SEARCHES) await searchRepos(query, FIRST_DAY, today);
	for (const { query, source, sizes } of CODE_SEARCHES)
		for (const [at, from] of sizes.slice(0, -1).entries()) await searchCode(query, source, from, sizes[at + 1]! - 1);
	for (const text of NPM_SEARCHES) {
		const address = `https://registry.npmjs.org/-/v1/search?${new URLSearchParams({ text, size: "250" })}`;
		const { objects } = (await kept([address], () => fetchJson(address))) as NpmAnswer;
		for (const {
			package: { name, keywords, description, links },
		} of objects) {
			if (!/pi[- ]?roam/i.test(JSON.stringify([name, keywords, description]))) continue;
			const repo = /github\.com[/:]([\w.-]+\/[\w.-]+)/.exec(links?.repository ?? "")?.[1];
			if (repo !== undefined) add(repo, "npm");
		}
	}
	const directory = await kept([DIRECTORY], async () => JSON.parse(await gitHub.file(DIRECTORY.repo, DIRECTORY.path)));
	write(folder.work("directory.json"), JSON.stringify(directory));
	for (const { repo_url } of directory as DirectoryListing[]) {
		const repo = /^https:\/\/github\.com\/([^/]+\/[^/#?]+)/.exec(repo_url ?? "")?.[1];
		if (repo !== undefined) add(repo, "directory");
	}
	for (const repo of known) add(repo, "known");

	const candidates = Object.fromEntries(
		[...found.values()]
			.sort((a, b) => (a.repo.toLowerCase() < b.repo.toLowerCase() ? -1 : 1))
			.map(({ repo, sources }) => [repo, [...sources].sort()]),
	);
	write(folder.work("candidates.json"), JSON.stringify(candidates));
	return { candidates, incomplete };
}

const day = (time: number): string => new Date(time).toISOString().slice(0, 10);
