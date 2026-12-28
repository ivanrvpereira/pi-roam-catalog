import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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
import { Things } from "@earendil-works/pi-roam/v1/server";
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
import { folderAt, write } from "../collect/folder.ts";
import { Catalog, type LastRun } from "../own.ts";
import { CatalogKeeper } from "../server/keeper.ts";
import type { SeenRequest } from "./model-code/server.ts";
import { plugin, type Repo } from "./world.ts";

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
const PLUGINS = [copyOf("catalog", ".."), copyOf("model-code", "model-code"), TEST_MODEL_PROVIDER];
after(() => rmSync(copies, { recursive: true, force: true }));
const REPO = "someone/catalogue";
const ADDRESS = "/?app=ivanrvpereira.catalog.app";

let place: string;
let folder: string;
const path = process.env.PATH ?? "";
before(() => {
	const programs = mkdtempSync(join(tmpdir(), "catalog-gh-"));
	symlinkSync(at("fake-gh.mjs"), join(programs, "gh"));
	process.env.PATH = `${programs}${delimiter}${path}`;
});
after(() => {
	process.env.PATH = path;
});
beforeEach(() => {
	place = realpathSync(mkdtempSync(join(tmpdir(), "catalog-plugin-")));
	folder = join(place, "copy");
	process.env.FAKE_GITHUB = join(place, "github.json");
	cpSync(at("../page"), join(folder, "page"), { recursive: true });
	const git = (...args: string[]) => execFileSync("git", args, { cwd: folder });
	git("init", "--quiet", "--initial-branch", "main");
	git("init", "--quiet", "--bare", join(place, REPO));
	git("remote", "add", "origin", join(place, REPO));
	gitHubHas([plugin("ann/one"), plugin("ann/two")]);
});
afterEach(() => rmSync(place, { recursive: true, force: true }));

const gitHubHas = (repos: Repo[], more: object = {}) =>
	writeFileSync(
		process.env.FAKE_GITHUB!,
		JSON.stringify({ repos: Object.fromEntries(repos.map((repo) => [repo.repo, repo])), ...more }),
	);
/** A run that found its candidates and was then cut off: searching GitHub takes minutes by its limits. */
function searched(names: string[], started = Date.now()): void {
	const { work } = folderAt(folder);
	write(work("candidates.json"), JSON.stringify(Object.fromEntries(names.map((name) => [name, ["search"]]))));
	write(
		work("run.json"),
		JSON.stringify({ started: new Date(started).toISOString(), done: ["prepare", "discover"], notes: [] }),
	);
}
const online = () => execFileSync("git", ["-C", join(place, REPO), "for-each-ref"], { encoding: "utf8" });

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
		assert.equal(online(), "");
		await withCatalog(server, (catalog, ctx) => catalog.publishNow(ctx));
		assert.equal((await lastRun(server)).outcome, "published");
		assert.match(online(), /refs\/heads\/gh-pages/);
	});

	it("asks the chosen model with text alone: no tools", async () => {
		searched(["ann/one"]);
		await setUp(server);
		await runNow();
		await lastRun(server);
		const requests = (globalThis as unknown as { modelRequests: SeenRequest[] }).modelRequests;
		const { model, key, messages } = requests.at(-1)!;
		assert.deepEqual([model, key], ["faux-1", "test"]);
		assert.deepEqual(
			(messages as { role: string }[]).map(({ role }) => role),
			["system", "user"],
		);
		assert.doesNotMatch(JSON.stringify(messages), /"tools"/);
	});

	it("starts by itself at its time, with no page and no session", async (t) => {
		const tomorrow = Date.now() + 86_400_000;
		searched(["ann/one"], tomorrow);
		await setUp(server);
		const tick = () => server.host.root(async (ctx) => (await ctx.get(CatalogKeeper, {})).tick(ctx), context);
		await tick();
		assert.equal(await withCatalog(server, async (catalog) => catalog.running.value ?? catalog.last.value), null);
		t.mock.timers.enable({ apis: ["Date"], now: tomorrow });
		await tick();
		t.mock.timers.reset();
		const { by, outcome } = await lastRun(server);
		assert.deepEqual([by, outcome], ["schedule", "ready"]);
	});

	it("goes on by itself after a restart, and is never two", async () => {
		searched(["ann/one"]);
		gitHubHas([plugin("ann/one")], { hang: true });
		await setUp(server);
		await Promise.all([runNow(), runNow()]);
		await eventually(() => withCatalog(server, async (catalog) => catalog.running.value?.stage === "gate"));
		gitHubHas([plugin("ann/one")]);
		server = await server.restart(context);
		const { outcome, report } = await lastRun(server);
		assert.deepEqual([outcome, report?.entries], ["ready", 1]);
	});

	it("says what is wrong when gh is signed out, and leaves the public page alone", async () => {
		gitHubHas([], { signedOut: true });
		await setUp(server, { publishing: true });
		await runNow();
		const { outcome, problem } = await lastRun(server);
		assert.deepEqual([outcome, problem?.kind, online()], ["failed", "signed-out", ""]);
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

	it("says that gh is signed out", async () => {
		gitHubHas([], { signedOut: true });
		await page.open(ADDRESS);
		await page.browser.wait(`document.querySelector('[data-catalog-problem="signed-out"]') !== null`);
		await shot("signed-out");
	});
});
