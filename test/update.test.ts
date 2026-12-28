import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { afterEach, describe, it } from "node:test";
import { PLUGINS_MAX } from "../collect/fetch.ts";
import { Problem } from "../collect/problem.ts";
import type { AskModel } from "../collect/questions.ts";
import { MODEL_REQUESTS_MAX, updaterAt } from "../collect/update.ts";
import { curate, PNG, plugin, type Repo, readCatalog, type World, world } from "./world.ts";

const REPO = "someone/catalogue";
let w: World;
afterEach(() => w.close());
const update = (tools = w.tools()) => updaterAt(w.folder.root, tools).update(REPO);
const ids = () => readCatalog(w).map(({ id }) => id);
const relatedToAll =
	(ask: AskModel): AskModel =>
	async (prompt) =>
		(await ask(prompt)).replaceAll('"unsure"', '"yes"');
const forget = () => {
	for (const list of [w.asked, w.read, w.factsAsked]) list.length = 0;
};

describe("which repositories are looked into", () => {
	it("asks for no file of a repository made before Pi Roam's first day, also with a manifest", async () => {
		w = world(
			plugin("ann/old", { createdAt: "2026-12-12T23:59:59Z" }),
			plugin("ann/first", { createdAt: "2026-12-13T00:00:00Z" }),
		);
		await update();
		assert.deepEqual(ids(), ["ann/first#"]);
		assert.deepEqual(
			w.read.filter((call) => call.endsWith("ann/old")),
			[],
		);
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
		assert.ok(!w.read.includes("tree ann/notes"));
		forget();
		await update();
		assert.deepEqual(w.asked, []);
		notes.files["README.md"] = "Notes on Pi Roam";
		await update();
		assert.deepEqual(w.asked, ["ann/notes"]);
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
		const many = Array.from({ length: MODEL_REQUESTS_MAX + 20 }, (_, at): [string, string] => [
			`plugins/p${at}/plugin.json`,
			JSON.stringify({ name: `ann.p${at}`, title: `Part ${at}` }),
		]);
		w.repos.push(plugin("ann/many", { files: Object.fromEntries(many) }), plugin("ben/one"), plugin("ben/two"));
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

describe("a removal", () => {
	const inFolder = (folder: string) => ({
		[`${folder}/plugin.json`]: JSON.stringify({ name: `ann.${folder}`, title: folder }),
		[`${folder}/README.md`]: `# ${folder}`,
	});
	const forPi = { "package.json": JSON.stringify({ peerDependencies: { "@earendil-works/pi-roam": "*" } }) };
	const two = (more: object = {}): Repo => ({
		repo: "ann/tools",
		createdAt: "2026-12-20T10:00:00Z",
		description: "Tools",
		files: { ...forPi, ...inFolder("one"), ...inFolder("two") },
		...more,
	});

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
		w = world(plugin("ann/kept"), two({ files: { ...forPi, ...inFolder("one") } }));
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

describe("a plugin that curation/plugins.json doesn't list", () => {
	it("is left out for the reason given there, and its repository's others stay", async () => {
		const id = "ann/tools#packs/mail";
		w = world(
			plugin("ann/tools", { files: { "packs/mail/plugin.json": JSON.stringify({ name: "mail" }) } }),
			plugin("ben/tools", { files: { "packs/mail/plugin.json": JSON.stringify({ name: "mail" }) } }),
		);
		curate(w, "plugins.json", { notListed: { [id]: "part of another plugin" } });
		assert.deepEqual([(await update()).failures, ids()], [[], ["ann/tools#", "ben/tools#", "ben/tools#packs/mail"]]);
		assert.deepEqual(JSON.parse(readFileSync(w.folder.site("data", "excluded.json"), "utf8")), [
			{ id, repo: "ann/tools", path: "packs/mail", name: "mail", reason: "part of another plugin" },
		]);
	});
});

describe("one repository doesn't stop a run", () => {
	const manifest = (name: unknown, title: unknown = "Title", more: object = {}) => ({
		"plugin.json": JSON.stringify({ $schema: "pi-roam-plugin.schema.json", name, title, ...more }),
	});
	const token = `ghp_${"a1B2".repeat(9)}`;
	const cases: Record<string, Partial<Repo>> = {
		"a name every object has": { files: manifest("constructor") },
		"another name every object has": { files: manifest("__proto__", { toString: 1 }) },
		"a blank name and title": { files: manifest(" ", "\u200b") },
	};
	for (const [what, more] of Object.entries(cases))
		it(`with ${what}: it is listed`, async () => {
			w = world(plugin("ann/kept"), plugin("eve/odd", more));
			const { failures } = await update();
			assert.deepEqual([failures, ids()], [[], ["ann/kept#", "eve/odd#"]]);
			for (const { title, name } of readCatalog(w)) assert.match(title + name, /\w/);
		});

	it("with something that looks like a secret: its entry stays out, with a note that doesn't repeat it", async () => {
		w = world(plugin("ann/kept"), plugin("eve/odd", { files: manifest("eve.odd", "Odd", { description: token }) }));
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
				files: { [`${token}/plugin.json`]: '{"name":"x"}', [`docs/screenshot-${token}.png`]: "a" },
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
		const many = Array.from({ length: PLUGINS_MAX + 2 }, (_, at) => [
			`plugins/p${at}/plugin.json`,
			`{"name":"eve.p${at}"}`,
		]);
		w = world(plugin("ann/kept"), plugin("eve/odd", { files: Object.fromEntries(many) }));
		const result = await update(w.tools(null));
		assert.deepEqual(
			[result.failures, result.waiting.length],
			[[{ kind: "no entries", about: "" }], PLUGINS_MAX + 1],
		);
		assert.match(JSON.stringify(result.notes), /plugins left out","about":"3 of eve\/odd/);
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
		const { calls, call } = work(async () => ({ root: "", blobs: {}, folders: {} }));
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
