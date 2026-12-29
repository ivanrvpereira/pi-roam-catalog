import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { afterEach, describe, it } from "node:test";
import { PAGE_DATA } from "../collect/build.ts";
import type { AskDecider, Deciders } from "../collect/decider.ts";
import { PLUGINS_MAX } from "../collect/fetch.ts";
import type { GitHub } from "../collect/github.ts";
import { Problem } from "../collect/problem.ts";
import type { AskModel } from "../collect/questions.ts";
import type { RelatedQuestion } from "../collect/types.ts";
import { MODEL_REQUESTS_MAX, updaterAt } from "../collect/update.ts";
import { curate, inFolder, manifest, PNG, plugin, type Repo, readCatalog, suite, type World, world } from "./world.ts";

const REPO = "someone/catalogue";
let w: World;
afterEach(() => w.close());
const update = (tools = w.tools()) => updaterAt(w.folder.root, tools).update(REPO);
const ids = () => readCatalog(w).map(({ id }) => id);
const relatedToAll =
	(ask: AskModel): AskModel =>
	async (prompt) =>
		(await ask(prompt)).replaceAll('"unsure"', '"yes"');
const folders = (count: number): Record<string, string> =>
	Object.assign({}, ...Array.from({ length: count }, (_, at) => inFolder(`plugins/p${at}`, `ann.p${at}`)));
const forget = () => {
	for (const list of [w.asked, w.read, w.factsAsked]) list.length = 0;
};

describe("which repositories are looked into", () => {
	/** A repository whose name, description and topics say nothing. */
	const unclear = (files: Record<string, string>): Repo => ({ repo: "ann/notes", files });
	/** Tools that note which files' texts were asked for, call by call. */
	const watched = () => {
		const textsAsked: string[][] = [];
		const tools = w.tools();
		const texts: GitHub["texts"] = async (repo, wanted) => {
			const answer = await tools.gitHub.texts(repo, wanted);
			const { files } = w.repos.find((each) => each.repo === repo)!;
			textsAsked.push(Object.keys(files).filter((path) => [...answer.values()].includes(files[path]!)));
			return answer;
		};
		return { textsAsked, tools: { ...tools, gitHub: { ...tools.gitHub, texts } } };
	};

	const OLD = { createdAt: "2026-12-12T23:59:59Z", description: "Tools" };

	it("lists of a repository made before Pi Roam's first day only its plugins, and asks no model about it", async () => {
		w = world(
			plugin("ann/first", { createdAt: "2026-12-13T00:00:00Z" }),
			suite("ann/old", { "README.md": "# Tools", ...inFolder("roam", "ann.roam") }, OLD),
			suite("ann/tools", { "README.md": "# Tools for Pi Roam" }, OLD),
			{ repo: "ann/unclear", files: { "README.md": "# Works with Pi Roam" }, ...OLD },
		);
		curate(w, "repos.json", { alsoProjects: ["ann/old"] });
		const { failures } = await update();
		assert.deepEqual([failures, ids()], [[], ["ann/first#", "ann/old#roam"]]);
		assert.equal(w.asked.includes("ann/unclear"), false);
	});

	it("asks for no file of an older repository that nobody pushed to since Pi Roam's first day", async () => {
		w = world(plugin("ann/first"), plugin("ann/still", { ...OLD, pushedAt: "2026-12-12T23:59:59Z" }));
		await update();
		assert.deepEqual(ids(), ["ann/first#"]);
		assert.deepEqual(
			w.read.filter((call) => call.endsWith("ann/still")),
			[],
		);
	});

	it("reads an older repository that shows no plugin again only once it changes", async () => {
		const tools: Repo = { repo: "ann/tools", files: { "README.md": "# Works with Pi Roam" }, ...OLD };
		w = world(plugin("ann/first"), tools);
		await update();
		forget();
		await update();
		assert.deepEqual(w.read, []);
		Object.assign(tools.files, plugin("ann/tools").files);
		await update();
		assert.deepEqual(ids(), ["ann/first#", "ann/tools#"]);
	});

	it("finds older repositories by searches of their own", async () => {
		w = world(plugin("ann/first"), plugin("ann/old", { ...OLD, createdAt: "2015-04-01T00:00:00Z" }));
		const tools = w.tools();
		const searchRepos: GitHub["searchRepos"] = async (query) => {
			const [, from = "", to = ""] = /created:(\S+)\.\.(\S+)/.exec(query) ?? [];
			const made = w.repos.filter(({ createdAt = "" }) => from <= createdAt && createdAt.slice(0, 10) <= to);
			return { total: made.length, repos: made.map(({ repo }) => repo), next: null };
		};
		await update({ ...tools, gitHub: { ...tools.gitHub, searchRepos } });
		assert.deepEqual(ids(), ["ann/first#", "ann/old#"]);
	});

	it("takes a plugin's own repository, not an older one with the same files, for where it comes from", async () => {
		const { files } = plugin("ann/counter");
		w = world(plugin("ann/counter"), { ...plugin("ann/dotfiles", OLD), files });
		await update();
		assert.deepEqual(ids(), ["ann/counter#"]);
	});

	it("asks for no file of a removed repository, drops what was known of it, and knows it by its next name", async () => {
		w = world(plugin("ann/kept"), plugin("ben/unwanted"));
		await update();
		curate(w, "removed.json", [{ repo: "Ben/Unwanted", why: "asked by the author" }]);
		for (const now of ["ben/unwanted", "ben/renamed"]) {
			w.repos[1] = plugin(now, { before: "ben/unwanted" });
			forget();
			await update();
			assert.deepEqual([ids(), w.read], [["ann/kept#"], []]);
		}
	});

	it("knows a renamed repository again without asking the model", async () => {
		const notes = { "README.md": "# Field notes\n\nOn Pi Roam." };
		w = world({ repo: "ann/notes", createdAt: "2026-12-20T00:00:00Z", files: notes });
		await update(w.tools(relatedToAll(w.tools().askModel!)));
		assert.deepEqual(ids(), ["ann/notes#"]);
		forget();
		w.repos = [{ ...w.repos[0]!, repo: "ann/pi-notes", before: "ann/notes" }];
		await update();
		assert.deepEqual([ids(), w.asked], [["ann/pi-notes#"], []]);
	});

	it("leaves out what only this account may see", async () => {
		w = world(plugin("ann/kept"), plugin("ann/private", { isPrivate: true }));
		await update();
		assert.deepEqual(ids(), ["ann/kept#"]);
	});

	it("leaves out a repository the model isn't sure about, and doesn't ask again until it changes", async () => {
		const notes = { repo: "ann/notes", createdAt: "2026-12-20T00:00:00Z", files: { "README.md": "Notes" } };
		w = world(notes);
		await update();
		assert.deepEqual([ids(), w.asked], [[], ["ann/notes"]]);
		forget();
		await update();
		assert.deepEqual([w.asked, w.read], [[], []]);
		notes.files["README.md"] = "Notes on Pi Roam";
		await update();
		assert.deepEqual(w.asked, ["ann/notes"]);
	});

	it("doesn't ask again after a push that changes nothing of what the model sees", async () => {
		const notes = unclear({ "README.md": "# Notes\n\nFor Pi Roam.\n\n\nMore." });
		w = world(notes);
		await update();
		forget();
		notes.files["README.md"] = "# Notes\n\nFor Pi Roam.\n\n\nAnd more.";
		await update();
		assert.deepEqual([w.asked, w.read.length > 0], [[], true]);
		forget();
		await update();
		assert.deepEqual([w.asked, w.read], [[], []]);
	});

	it("remembers an answer while no search finds the repository, and while no model gives a new one", async () => {
		const notes = unclear({ "README.md": "Notes" });
		w = world(notes);
		await update();
		forget();
		w.repos = [];
		await update();
		w.repos = [notes];
		await update();
		assert.deepEqual(w.asked, []);
		notes.files["README.md"] = "Notes on Pi Roam";
		await update(w.tools(null));
		notes.files["README.md"] = "Notes";
		await update();
		assert.deepEqual(w.asked, []);
	});

	const clear: Record<string, Record<string, string>> = {
		"a manifest with Pi Roam's schema": {
			"adapters/pi/plugin.json": manifest("ann.x", { $schema: "https://pi.dev/schemas/pi-roam-plugin.schema.json" }),
		},
		"a manifest whose package needs Pi Roam": {
			"adapters/pi/plugin.json": manifest("ann.x"),
			"adapters/pi/package.json": '{"devDependencies":{"@earendil-works/pi-roam":"*"}}',
		},
	};
	for (const [what, files] of Object.entries(clear))
		it(`needs no model for a repository with ${what} in any folder, and none of its READMEs`, async () => {
			w = world(unclear({ ...files, "adapters/pi/server.ts": "", "README.md": "Notes" }));
			const { textsAsked, tools } = watched();
			await update(tools);
			assert.deepEqual([w.asked, ids()], [["ann.x"], ["ann/notes#adapters/pi"]]);
			assert.ok(!textsAsked[0]!.includes("README.md"));
		});

	it("needs one where the only such manifest is a copy of a built-in plugin's", async () => {
		const $schema = "https://pi.dev/schemas/pi-roam-plugin.schema.json";
		w = world(unclear({ "plugins/tools/plugin.json": manifest("pi.tools", { $schema }) }));
		await update();
		assert.deepEqual(w.asked, ["ann/notes"]);
	});

	it("shows the model where manifests are, and the README's lines about Pi Roam, short and cut", async () => {
		const filler = Array.from({ length: 50 }, (_, at) => `Line ${at}.`).join("\n");
		const long = `${"a ".repeat(3_000)}made for pi-roam${" b".repeat(3_000)}`;
		w = world(
			unclear({
				"adapters/pi/plugin.json": '{"name":"other"}',
				"node_modules/x/plugin.json": '{"name":"x"}',
				"README.md": `# Notes\n\n${filler}\n\nIt runs in\nPi Roam\nand elsewhere.\n\n${filler}\n${long}\n`,
			}),
		);
		const questions: RelatedQuestion[] = [];
		await update(
			w.tools(async ({ user }) => {
				questions.push(JSON.parse(user));
				return '{"related":"unsure"}';
			}),
		);
		const { pluginFiles, pluginJson, readme, rootFiles } = questions[0]!;
		assert.deepEqual(pluginFiles, ["adapters/pi/plugin.json"]);
		assert.equal(pluginJson, '{"name":"other"}');
		assert.deepEqual(rootFiles, ["README.md", "adapters", "node_modules"]);
		assert.match(readme, /^It runs in\nPi Roam\nand elsewhere\.\n…\nLine 49\.\n.*made for pi-roam.*$/s);
		assert.ok(readme.length < 1_000);
	});

	it("judges a repository too large for GitHub to list by the part it lists", async () => {
		w = world(unclear({ "README.md": "Notes" }));
		const tools = w.tools();
		const { tree } = tools.gitHub;
		const cut = async (repo: string, head: string) => ({ ...(await tree(repo, head)), isWhole: false });
		const { notes } = await update({ ...tools, gitHub: { ...tools.gitHub, tree: cut } });
		assert.deepEqual([w.asked, notes], [["ann/notes"], []]);
	});
});

describe("a repository's own words", () => {
	it("may link a picture with any spelling of GitHub's address", async () => {
		const readme =
			"![Panel](https://GitHub.com/ann/one/blob/main/docs/a.png) ![Two](http://WWW.github.com/user-attachments/assets/11111111-2222-3333-4444-555555555555)";
		w = world(plugin("ann/one", { licence: null, files: { "README.md": readme } }));
		const fetchPicture = async (address: string) => Buffer.concat([PNG, Buffer.from(address)]);
		assert.deepEqual((await update({ ...w.tools(), fetchPicture })).failures, []);
		assert.deepEqual(
			readCatalog(w)[0]!.images.map((image) => "url" in image && image.url),
			[
				"https://raw.githubusercontent.com/ann/one/main/docs/a.png",
				"https://github.com/user-attachments/assets/11111111-2222-3333-4444-555555555555",
			],
		);
	});
});

describe("the next run", () => {
	it("fetches and asks nothing for what stayed the same, and still takes new stars", async () => {
		w = world(plugin("ann/one"), plugin("ann/two"));
		await update();
		forget();
		w.repos = w.repos.map((repo) => ({ ...repo, stars: 7 }));
		const result = await update();
		assert.deepEqual([w.read, w.asked], [[], []]);
		assert.deepEqual(
			readCatalog(w).map(({ stars }) => stars),
			[7, 7],
		);
		assert.deepEqual(result.failures, []);
	});

	it("reads and asks again only for the plugin whose text changed", async () => {
		w = world(plugin("ann/one"), plugin("ann/two"));
		await update();
		forget();
		w.repos[1]!.files["README.md"] = "# Two\n\nIt counts twice.";
		await update();
		assert.deepEqual(w.read, ["tree ann/two", "texts ann/two"]);
		assert.deepEqual(w.asked, ["The two"]);
	});

	it("keeps the old description while no model answers, and lets a new plugin wait", async () => {
		w = world(plugin("ann/one"));
		await update();
		w.repos[0]!.files["README.md"] = "# One\n\nIt counts better.";
		w.repos.push(plugin("ann/two"));
		const result = await update(w.tools(null));
		assert.deepEqual(ids(), ["ann/one#"]);
		assert.deepEqual(result.waiting, ["ann/two#"]);
		assert.deepEqual(result.failures, []);
	});

	it("lets a new plugin wait with its pictures", async () => {
		w = world(plugin("ann/one"));
		await update();
		w.repos.push(plugin("ann/two", { files: { "docs/screenshot.png": "a picture" } }));
		assert.deepEqual((await update(w.tools(null))).failures, []);
		await update();
		assert.equal(readCatalog(w)[1]!.images.length, 1);
	});

	it("asks no more than a run may, new entries first, and leaves the rest for the one after", async () => {
		w = world(plugin("ann/a-changed"));
		await update();
		w.repos[0]!.files["README.md"] = "# Changed\n\nIt counts better.";
		w.repos.push(...Array.from({ length: MODEL_REQUESTS_MAX + 5 }, (_, at) => plugin(`ann/new-${at}`)));
		forget();
		const result = await update();
		assert.deepEqual([w.asked.length, result.waiting.length], [MODEL_REQUESTS_MAX, 5]);
		assert.ok(!w.asked.includes("The a-changed"));
		assert.match(JSON.stringify(result.notes), /left for the next run/);
		forget();
		assert.deepEqual([(await update()).waiting, w.asked.length], [[], 6]);
	});

	it("takes turns between repositories, so that one with many plugins leaves room for the others", async () => {
		w = world(plugin("zoe/changed"));
		await update();
		w.repos[0]!.files["README.md"] = "# Changed\n\nIt counts better.";
		w.repos.push(suite("ann/many", folders(MODEL_REQUESTS_MAX + 20)), plugin("ben/one"), plugin("ben/two"));
		forget();
		await update();
		assert.equal(w.asked.length, MODEL_REQUESTS_MAX);
		assert.deepEqual(
			["The one", "The two", "The changed"].filter((title) => !w.asked.includes(title)),
			[],
		);
	});

	it("keeps room for descriptions when many repositories have to be judged", async () => {
		const unclear = Array.from({ length: MODEL_REQUESTS_MAX + 20 }, (_, at) => ({
			repo: `ann/notes-${at}`,
			createdAt: "2026-12-20T00:00:00Z",
			files: { "README.md": `Notes ${at}` },
		}));
		w = world(...unclear, plugin("ben/one"));
		const result = await update();
		assert.deepEqual([ids(), result.waiting], [["ben/one#"], []]);
		assert.match(JSON.stringify(result.notes), /left for the next run/);
		const judged = w.asked.length;
		forget();
		await update();
		assert.ok(judged < MODEL_REQUESTS_MAX && w.asked.length > 0);
	});

	it("judges repositories nobody judged before first, and takes turns between their owners", async () => {
		const notes = (repo: string, text = repo): Repo => ({ repo, files: { "README.md": `Notes: ${text}` } });
		w = world(notes("ann/a-known"));
		await update();
		forget();
		w.repos = [
			notes("ann/a-known", "changed, for Pi Roam"),
			...["ann/b", "ann/c", "ann/d", "ben/x", "cy/y", "cy/z"].map((repo) => notes(repo)),
		];
		await update();
		assert.deepEqual(w.asked, ["ann/b", "ben/x", "cy/y", "ann/c", "cy/z", "ann/d", "ann/a-known"]);
	});

	it("says first that the model failed, whatever else isn't complete", async () => {
		const picture = { files: { "docs/screenshot.png": "a picture" } };
		w = world(...Array.from({ length: 10 }, (_, at) => plugin(`ann/new-${at}`, picture)));
		const failing = async () => {
			throw new Error("no credit left");
		};
		const { notes } = await update({ ...w.tools(failing), fetchPicture: async () => "HTTP 404" });
		assert.deepEqual([notes[0], notes.length], [{ kind: "the model failed", about: "no credit left" }, 11]);
	});

	it("asks again for what a stopped run was asking about", async () => {
		w = world(plugin("ann/one"));
		const stopped = new AbortController();
		const askModel = async () => {
			stopped.abort(new Error("the server stops"));
			throw new Error("released");
		};
		await assert.rejects(update({ ...w.tools(askModel), signal: stopped.signal }), /the server stops/);
		await update();
		assert.deepEqual([ids(), w.asked], [["ann/one#"], ["The one"]]);
	});

	it("goes on after an interruption with what is missing", async () => {
		w = world(plugin("ann/one"));
		const stopped = new AbortController();
		const cutOff = { ...w.tools(), signal: stopped.signal };
		cutOff.pictures.thumb = async () => {
			stopped.abort(new Error("the machine stopped"));
			throw new Error("killed");
		};
		w.repos[0]!.files["docs/screenshot.png"] = "a picture";
		await assert.rejects(update(cutOff), /the machine stopped/);
		forget();
		await update();
		assert.deepEqual(ids(), ["ann/one#"]);
		assert.deepEqual([w.factsAsked, w.read, w.asked], [[], [], []]);
	});
});

describe("a decision model, asked about entries whose text changed,", () => {
	const only = (describing: AskDecider): Deciders => ({ describing, judging: () => assert.fail("not its question") });
	/** Answers with these probabilities, and notes the summary and text it was asked about. */
	const decider = (answer: Record<string, number>) => {
		const seen: object[] = [];
		const askDecider: AskDecider = async ({ state }) => {
			seen.push({ ...state });
			return answer;
		};
		return { seen, askDecider };
	};
	const changed = async () => {
		w = world(plugin("ann/one"));
		await update();
		forget();
		w.repos[0]!.files["README.md"] = "# One\n\nIt counts better.";
	};

	it("keeps a description that still fits, and isn't asked again until the text changes", async () => {
		await changed();
		const { seen, askDecider } = decider({ wrong: 0.02, missing: 0.3 });
		const { notes } = await update({ ...w.tools(), deciders: only(askDecider) });
		assert.deepEqual(seen, [
			{
				summary: "Counts the things you own.",
				title: "The one",
				description: "Counts things.",
				readme: "# One\n\nIt counts better.",
			},
		]);
		assert.deepEqual([w.asked, notes], [[], []]);
		assert.equal(readCatalog(w)[0]!.summary, "Counts the things you own.");
		await update({ ...w.tools(), deciders: only(askDecider) });
		assert.deepEqual([seen.length, w.asked], [1, []]);
	});

	for (const [what, answer] of [
		["says something that is no longer true", { wrong: 0.1, missing: 0 }],
		["leaves out a main feature", { wrong: 0, missing: 0.7 }],
	] as const)
		it(`has one written anew that ${what}`, async () => {
			await changed();
			await update({ ...w.tools(), deciders: only(decider(answer).askDecider) });
			assert.deepEqual(w.asked, ["The one"]);
		});

	it("isn't asked about a new entry", async () => {
		w = world(plugin("ann/one"));
		const { seen, askDecider } = decider({ wrong: 0, missing: 0 });
		await update({ ...w.tools(), deciders: only(askDecider) });
		assert.deepEqual([seen, w.asked], [[], ["The one"]]);
	});

	it("leaves room for new entries by what it keeps, and needs no other model for that", async () => {
		await changed();
		const { askDecider } = decider({ wrong: 0, missing: 0 });
		const { notes } = await update({ ...w.tools(null), deciders: only(askDecider) });
		assert.deepEqual(notes, []);
	});

	for (const [what, askDecider] of [
		["fails", (): never => assert.fail("no credit left")],
		["gives no usable answer", async () => ({ wrong: 0 })],
	] as const)
		it(`that ${what} lets descriptions be written anew as without it, and the result says so`, async () => {
			await changed();
			const { notes } = await update({ ...w.tools(), deciders: only(askDecider) });
			assert.deepEqual(w.asked, ["The one"]);
			assert.equal(notes[0]?.kind, "the decision model failed");
		});

	it("isn't asked any more in a run once it failed often", async () => {
		const names = Array.from({ length: 30 }, (_, at) => `ann/plugin-${at}`);
		w = world(...names.map((name) => plugin(name)));
		await update();
		for (const repo of w.repos) repo.files["README.md"] = "# Changed";
		let calls = 0;
		const askDecider = async () => {
			calls += 1;
			throw new Error("no credit left");
		};
		await update({ ...w.tools(), deciders: only(askDecider) });
		assert.ok(calls < 15, `${calls} calls`);
	});
});

describe("a decision model, asked whether an unclear repository is about Pi Roam,", () => {
	const deciders = (judging: AskDecider): Deciders => ({ judging, describing: () => assert.fail("not its question") });
	const saying = (related: number) => deciders(async () => ({ related }));
	const notes = (): Repo => ({
		repo: "ann/notes",
		description: "Notes",
		files: { "README.md": "# Jottings on Pi Roam" },
	});

	it("lists it where that is all but certain, and isn't asked again", async () => {
		w = world(notes());
		await update({ ...w.tools(), deciders: saying(0.95) });
		assert.deepEqual([ids(), w.asked], [["ann/notes#"], ["Jottings on Pi Roam"]]);
		forget();
		await update({ ...w.tools(), deciders: deciders(() => assert.fail("asked again")) });
		assert.deepEqual([ids(), w.asked], [["ann/notes#"], []]);
	});

	it("leaves it out where that is all but ruled out, and isn't asked again until it changes", async () => {
		w = world(notes());
		await update({ ...w.tools(), deciders: saying(0.04) });
		assert.deepEqual([ids(), w.asked], [[], []]);
		const { notes: said } = await update({ ...w.tools(), deciders: deciders(() => assert.fail("asked again")) });
		assert.deepEqual([w.asked, said], [[], []]);
		w.repos[0]!.files["README.md"] = "# Jottings on Pi Roam and its plugins";
		await update({ ...w.tools(), deciders: saying(0.99) });
		assert.deepEqual(ids(), ["ann/notes#"]);
	});

	for (const related of [0.05, 0.94])
		it(`leaves it to the other model at ${related}`, async () => {
			w = world(notes());
			await update({ ...w.tools(), deciders: saying(related) });
			assert.deepEqual([ids(), w.asked], [[], ["ann/notes"]]);
		});

	it("sees what the other model would, as text to judge", async () => {
		w = world(notes());
		const seen: object[] = [];
		const judging: AskDecider = async ({ state }) => {
			seen.push(state);
			return { related: 0 };
		};
		await update({ ...w.tools(), deciders: deciders(judging) });
		assert.deepEqual(seen, [
			{
				repo: "ann/notes",
				created: "2026-12-20",
				description: "Notes",
				topics: [],
				rootFiles: ["README.md"],
				pluginFiles: [],
				pluginJson: "",
				readme: "# Jottings on Pi Roam",
			},
		]);
	});

	it("leaves what it isn't sure about unjudged while there is no other model", async () => {
		w = world(notes());
		const { notes: said } = await update({ ...w.tools(null), deciders: saying(0.5) });
		assert.deepEqual(said, [{ kind: "repositories no model has judged", about: "1" }]);
	});

	it("that fails leaves all to the other model, and the result says so", async () => {
		w = world(notes());
		const failing = deciders(() => assert.fail("no credit left"));
		const { notes: said } = await update({ ...w.tools(), deciders: failing });
		assert.deepEqual(
			[w.asked, said],
			[["ann/notes"], [{ kind: "the decision model failed", about: "no credit left" }]],
		);
	});
});

describe("pictures", () => {
	const withPicture = (licence: string | null, files: Record<string, string> = {}) =>
		plugin("ann/one", { licence, files: { "docs/screenshot.png": "a picture", ...files } });
	const kept = () =>
		["images", "thumbs"].flatMap((name) => (existsSync(w.folder.site(name)) ? readdirSync(w.folder.site(name)) : []));
	const ADDRESS = "https://raw.githubusercontent.com/ann/one/HEAD/docs/screenshot.png";

	it("are copied where the licence allows it", async () => {
		w = world(withPicture("MIT"));
		await update();
		assert.equal(kept().length, 2);
		assert.match(readCatalog(w)[0]!.thumb!, /^thumbs\/ann__one-/);
	});

	for (const [name, repo] of [
		["there is no licence", withPicture(null)],
		[
			"GitHub can't name the licence, whatever the package says",
			withPicture("NOASSERTION", { "package.json": '{"license":"MIT"}' }),
		],
		["the package says UNLICENSED", withPicture(null, { "package.json": '{"license":"UNLICENSED"}' })],
		["the licence forbids commercial use", withPicture(null, { "package.json": '{"license":"MIT-NC"}' })],
		[
			"the package of an MIT repository says UNLICENSED",
			withPicture("MIT", { "package.json": '{"license":"UNLICENSED"}' }),
		],
		[
			"the package of an MIT repository says CC-BY-NC",
			withPicture("MIT", { "package.json": '{"license":"CC-BY-NC-4.0"}' }),
		],
		[
			"the package states its licence in no known way",
			withPicture("MIT", { "package.json": '{"license":{"type":"UNLICENSED"}}' }),
		],
		[
			"the package states its licence in the old way",
			withPicture("MIT", { "package.json": '{"licenses":[{"type":"CC-BY-NC-4.0"}]}' }),
		],
	] as const)
		it(`are shown from GitHub and not kept where ${name}`, async () => {
			w = world(repo);
			const result = await update();
			assert.deepEqual(kept(), []);
			assert.equal(readCatalog(w)[0]!.thumb, ADDRESS);
			assert.deepEqual(result.failures, []);
		});

	it("go from the page once the licence is gone", async () => {
		w = world(withPicture("MIT"));
		await update();
		w.repos = [withPicture(null)];
		await update();
		assert.deepEqual(kept(), []);
	});
});

describe("featured plugins", () => {
	const featured = () => {
		const page = readFileSync(w.folder.site("data.js"), "utf8");
		return JSON.parse(page.slice(PAGE_DATA.length, page.lastIndexOf(";"))).featured;
	};
	const suiteOf = (...names: string[]) =>
		suite("ann/suite", Object.assign({}, ...names.map((name) => inFolder(name, `ann.${name}`))), { stars: 700 });
	const whole = {
		title: "The suite",
		summary: "Everything at once.",
		category: "Agents & orchestration",
		install: "npx suite",
		picture: { path: "pictures/chat.png", alt: "A chat", width: 1280, height: 800 },
	};

	it("are on the page in the order of the file, whatever their stars", async () => {
		w = world(plugin("ann/one", { stars: 9 }), plugin("ann/two"), suiteOf("a", "b"));
		curate(w, "featured.json", [{ repo: "ann/two" }, { repo: "Ann/Suite", path: "b" }, { repo: "ann/one" }]);
		const { failures, notes } = await update();
		assert.deepEqual([failures, notes, featured()], [[], [], ["ann/two#", "ann/suite#b", "ann/one#"]]);
	});

	it("that aren't listed are left out and noted, and the others stay", async () => {
		w = world(plugin("ann/one"), plugin("ann/two"));
		curate(w, "removed.json", [{ repo: "ann/two", why: "asked by the author" }]);
		curate(w, "featured.json", [{ repo: "ann/two" }, { repo: "ann/new", whole }, { repo: "ann/one" }]);
		const { failures, notes } = await update();
		assert.deepEqual([failures, featured()], [[], ["ann/one#"]]);
		assert.deepEqual(notes, [
			{ kind: "featured plugin left out", about: "ann/two: not listed" },
			{ kind: "featured plugin left out", about: "ann/new: not listed" },
		]);
	});

	it("may stand for a whole repository, with a title, picture and command of their own", async () => {
		w = world(suiteOf("a", "b"));
		curate(w, "featured.json", [{ repo: "ann/suite", whole }]);
		assert.deepEqual((await update()).failures, []);
		const [suite] = featured();
		assert.deepEqual(
			[suite.id, suite.url, suite.title, suite.summary, suite.stars, suite.install, suite.thumb],
			[
				"ann/suite",
				"https://github.com/ann/suite",
				"The suite",
				"Everything at once.",
				700,
				"npx suite",
				"https://raw.githubusercontent.com/ann/suite/HEAD/pictures/chat.png",
			],
		);
		assert.deepEqual(ids(), ["ann/suite#a", "ann/suite#b"], "the catalogue itself lists only plugins");
	});

	it("that stand for a repository in no category the page knows are left out and noted", async () => {
		w = world(suiteOf("a", "b"));
		curate(w, "featured.json", [{ repo: "ann/suite", whole: { ...whole, category: "Suites" } }]);
		const { failures, notes } = await update();
		assert.deepEqual([failures, featured()], [[], []]);
		assert.deepEqual(notes, [{ kind: "featured plugin left out", about: "ann/suite: no category" }]);
	});
});

describe("a removal", () => {
	const one = inFolder("one", "ann.one");
	const two = (more: Partial<Repo> = {}): Repo =>
		suite("ann/tools", { ...one, ...inFolder("two", "ann.two") }, { description: "Tools", ...more });

	it("of one plugin holds after its repository is renamed", async () => {
		w = world(two());
		await update();
		curate(w, "removed.json", [{ repo: "Ann/Tools", path: "one/", why: "asked by the author" }]);
		for (const now of [two(), two({ repo: "ann/renamed", before: "ann/tools" })]) {
			w.repos = [now];
			assert.deepEqual([(await update()).failures, ids()], [[], [`${now.repo}#two`]]);
		}
	});

	it("of a repository's only plugin doesn't bring the repository back as a project", async () => {
		w = world(plugin("ann/kept"), suite("ann/tools", one, { description: "Tools" }));
		curate(w, "removed.json", [{ repo: "ann/tools", path: "one", why: "asked by the author" }]);
		assert.deepEqual([(await update()).failures, ids()], [[], ["ann/kept#"]]);
		assert.doesNotMatch(readFileSync(w.folder.site("data", "excluded.json"), "utf8"), /ann\/tools/);
	});

	it("whose repository GitHub can't name now stops the run rather than being missed", async () => {
		w = world(plugin("ann/kept"), two());
		curate(w, "removed.json", [{ repo: "ann/tools", why: "asked by the author" }]);
		w.failing.add("facts ann/tools");
		await assert.rejects(update(), (error) => error instanceof Problem && error.kind === "github");
	});
});

describe("one repository doesn't stop a run", () => {
	const manifestOf = (name: string, title = "Title", more: object = {}) => ({
		"plugin.json": manifest(name, { $schema: "pi-roam-plugin.schema.json", title, ...more }),
	});
	const token = `ghp_${"a1B2".repeat(9)}`;
	const cases: Record<string, Partial<Repo>> = {
		"a name every object has": { files: manifestOf("constructor") },
		"another name every object has": { files: manifestOf("__proto__", "Title", { toString: 1 }) },
		"a blank name and title": { files: manifestOf(" ", "\u200b") },
	};
	for (const [what, more] of Object.entries(cases))
		it(`with ${what}: it is listed`, async () => {
			w = world(plugin("ann/kept"), plugin("eve/odd", more));
			const { failures } = await update();
			assert.deepEqual([failures, ids()], [[], ["ann/kept#", "eve/odd#"]]);
			for (const { title, name } of readCatalog(w)) assert.match(title + name, /\w/);
		});

	it("with something that looks like a secret: its entry stays out, with a note that doesn't repeat it", async () => {
		w = world(plugin("ann/kept"), plugin("eve/odd", { files: manifestOf("eve.odd", "Odd", { description: token }) }));
		const result = await update();
		assert.deepEqual([result.failures, ids()], [[], ["ann/kept#"]]);
		assert.match(result.notes.map(({ kind, about }) => `${kind} ${about}`).join("\n"), /entry left out eve\/odd#/);
		assert.doesNotMatch(JSON.stringify(result), new RegExp(token));
	});

	it("renamed to something that looks like a secret: it is left out, with a note that names it as before", async () => {
		w = world(...Array.from({ length: 10 }, (_, at) => plugin(`ann/kept-${at}`)), plugin("eve/odd"));
		await update();
		w.repos[10] = plugin(`eve/${token}`, { before: "eve/odd" });
		const result = await update();
		assert.deepEqual([result.failures, ids().length], [[], 10]);
		assert.match(
			result.notes.map(({ kind, about }) => `${kind}: ${about}`).join("\n"),
			/left out: eve\/odd: possible secret/,
		);
		assert.doesNotMatch(JSON.stringify(result), new RegExp(token));
	});

	it("with a secret in a folder's or picture's name: nothing of it reaches the page's files", async () => {
		w = world(
			plugin("ann/kept"),
			plugin("eve/odd", {
				files: { [`${token}/plugin.json`]: manifest("x"), [`docs/screenshot-${token}.png`]: "a" },
			}),
		);
		assert.deepEqual((await update()).failures, []);
	});

	it("with a README made to take long", { timeout: 20_000 }, async () => {
		const readmes = ["![](", "![", "<img ", "[\n", "\n", "# [a]("].map((part) => part.repeat(390_000 / part.length));
		w = world(
			plugin("ann/kept"),
			...readmes.map((text, at) => plugin(`eve/${at}`, { files: { "README.md": text } })),
		);
		assert.deepEqual([(await update()).failures, ids().length], [[], 7]);
	});

	it("with more plugins than are read: some are listed, and a note names it", async () => {
		w = world(plugin("ann/kept"), suite("eve/odd", folders(PLUGINS_MAX + 2)));
		const result = await update(w.tools(null));
		assert.deepEqual(
			[result.failures, result.waiting.length],
			[[{ kind: "no entries", about: "" }], PLUGINS_MAX + 1],
		);
		assert.match(JSON.stringify(result.notes), /plugins left out","about":"2 of eve\/odd/);
	});

	it("with files GitHub gives no answer for: its entry stays as it was, and it is read the next time", async () => {
		w = world(plugin("ann/one"), plugin("ann/two"));
		await update();
		for (const call of ["tree ann/two", "texts ann/two", "facts ann/two"]) {
			w.repos[1]!.files["README.md"] = `# Two\n\nChanged, but no ${call}.`;
			w.failing.add(call);
			forget();
			const result = await update();
			assert.deepEqual([result.failures, ids(), w.asked], [[], ["ann/one#", "ann/two#"], []]);
			assert.match(JSON.stringify(result.notes), /ann\/two/);
			w.failing.clear();
			await update();
			assert.deepEqual([w.asked, ids()], [["The two"], ["ann/one#", "ann/two#"]]);
		}
	});

	it("also on a machine that knows only the published page", async () => {
		w = world(plugin("ann/one"), plugin("ann/two", { files: { "docs/screenshot.png": "a picture" } }));
		await update();
		const before = readCatalog(w);
		rmSync(w.folder.work(), { recursive: true });
		w.failing.add("tree ann/two");
		const result = await update();
		assert.deepEqual([result.failures, readCatalog(w)], [[], before]);
		w.failing.clear();
		forget();
		await update();
		assert.deepEqual([readCatalog(w), w.asked], [before, []]);
	});

	it("but many without an answer do, and the page stays", async () => {
		w = world(...Array.from({ length: 20 }, (_, at) => plugin(`ann/plugin-${at}`)));
		for (let at = 0; at < 10; at++) w.failing.add(`tree ann/plugin-${at}`);
		await assert.rejects(update(), (error) => error instanceof Problem && error.kind === "github");
	});
});

describe("what ends a run in the middle of its work lets go of the folder only when nothing works in it any more", () => {
	/** Fails the second time; the others take a while longer. */
	const work = <T>(answer: () => Promise<T>) => {
		const calls = { started: 0, running: 0 };
		const call = async (): Promise<T> => {
			calls.started += 1;
			if (calls.started === 2) throw new Problem("offline");
			calls.running += 1;
			await new Promise((resolve) => setTimeout(resolve, 50));
			calls.running -= 1;
			return answer();
		};
		return { calls, call };
	};
	const many = (more: Partial<Repo> = {}) => Array.from({ length: 20 }, (_, at) => plugin(`ann/plugin-${at}`, more));
	const endsWith = async (tools: ReturnType<World["tools"]>, calls: { started: number; running: number }) => {
		let left: number | undefined;
		const { hold } = tools.repository;
		const repository = {
			...tools.repository,
			hold: ((repo, within) =>
				hold(repo, within).finally(() => {
					left = calls.running;
				})) as typeof hold,
		};
		await assert.rejects(update({ ...tools, repository }), (error) => (error as Problem).kind === "offline");
		assert.equal(left, 0);
		const { started } = calls;
		await new Promise((resolve) => setTimeout(resolve, 120));
		assert.equal(calls.started, started);
	};

	it("reading repositories", async () => {
		w = world(...many());
		const tools = w.tools();
		const { calls, call } = work(async () => ({
			root: "",
			blobs: {},
			folders: {},
			facets: [],
			top: [],
			isWhole: true,
		}));
		await endsWith({ ...tools, gitHub: { ...tools.gitHub, tree: call } }, calls);
	});

	it("fetching pictures", async () => {
		w = world(...many({ files: { "docs/screenshot.png": "a picture" } }));
		const { calls, call } = work(async () => PNG);
		await endsWith({ ...w.tools(), fetchPicture: call }, calls);
	});
});

describe("pi-roam-directory", () => {
	const listing = {
		id: "notes",
		repo_url: "https://github.com/ann/notes",
		category: null,
		notes: null,
		install_cmd: null,
	};
	for (const [what, content] of [
		["is gone", null],
		["is no JSON", "<html>"],
		["has another shape", '{"plugins":[]}'],
		["has other fields", '[{"name":"notes","url":"https://github.com/ann/notes"}]'],
	] as const)
		it(`that ${what} is noted, and what only it named stays`, async () => {
			w = world(plugin("ann/one"), {
				repo: "ann/notes",
				createdAt: "2026-12-20T00:00:00Z",
				files: { "README.md": "# Notes" },
			});
			w.directory = JSON.stringify([listing]);
			await update();
			assert.deepEqual(ids(), ["ann/notes#", "ann/one#"]);
			if (content === null) w.failing.add("file");
			else w.directory = content;
			const result = await update();
			assert.deepEqual([result.failures, ids()], [[], ["ann/notes#", "ann/one#"]]);
			assert.match(JSON.stringify(result.notes), /pi-roam-directory/);
		});
});
