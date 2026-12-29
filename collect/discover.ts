import { type Folder, hash, readJson, write } from "./folder.ts";
import type { GitHub } from "./github.ts";
import { areTooMany, type Note, Problem, reasonOf } from "./problem.ts";
import { secretsIn } from "./secrets.ts";

/** Pi Roam became public with this day. Of older repositories only their plugins are listed. */
export const FIRST_DAY = "2026-12-13";
/** The first and last day an older repository can be made on. */
const OLDER = { from: "2007-01-01", to: "2026-12-12" } as const;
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
/** For older repositories that somebody pushed to since. Wider ones find hundreds that have nothing to do with Pi Roam. */
const OLDER_SEARCHES = [
	"topic:pi-roam",
	"topic:pi-roam-plugin",
	"topic:pi-roam-plugins",
	"topic:pi-roam-theme",
	"topic:pi-roam-extension",
	"topic:piroam",
	'"pi roam"',
	'"pi roam" in:readme',
	'"earendil-works/pi-roam" in:readme',
	'"pi-roam plugin" in:readme fork:true',
].map((query) => `${query} pushed:>=${FIRST_DAY}`);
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

const SEARCHES =
	REPO_SEARCHES.length +
	OLDER_SEARCHES.length +
	CODE_SEARCHES.reduce((all, { sizes }) => all + sizes.length - 1, 0) +
	NPM_SEARCHES.length;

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
	readonly note: Note;
	/** How many searches have an answer. */
	readonly done: (count: number) => void;
	readonly say: (text: string) => void;
	readonly signal: AbortSignal | undefined;
};

export async function discover(
	folder: Folder,
	{ gitHub, fetchJson, known, today, note, done, say, signal }: Discovery,
): Promise<void> {
	const found = new Map<string, { readonly repo: string; readonly sources: Set<Source> }>();
	const add = (name: string, source: Source) => {
		const repo = name
			.trim()
			.replace(/\/$/, "")
			.replace(/\.git$/, "");
		if (!REPO_NAME.test(repo) || secretsIn(repo).length > 0) return;
		const key = repo.toLowerCase();
		const entry = found.get(key) ?? { repo, sources: new Set() };
		found.set(key, entry);
		entry.sources.add(source);
	};
	let incomplete = 0;
	let unanswered = 0;
	let answered = 0;
	const kept = async <T>(what: readonly unknown[], ask: () => Promise<T>): Promise<T> => {
		const file = folder.work("search", `${hash(what)}.json`);
		const before = readJson<{ answer: T } | null>(file, null);
		const answer = before === null ? await ask() : before.answer;
		if (before === null) {
			write(file, JSON.stringify({ answer }));
			say(`searched ${what[0]}`);
		}
		answered += 1;
		done(answered);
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
		if (page.total > SEARCH_MAX) incomplete += 1;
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
		if (first.total > SEARCH_MAX) incomplete += 1;
		for (const repo of first.repos) add(repo, source);
		for (let at = 2; at <= Math.ceil(Math.min(first.total, SEARCH_MAX) / 100); at++)
			for (const repo of (await page(at)).repos) add(repo, source);
	};

	/** What only an unanswered search finds waits for the next run: what the catalogue has is known without it. */
	const search = async (what: string, ask: () => Promise<void>): Promise<void> => {
		try {
			await ask();
		} catch (error) {
			note("search without an answer", `${what}: ${reasonOf(error, signal)}`);
			unanswered += 1;
			if (areTooMany(unanswered, SEARCHES)) throw new Problem("github", `no answer to ${unanswered} searches`);
		}
	};

	for (const query of REPO_SEARCHES) await search(query, () => searchRepos(query, FIRST_DAY, today));
	for (const query of OLDER_SEARCHES) await search(query, () => searchRepos(query, OLDER.from, OLDER.to));
	for (const { query, source, sizes } of CODE_SEARCHES)
		for (const [at, from] of sizes.slice(0, -1).entries()) {
			const to = sizes[at + 1]! - 1;
			await search(`${query} size:${from}..${to}`, () => searchCode(query, source, from, to));
		}
	for (const text of NPM_SEARCHES)
		await search(`npm ${text}`, async () => {
			const address = `https://registry.npmjs.org/-/v1/search?${new URLSearchParams({ text, size: "250" })}`;
			const { objects } = (await kept([address], () => fetchJson(address))) as NpmAnswer;
			for (const {
				package: { name, keywords, description, links },
			} of objects) {
				if (!/pi[- ]?roam/i.test(JSON.stringify([name, keywords, description]))) continue;
				const repo = /github\.com[/:]([\w.-]+\/[\w.-]+)/.exec(links?.repository ?? "")?.[1];
				if (repo !== undefined) add(repo, "npm");
			}
		});
	try {
		const directory = listingsIn(
			await kept([DIRECTORY.repo, DIRECTORY.path], () => gitHub.file(DIRECTORY.repo, DIRECTORY.path)),
		);
		write(folder.work("directory.json"), JSON.stringify(directory));
	} catch (error) {
		// What it listed before stays known from the last run, and what is in the catalogue from its own decision.
		note("pi-roam-directory not read, its last listings are used", reasonOf(error, signal));
	}
	for (const { repo_url } of readJson<DirectoryListing[]>(folder.work("directory.json"), [])) {
		const repo = /^https:\/\/github\.com\/([^/]+\/[^/#?]+)/i.exec(repo_url ?? "")?.[1];
		if (repo !== undefined) add(repo, "directory");
	}
	for (const repo of known) add(repo, "known");

	const candidates = Object.fromEntries(
		[...found.values()]
			.sort((a, b) => (a.repo.toLowerCase() < b.repo.toLowerCase() ? -1 : 1))
			.map(({ repo, sources }) => [repo, [...sources].sort()]),
	);
	write(folder.work("candidates.json"), JSON.stringify(candidates));
	if (incomplete > 0) note("searches with more results than GitHub gives", String(incomplete));
}

/** The listings in the directory's file. Throws when it isn't what this reads. */
function listingsIn(text: string): DirectoryListing[] {
	const listings: unknown = JSON.parse(text);
	if (!Array.isArray(listings)) throw new Error("it holds no list");
	const valid = listings.filter(isListing);
	if (valid.length < listings.length * 0.9) throw new Error("its listings have other fields");
	return valid;
}

function isListing(value: unknown): value is DirectoryListing {
	const { id, ...rest } = (value ?? {}) as Partial<Record<keyof DirectoryListing, unknown>>;
	const optional = [rest.repo_url, rest.category, rest.notes, rest.install_cmd];
	return typeof id === "string" && optional.every((field) => field === null || typeof field === "string");
}

const day = (time: number): string => new Date(time).toISOString().slice(0, 10);
