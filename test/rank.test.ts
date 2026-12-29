import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { isEntryRemoved, readCuration } from "../collect/curation.ts";
import { folderAt } from "../collect/folder.ts";

type Entry = {
	readonly id: string;
	readonly type: "plugin" | "project";
	readonly repo: string;
	readonly author: string;
	readonly name: string;
	readonly title: string;
	readonly tags: readonly string[];
	readonly summary: string;
	readonly category: string;
	readonly stars: number;
};
type Rank = {
	byStars(entries: readonly Entry[]): Entry[];
	takeTurns(entries: readonly Entry[]): Entry[];
	searchIn(entries: readonly Entry[]): (search: string) => Entry[];
};

await import(new URL("../page/rank.js", import.meta.url).href);
const { byStars, takeTurns, searchIn } = (globalThis as unknown as { RANK: Rank }).RANK;

/** Real entries, as they were on 27 December 2026: for each search below its first three, and the two of its others with the most stars. */
const real: Entry[] = readFileSync(new URL("entries.tsv", import.meta.url), "utf8")
	.trimEnd()
	.split("\n")
	.map((line) => {
		const [id, type, name, title, stars, tags] = line.split("\t") as [
			string,
			Entry["type"],
			string,
			string,
			string,
			string,
		];
		const repo = id.split("#")[0]!;
		const author = repo.split("/")[0]!;
		return {
			id,
			type,
			repo,
			author,
			name,
			title,
			stars: Number(stars),
			tags: tags.split(","),
			summary: "",
			category: "",
		};
	});

/** What a person who types this looks for: titles that have to be among the first three. */
const SEARCHES: Record<string, readonly string[]> = {
	worktree: ["Worktrees", "Worktrees", "Worktrees"],
	"web search": ["Web Search", "Web Search", "Web Search"],
	memory: ["Memory", "Memory", "Memory"],
	telegram: ["Telegram", "Pi Telegram"],
	slack: ["Slack", "Slack", "Slack and Gmail"],
	theme: ["Themes", "Themes", "Themes"],
	catppuccin: ["Theme: Catppuccin Mocha", "Catppuccin Macchiato", "Catppuccin theme"],
	github: ["GitHub", "GitHub", "GitHub"],
	jira: ["Jira board", "Atlassian"],
	kanban: ["Kanban", "Kanban", "Kanbanestrator"],
	vim: ["Vim", "Vim keys"],
	docker: ["Pi Roam Docker", "Portainer"],
	"lm studio": ["LM Studio", "LM Studio", "LM Studio"],
	calendar: ["Calendar", "Calendar", "Google Calendar"],
	gmail: ["Gmail", "Slack and Gmail"],
	"side chat": ["Side Chat", "Side Chat", "Side chats"],
	"claude code": ["Claude Code", "Claude Code", "Claude Code"],
	tailscale: ["Tailscale", "Tailscale"],
	obsidian: ["Obsidian Bases", "Bottle-Obsidian", "Obsidian Theme"],
	"voice dictation": ["Voice dictation", "Voice dictation", "Voice dictation"],
	notification: ["Notifications", "Pi Notifications", "Capture notifications"],
	todo: ["Todo", "Todos", "Todos"],
	secret: ["Secrets", "Secrets"],
	"draw.io": ["Draw.io", "draw.io"],
	sandbox: ["Gondolin sandboxes", "Sandbox gateway", "pi-roam-sandbox"],
	"pull request": ["Pull request", "Pull requests"],
	cron: ["Scheduler", "Automations", "Pi Scheduler"],
	opentelemetry: ["OpenTelemetry metrics", "OpenTelemetry Traces"],
	mitsuhiko: ["Kanbanestrator"],
	看板: ["任务看板", "科研看板"],
};

const entry = (title: string, more: Partial<Entry> = {}): Entry => ({
	id: `${more.repo ?? "ann/things"}#${title}`,
	type: "plugin",
	repo: "ann/things",
	author: "ann",
	name: "thing",
	title,
	tags: [],
	summary: "Does something.",
	category: "Other",
	stars: 0,
	...more,
});
const titles = (entries: readonly Entry[]): string[] => entries.map(({ title }) => title);
const found = (search: string, ...entries: Entry[]): string[] => titles(searchIn(entries)(search));

describe("the real entries here", () => {
	it("hold none that curation/removed.json removes", () => {
		const curation = readCuration(folderAt(new URL("..", import.meta.url).pathname));
		const removed = real.filter(({ id, repo, type }) => {
			const path = id.slice(repo.length + 1).replace(/project$/, "");
			return isEntryRemoved(curation, { repo, path, type });
		});
		assert.deepEqual(
			removed.map(({ id }) => id),
			[],
			"take these out of test/entries.tsv",
		);
	});
});

describe("a search in the real catalogue shows what a person looks for among the first three", () => {
	const search = searchIn(real);
	for (const [words, expected] of Object.entries(SEARCHES))
		it(words, () => {
			const first = titles(search(words)).slice(0, 3);
			const left = first.map((title) => title.toLowerCase());
			for (const title of expected) {
				const at = left.indexOf(title.toLowerCase());
				assert.notEqual(at, -1, `${title} is not in ${first.join(", ")}`);
				left.splice(at, 1);
			}
		});
});

describe("a search", () => {
	it("goes from the exact title to title words, tags, author or repository, and summary, whatever the stars", () => {
		const entries = [
			entry("In the summary", { summary: "Plays a radio.", stars: 50 }),
			entry("In the repository", { repo: "ann/pi-radio", stars: 40 }),
			entry("By the author", { author: "Radio", stars: 39 }),
			entry("In the tags", { tags: ["music", "radio"], stars: 30 }),
			entry("Web radio", { stars: 20 }),
			entry("Radio", { stars: 10 }),
		];
		assert.deepEqual(found("radio", ...entries), [
			"Radio",
			"Web radio",
			"In the tags",
			"In the repository",
			"By the author",
			"In the summary",
		]);
	});

	it("puts whole words before word starts", () => {
		assert.deepEqual(found("web", entry("Webterm", { stars: 71 }), entry("Web search")), ["Web search", "Webterm"]);
	});

	it("puts a word's start before a part of a joined name", () => {
		const entries = [entry("GitHub", { stars: 9 }), entry("Git branches")];
		assert.deepEqual(found("git", ...entries), ["Git branches", "GitHub"]);
		assert.deepEqual(found("hub", ...entries), ["GitHub"]);
	});

	it("lets stars break ties", () => {
		assert.deepEqual(found("radio", entry("Radio one", { stars: 1 }), entry("Radio two", { stars: 2 })), [
			"Radio two",
			"Radio one",
		]);
	});

	for (const [one, many] of [
		["worktree", "worktrees"],
		["memory", "memories"],
		["sandbox", "sandboxes"],
		["cache", "caches"],
		["movie", "movies"],
		["PR", "PRs"],
	] as const)
		it(`takes ${one} and ${many} for the same`, () => {
			const entries = [entry(`${one} and more`, { stars: 9 }), entry(one), entry(many)];
			assert.deepEqual(found(one, ...entries).toSorted(), titles(entries).toSorted());
			assert.deepEqual(found(many, ...entries), found(one, ...entries));
			assert.equal(found(many, ...entries)[2], `${one} and more`);
		});

	it("doesn't cut the end off words that aren't plurals", () => {
		assert.deepEqual(found("ios", entry("draw.io"), entry("iOS")), ["iOS"]);
		assert.deepEqual(found("access", entry("Acces")), []);
	});

	it("puts the words side by side before the same words apart", () => {
		const apart = entry("Search the open web", { stars: 9 });
		assert.deepEqual(found("web search", apart, entry("Quick web search")), [
			"Quick web search",
			"Search the open web",
		]);
	});

	it("needs every word, wherever it is", () => {
		const entries = [entry("Radio"), entry("Radio", { tags: ["music"] }), entry("Music")];
		assert.deepEqual(searchIn(entries)("radio music"), [entries[1]]);
	});

	it("finds accents without them, and Chinese within a line of text", () => {
		assert.deepEqual(found("cafe", entry("Café")), ["Café"]);
		assert.deepEqual(found("看板", entry("科研看板"), entry("Board")), ["科研看板"]);
	});

	it("without a word gives everything by stars", () => {
		assert.deepEqual(found(" - ", entry("One", { stars: 1 }), entry("Two", { stars: 2 })), ["Two", "One"]);
	});
});

describe("a list without a search", () => {
	const of = (repo: string, stars: number, ...names: string[]) => names.map((title) => entry(title, { repo, stars }));

	it("goes by stars, and lets repositories take turns", () => {
		const entries = byStars([
			...of("cy/c", 1, "C1"),
			...of("ann/a", 9, "A3", "A1", "A2"),
			...of("bob/b", 5, "B1", "B2"),
		]);
		assert.deepEqual(titles(entries), ["A1", "A2", "A3", "B1", "B2", "C1"]);
		assert.deepEqual(titles(takeTurns(entries)), ["A1", "B1", "C1", "A2", "B2", "A3"]);
	});

	it("puts what stands for a whole repository before the plugins in it", () => {
		const whole = { ...entry("Suite", { repo: "ann/a", stars: 9 }), id: "ann/a" };
		assert.deepEqual(titles(byStars([...of("ann/a", 9, "A1", "A2"), whole])), ["Suite", "A1", "A2"]);
	});

	it("loses nothing of the real catalogue, and shows no repository twice before each was there", () => {
		const list = takeTurns(byStars(real));
		assert.deepEqual(new Set(list), new Set(real));
		assert.equal(list.length, real.length);
		const repos = new Set(real.map(({ repo }) => repo)).size;
		assert.equal(new Set(list.slice(0, repos).map(({ repo }) => repo)).size, repos);
	});
});
