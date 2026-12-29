import assert from "node:assert/strict";
import {
	appendFileSync,
	cpSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, relative } from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type PiRoamPrincipal,
	type Reference,
} from "@earendil-works/pi-roam/v1";
import { normalizeContext, Things } from "@earendil-works/pi-roam/v1/server";
import {
	DESKTOP,
	ids,
	type OpenedPage,
	openPage,
	owner,
	PHONE,
	person,
	refused,
	SHOTS,
	TEST_MODEL_PROVIDER,
	type TestServer,
	testModelProvider,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { readCuration } from "../collect/curation.ts";
import { folderAt, hash, write } from "../collect/folder.ts";
import { Catalog, type LastRun } from "../own.ts";
import type { TestModel } from "./model-code/server.ts";
import { type LocalGitHub, localGitHub, plugin, type Repo } from "./world.ts";

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));
/**
 * Copies without `node_modules`: a build takes Pi Roam's own files for a stranger's when they lie inside the plugin.
 */
const copies = realpathSync(mkdtempSync(join(tmpdir(), "catalog-copies-")));
const NOT_SHIPPED = new Set(["node_modules", "site", "work", "test", ".git", ".scratch"]);
const copyOf = (name: string, folder: string) => {
	const from = at(folder);
	const filter = (path: string) => !NOT_SHIPPED.has(relative(from, path));
	cpSync(from, join(copies, name), { recursive: true, filter });
	return join(copies, name);
};
/** The model code's folder comes before the test model provider's, so its definitions of models hold. */
const PLUGINS = [copyOf("catalog", ".."), copyOf("a-model-code", "model-code"), TEST_MODEL_PROVIDER];
after(() => rmSync(copies, { recursive: true, force: true }));
const REPO = "someone/catalogue";
const ADDRESS = "/?app=ivanrvpereira.catalog.app";

let gitHub: LocalGitHub;
let folder: string;
let calls: string;
const path = process.env.PATH ?? "";
let programs: string;
before(() => {
	programs = mkdtempSync(join(tmpdir(), "catalog-gh-"));
	symlinkSync(at("fake-gh.mjs"), join(programs, "gh"));
	process.env.PATH = `${programs}${delimiter}${path}`;
});
after(() => {
	process.env.PATH = path;
	rmSync(programs, { recursive: true, force: true });
});
beforeEach(() => {
	gitHub = localGitHub();
	gitHub.push(REPO);
	folder = join(gitHub.place, "working-copy");
	gitHub.git(gitHub.place, "clone", "--quiet", `https://github.com/${REPO}.git`, folder);
	process.env.FAKE_GITHUB = join(gitHub.place, "github.json");
	calls = join(gitHub.place, "calls");
	process.env.FAKE_GITHUB_CALLS = calls;
	appendFileSync(calls, "");
	gitHubHas([plugin("ann/one"), plugin("ann/two")]);
});
afterEach(() => gitHub.close());

const gitHubHas = (repos: Repo[], more: object = {}) =>
	writeFileSync(
		process.env.FAKE_GITHUB!,
		JSON.stringify({ repos: Object.fromEntries(repos.map((repo) => [repo.repo, repo])), ...more }),
	);
/** A run that found its candidates and was then cut off: searching GitHub takes minutes by its limits. */
function searched(names: string[], started = Date.now()): void {
	const { work } = folderAt(folder);
	const curation = hash(readCuration(folderAt(folder)));
	write(work("candidates.json"), JSON.stringify(Object.fromEntries(names.map((name) => [name, ["search"]]))));
	write(
		work("run.json"),
		JSON.stringify({
			repo: REPO,
			started: new Date(started).toISOString(),
			curation,
			done: ["discover"],
			asked: 0,
			notes: [],
		}),
	);
}
const testModel = () => (globalThis as unknown as { testModel: TestModel }).testModel;
const isOnline = () => gitHub.git(gitHub.at(REPO), "for-each-ref").includes("refs/heads/gh-pages");
/** Each run asks GitHub for the facts of its candidates once. */
const runsStarted = () =>
	readFileSync(calls, "utf8")
		.split("\n")
		.filter((call) => call.includes("isPrivate")).length;

async function withCatalog<T>(
	server: TestServer,
	use: (catalog: Reference<typeof Catalog>, ctx: Ctx<PiRoamPrincipal>) => Promise<T>,
): Promise<T> {
	const client = await server.client(await owner(server, context), context);
	return client.root(async (ctx) => use(await ctx.get(Catalog, {}), ctx), context);
}
async function eventually<T>(look: () => Promise<T | undefined | false>): Promise<T> {
	for (;;) {
		const found = await look();
		if (found) return found;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}
const lastRun = (server: TestServer): Promise<LastRun> =>
	eventually(() =>
		withCatalog(server, async (catalog) => (catalog.running.value === null && catalog.last.value) || undefined),
	);
async function setUp(server: TestServer, more: object = {}): Promise<void> {
	const by = await owner(server, context);
	const model = await server.host.root(async (ctx) => {
		const workspace = await (await ctx.get(Things, {})).pi({}, ctx);
		const provider = await testModelProvider(server, { workspace, by, script: ["not used"] }, ctx);
		return { provider, model: ids.model("faux-1"), thinking: "off" as const };
	}, context);
	await withCatalog(server, (catalog, ctx) => catalog.change({ repo: REPO, folder, model, ...more }, ctx));
}

describe("a run", () => {
	let server: TestServer;
	beforeEach(async () => {
		server = await testServer({ plugins: PLUGINS }, context);
	});
	afterEach(() => server?.close(context));
	const runNow = () => withCatalog(server, (catalog, ctx) => catalog.runNow(ctx));

	it("stops after its checks, and is published when the owner says so", async () => {
		searched(["ann/one", "ann/two", "ann/old-news"]);
		await setUp(server);
		await runNow();
		const checked = await lastRun(server);
		assert.deepEqual([checked.outcome, checked.problem, checked.by], ["ready", null, "person"]);
		assert.deepEqual(checked.report?.added.first, ["The one (ann/one)", "The two (ann/two)"]);
		assert.equal(isOnline(), false);
		await withCatalog(server, (catalog, ctx) => catalog.publishNow(ctx));
		assert.equal((await lastRun(server)).outcome, "published");
		assert.equal(isOnline(), true);
	});

	it("asks the chosen model with text alone: no tools", async () => {
		searched(["ann/one"]);
		await setUp(server);
		await runNow();
		await lastRun(server);
		const { model, key, context: seen } = testModel().requests.at(-1)!;
		assert.deepEqual([model, key], ["faux-1", "test"]);
		assert.deepEqual(
			seen.messages.map(({ role }) => role),
			["system", "user"],
		);
		const givesTools = (context: object) => /"tools(Added)?":/.test(JSON.stringify(context));
		const tool = { name: "bash", description: "Runs a command", parameters: {} };
		assert.equal(givesTools(normalizeContext({ systemPrompt: "", messages: [], tools: [tool] })), true);
		assert.equal(givesTools(seen), false);
	});

	it("asks decision models first, by themselves, and the other model for the rest", async () => {
		testModel().offered.push("jev", "gemini-decision-2");
		const run = async (readme: string) => {
			gitHubHas([{ repo: "ann/notes", createdAt: "2026-12-20T10:00:00Z", files: { "README.md": readme } }]);
			searched(["ann/notes"]);
			testModel().requests.length = 0;
			testModel().decisions.length = 0;
			const before = await withCatalog(server, async (catalog) => catalog.last.value?.startedAt);
			await runNow();
			await eventually(async () => (await lastRun(server)).startedAt !== before);
			const { requests, decisions } = testModel();
			return {
				described: requests.length,
				decided: decisions.map(({ model, key, context }) => [model, key, Object.keys(context.questions)]),
				notes: (await lastRun(server)).report?.notes,
			};
		};
		await setUp(server);
		const related = ["jev", "test", ["related"]];
		assert.deepEqual(await run("# On Pi Roam"), { described: 1, decided: [related], notes: [] });
		const fits = ["gemini-decision-2", "test", ["wrong", "missing"]];
		assert.deepEqual(await run("# On Pi Roam\n\nMore."), { described: 0, decided: [fits], notes: [] });
	});

	it("works without decision models where no provider offers them, and has nothing to complain about", async () => {
		searched(["ann/one"]);
		await setUp(server);
		await runNow();
		const { outcome, report } = await lastRun(server);
		assert.deepEqual([outcome, report?.notes, testModel().requests.length], ["ready", [], 1]);
		const log = await withCatalog(server, async (catalog) => catalog.log.value.map(({ text }) => text));
		assert.ok(log.includes("run: no provider offers jev"), log.join("\n"));
	});

	it("starts by itself at its time, with no page and no session", async (t) => {
		const tomorrow = Date.now() + 86_400_000;
		searched(["ann/one"], tomorrow);
		await setUp(server);
		assert.equal(await withCatalog(server, async (catalog) => catalog.running.value ?? catalog.last.value), null);
		t.mock.timers.enable({ apis: ["Date"], now: tomorrow });
		const { by, outcome, startedAt } = await lastRun(server);
		assert.deepEqual([by, outcome, startedAt], ["schedule", "ready", tomorrow]);
	});

	it("goes on by itself after a restart, and is never two", async () => {
		searched(["ann/one"]);
		gitHubHas([plugin("ann/one")], { hang: true });
		await setUp(server);
		await Promise.all([runNow(), runNow()]);
		await eventually(async () => runsStarted() === 1);
		gitHubHas([plugin("ann/one")]);
		server = await server.restart(context);
		const { outcome, report } = await lastRun(server);
		assert.deepEqual([outcome, report?.entries], ["ready", 1]);
		await new Promise((resolve) => setTimeout(resolve, 1_000));
		assert.equal(await withCatalog(server, async (catalog) => catalog.running.value), null);
		assert.equal(runsStarted(), 2);
	});

	it("ends for good when the owner stops it, and the next one goes on where it was", async () => {
		searched(["ann/one"]);
		gitHubHas([plugin("ann/one")], { hang: true });
		await setUp(server, { publishing: true });
		await runNow();
		await eventually(async () => runsStarted() === 1);
		await withCatalog(server, (catalog, ctx) => catalog.stop(ctx));
		const { outcome, problem, by } = await lastRun(server);
		assert.deepEqual([outcome, problem, by], ["stopped", null, "person"]);
		const log = await withCatalog(server, async (catalog) => catalog.log.value);
		assert.equal(log.at(-1)?.text, "run: stopped");
		gitHubHas([plugin("ann/one")]);
		server = await server.restart(context);
		await new Promise((resolve) => setTimeout(resolve, 1_000));
		assert.equal((await lastRun(server)).outcome, "stopped");
		assert.deepEqual([runsStarted(), isOnline()], [1, false]);
		await runNow();
		await eventually(async () => (await lastRun(server)).outcome === "published");
		assert.equal(readFileSync(calls, "utf8").includes("search("), false);
	});

	it("has nothing to stop when none is at work", async () => {
		await setUp(server);
		await withCatalog(server, (catalog, ctx) => catalog.stop(ctx));
		assert.equal(await withCatalog(server, async (catalog) => catalog.last.value), null);
	});

	it("shows where it is and its log while it is at work, and keeps the log over a restart", async () => {
		searched(["ann/one"]);
		gitHubHas([plugin("ann/one")], { hang: true });
		await setUp(server);
		await runNow();
		const { running, log } = await eventually(() =>
			withCatalog(server, async ({ running, log }) =>
				running.value?.stage === "gate" ? { running: running.value, log: log.value } : undefined,
			),
		);
		assert.deepEqual([running.model?.model, running.asked, running.total], ["faux-1", 0, null]);
		assert.equal(log[0]?.text, "run: update started by hand, with faux-1, thinking off");
		assert.equal(log.at(-1)?.text, "gate: started");
		gitHubHas([plugin("ann/one")]);
		server = await server.restart(context);
		await lastRun(server);
		const ended = await withCatalog(server, async (catalog) => catalog.log.value);
		assert.equal(ended.at(-1)?.text, "run: ready");
		server = await server.restart(context);
		const kept = await withCatalog(server, async (catalog, ctx) => {
			await catalog.lookAtLog(ctx);
			return eventually(async () => catalog.log.value.length > 0 && catalog.log.value);
		});
		assert.ok(kept.some(({ text }) => text === "described ann/one#"));
		assert.equal(kept.at(-1)?.text, "run: ready");
	});

	it("says what is wrong when gh is signed out, and leaves the public page alone", async () => {
		gitHubHas([], { signedOut: true });
		await setUp(server, { publishing: true });
		await runNow();
		const { outcome, problem } = await lastRun(server);
		assert.deepEqual([outcome, problem?.kind, isOnline()], ["failed", "signed-out", false]);
	});

	it("is the owner's alone to see and steer", async () => {
		const ann = await server.client(await person(server, { name: "Ann" }, context), context);
		await refused(ann.root((ctx) => ctx.get(Catalog, {}), context));
	});
});

describe("the page", { skip: process.env.CHROMIUM_BIN === undefined }, () => {
	let page: OpenedPage;
	beforeEach(async () => {
		page = await openPage({ plugins: PLUGINS, as: owner, viewport: DESKTOP }, context);
	});
	afterEach(() => page?.close(context));
	const shot = (name: string) => page.browser.screenshot(join(SHOTS, `catalog-${name}.png`));
	const has = (text: string) => `document.body.innerText.includes(${JSON.stringify(text)})`;

	it("sets the plugin up, runs it and publishes", async () => {
		searched(["ann/one", "ann/two"]);
		await page.open(ADDRESS);
		await page.browser.wait(has("Not before a repository is chosen"));
		await shot("new");
		for (const [name, value] of Object.entries({ repo: "nonsense", folder })) {
			await page.browser.evaluate(`document.querySelector('[data-catalog-setting="${name}"]').select()`);
			await page.browser.evaluate(`document.querySelector('[data-catalog-setting="${name}"]').focus()`);
			await page.browser.call("Input.insertText", { text: value });
		}
		await page.browser.click("form [type=submit]");
		await page.browser.wait(has("Write the repository as owner/name."));
		await page.browser.evaluate(`document.querySelector('[data-catalog-setting="repo"]').focus()`);
		await page.browser.evaluate(`document.querySelector('[data-catalog-setting="repo"]').select()`);
		await page.browser.call("Input.insertText", { text: REPO });
		await page.browser.click("form [type=submit]");
		await page.browser.wait(`document.querySelector("form [type=submit]").disabled`);
		await setUp(page.server);
		const button = (text: string) =>
			`[...document.querySelectorAll("button")].find((b) => b.innerText.trim() === "${text}")`;
		await page.browser.evaluate(`${button("Run now")}.click()`);
		await page.browser.wait(`document.querySelector('[data-catalog-outcome="ready"]') !== null`);
		await page.browser.evaluate(`document.querySelector("details").open = true`);
		await shot("ready");
		await page.browser.colorScheme("dark");
		await page.browser.size(PHONE);
		await shot("ready-phone-dark");
		assert.equal(await page.browser.evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
		await page.browser.evaluate(`${button("Publish this page")}.click()`);
		await page.browser.wait(`document.querySelector('[data-catalog-outcome="published"]') !== null`);
	});

	it("shows a run at work", async () => {
		searched(["ann/one"]);
		gitHubHas([plugin("ann/one")], { hang: true });
		await setUp(page.server);
		await page.open(ADDRESS);
		await withCatalog(page.server, (catalog, ctx) => catalog.runNow(ctx));
		await page.browser.wait(`document.querySelector('[data-stage="gate"][data-state="current"]') !== null`);
		await page.browser.wait(`document.querySelector('[data-stage="discover"][data-state="done"]') !== null`);
		await page.browser.wait(`document.querySelector("[data-catalog-log] pre")?.innerText.includes("gate: started")`);
		await page.browser.wait(has("faux-1, thinking off"));
		await page.browser.wait(`/[2-9] s/.test(document.querySelector("[data-catalog-elapsed]").innerText)`);
		await shot("running");
		await page.browser.colorScheme("dark");
		await page.browser.size(PHONE);
		await shot("running-phone-dark");
		assert.equal(await page.browser.evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
		const buttons = `[...document.querySelectorAll("button")]`;
		await page.browser.evaluate(`${buttons}.find((b) => b.innerText.trim() === "Stop").click()`);
		await page.browser.wait(`document.querySelector('[data-catalog-outcome="stopped"]') !== null`);
		await page.browser.wait(`${buttons}.some((b) => b.innerText.trim() === "Run now")`);
		await shot("stopped-phone-dark");
	});

	it("says that the model failed", async () => {
		const names = Array.from({ length: 10 }, (_, at) => `ann/plugin-${at}`);
		gitHubHas(names.map((name) => plugin(name)));
		searched(names);
		await setUp(page.server);
		testModel().isFailing = true;
		await withCatalog(page.server, (catalog, ctx) => catalog.runNow(ctx));
		await page.open(ADDRESS);
		await page.browser.wait(has("the model failed: no credit left"));
	});

	it("says that gh is signed out", async () => {
		gitHubHas([], { signedOut: true });
		await page.open(ADDRESS);
		await page.browser.wait(`document.querySelector('[data-catalog-problem="signed-out"]') !== null`);
		await shot("signed-out");
	});
});
