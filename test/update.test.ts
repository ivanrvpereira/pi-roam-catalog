import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { afterEach, describe, it } from "node:test";
import type { AskModel } from "../collect/questions.ts";
import { updaterAt } from "../collect/update.ts";
import { curate, plugin, readCatalog, type World, world } from "./world.ts";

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
		assert.deepEqual([ids(), w.asked], [[], [["ann/notes"]]]);
		assert.ok(!w.read.includes("tree ann/notes"));
		forget();
		await update();
		assert.deepEqual(w.asked, []);
		notes.files["README.md"] = "Notes on Pi Roam";
		await update();
		assert.deepEqual(w.asked, [["ann/notes"]]);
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
		assert.deepEqual(w.asked, [["The two"]]);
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

	it("goes on after an interruption with what is missing", async () => {
		w = world(plugin("ann/one"));
		const cutOff = w.tools();
		cutOff.pictures.thumb = async () => {
			throw new Error("the machine stopped");
		};
		w.repos[0]!.files["docs/screenshot.png"] = "a picture";
		await assert.rejects(update(cutOff), /stopped/);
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
