import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { type Folder, folderAt } from "../collect/folder.ts";
import { RULES } from "../collect/plugin-rules.ts";
import { Problem, type ProblemKind } from "../collect/problem.ts";
import { repositoryAt } from "../collect/publish.ts";
import { type Run, runProgram } from "../collect/run.ts";
import { type Tools, updaterAt } from "../collect/update.ts";
import { type LocalGitHub, localGitHub, plugin, type World, world } from "./world.ts";

const REPO = "someone/catalogue";
let gitHub: LocalGitHub;
let folder: Folder;
let w: World;
beforeEach(() => {
	gitHub = localGitHub();
	gitHub.push(REPO);
	folder = folderAt(join(gitHub.place, "working-copy"));
	w = world(plugin("ann/one"), plugin("ann/two"));
});
afterEach(() => {
	w.close();
	gitHub.close();
});
const tools = (more: Partial<Tools> = {}): Tools => ({
	...w.tools(),
	repository: repositoryAt(folder, runProgram),
	...more,
});
const updater = (more?: Partial<Tools>) => updaterAt(folder.root, tools(more));
const problem = (kind: ProblemKind) => (error: unknown) => error instanceof Problem && error.kind === kind;
const git = (...args: string[]) => gitHub.git(folder.root, ...args);
const online = (repo = REPO, ...args: string[]) => gitHub.git(gitHub.at(repo), ...args);
const branches = (repo = REPO) => online(repo, "for-each-ref", "--format=%(refname:short)").split("\n");
const ids = () =>
	(JSON.parse(readFileSync(folder.site("data", "catalog.json"), "utf8")) as { id: string }[]).map(({ id }) => id);

describe("the first run", () => {
	it("fills a folder that isn't there yet, or is empty", async () => {
		for (const make of [() => {}, () => mkdirSync(folder.root)]) {
			rmSync(folder.root, { recursive: true, force: true });
			make();
			assert.deepEqual((await updater().update(REPO)).failures, []);
			assert.deepEqual(ids(), ["ann/one#", "ann/two#"]);
			assert.equal(git("status", "--porcelain"), "");
		}
	});

	it("leaves a folder alone that holds something else", async () => {
		mkdirSync(folder.root);
		writeFileSync(join(folder.root, "thesis.txt"), "mine");
		await assert.rejects(updater().update(REPO), problem("folder"));
		assert.deepEqual(readdirSync(folder.root), ["thesis.txt"]);
	});

	it("leaves nothing behind when there is no such repository", async () => {
		await assert.rejects(updater().update("someone/catalog"), problem("clone"));
		assert.deepEqual(readdirSync(folder.root), []);
		assert.deepEqual((await updater().update(REPO)).failures, []);
	});
});

describe("a clone that is there already", () => {
	beforeEach(() => updater().update(REPO));

	it("is refused on another branch, which stays where it is", async () => {
		git("switch", "--quiet", "--create", "idea");
		const before = git("rev-parse", "idea");
		gitHub.push(REPO, { "news.txt": "new" });
		await assert.rejects(updater().update(REPO), problem("folder"));
		assert.equal(git("rev-parse", "idea"), before);
	});

	it("is refused with changes of somebody's own", async () => {
		writeFileSync(join(folder.root, "page", "app.js"), "mine()");
		await assert.rejects(updater().update(REPO), problem("folder"));
		assert.equal(readFileSync(join(folder.root, "page", "app.js"), "utf8"), "mine()");
	});

	it("is refused for another repository, also one of the same name elsewhere", async () => {
		await assert.rejects(updater().update("else/catalogue"), problem("folder"));
		git("remote", "set-url", "origin", `https://example.com/${REPO}.git`);
		await assert.rejects(updater().update(REPO), problem("folder"));
	});
});

describe("going on with a run that was cut off", () => {
	it("takes up what main has now, removals too", async () => {
		const stopped = new AbortController();
		const askModel = async () => {
			stopped.abort();
			return "";
		};
		await assert.rejects(updater({ askModel, signal: stopped.signal }).update(REPO));
		gitHub.push(REPO, { "curation/removed.json": JSON.stringify([{ repo: "ann/one", why: "asked by the author" }]) });
		assert.deepEqual((await updater().update(REPO)).failures, []);
		assert.deepEqual(ids(), ["ann/two#"]);
	});
});

describe("two at once in one folder", () => {
	it("don't happen in one process", async () => {
		let second: Promise<unknown> | undefined;
		const askModel = async () => {
			second ??= assert.rejects(updater().update(REPO), problem("busy"));
			await second;
			return "";
		};
		await updater({ askModel }).update(REPO);
		assert.notEqual(second, undefined);
	});

	it("don't happen in two, and a killed one holds nothing back", async () => {
		await updater().update(REPO);
		const holder = spawn(
			process.execPath,
			[
				"--input-type=module",
				"--eval",
				`import { folderAt } from ${JSON.stringify(new URL("../collect/folder.ts", import.meta.url).href)};
				import { locked } from ${JSON.stringify(new URL("../collect/lock.ts", import.meta.url).href)};
				await locked(folderAt(${JSON.stringify(folder.root)}), async () => {
					process.stdout.write("held");
					await new Promise((resolve) => setTimeout(resolve, 60_000));
				});`,
			],
			{ stdio: ["ignore", "pipe", "inherit"] },
		);
		await new Promise((resolve) => holder.stdout.once("data", resolve));
		await assert.rejects(updater().update(REPO), problem("busy"));
		await assert.rejects(updater().publish(REPO), problem("busy"));
		const ended = new Promise((resolve) => holder.once("exit", resolve));
		holder.kill("SIGKILL");
		await ended;
		assert.deepEqual((await updater().update(REPO)).failures, []);
	});
});

describe("publishing", () => {
	beforeEach(() => updater().update(REPO));
	const page = () => online(REPO, "show", "gh-pages:app.js");

	it("refuses a page that changed after its check, or failed it", async () => {
		writeFileSync(folder.site("app.js"), "changed()");
		await assert.rejects(updater().publish(REPO), problem("not-checked"));
		writeFileSync(folder.site("data", "catalog.json"), "[]");
		assert.notDeepEqual((await updater().stage("check", REPO))?.failures, []);
		await assert.rejects(updater().publish(REPO), problem("not-checked"));
		assert.deepEqual(branches(), ["main"]);
	});

	it("puts exactly the checked files online, as the branch's only commit", async () => {
		assert.equal(await updater().publish(REPO), true);
		assert.equal(await updater().publish(REPO), false);
		writeFileSync(folder.site("app.js"), "new()");
		assert.deepEqual((await updater().stage("check", REPO))?.failures, []);
		assert.equal(await updater().publish(REPO), true);
		assert.equal(online(REPO, "rev-list", "--count", "gh-pages"), "1");
		assert.equal(page(), "new()");
		assert.deepEqual(
			online(REPO, "ls-tree", "-r", "--name-only", "gh-pages").split("\n").sort(),
			readdirSync(folder.site(), { recursive: true, withFileTypes: true })
				.filter((entry) => entry.isFile())
				.map((entry) => join(entry.parentPath, entry.name).slice(folder.site().length + 1))
				.sort(),
		);
	});

	it("goes to the repository of the run alone, whatever the clone's address says by then", async () => {
		gitHub.push("else/catalogue");
		await assert.rejects(updater().publish("else/catalogue"), problem("folder"));
		git("remote", "set-url", "origin", "https://github.com/else/catalogue.git");
		await assert.rejects(updater().publish(REPO), problem("folder"));
		await assert.rejects(updater().publish("else/catalogue"), problem("not-checked"));
		git("remote", "set-url", "origin", `https://github.com/${REPO}.git`);
		git("remote", "set-url", "--push", "origin", "https://github.com/else/catalogue.git");
		await assert.rejects(updater().publish(REPO), problem("folder"));
		assert.deepEqual([branches(), branches("else/catalogue")], [["main"], ["main"]]);
	});

	it("says that GitHub failed, not the connection, where GitHub answers with an error", async () => {
		const failing: Run = async (program, args, options) =>
			args.includes("fetch")
				? {
						code: 128,
						stdout: Buffer.from(""),
						stderr: "fatal: unable to access 'https://github.com/a/b/': The requested URL returned error: 503",
					}
				: runProgram(program, args, options);
		await assert.rejects(updater({ repository: repositoryAt(folder, failing) }).update(REPO), problem("github"));
	});

	it("that fails leaves nothing that looks published", async () => {
		const hook = join(gitHub.at(REPO), "hooks", "pre-receive");
		mkdirSync(join(hook, ".."), { recursive: true });
		writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
		await assert.rejects(updater().publish(REPO), problem("git"));
		assert.equal((await updater().update(REPO)).published, 0);
		rmSync(hook);
		assert.equal(await updater().publish(REPO), true);
	});

	it("goes on when the owner of many entries has another name", async () => {
		await updater().publish(REPO);
		w.repos = [plugin("ben/one", { before: "ann/one" }), plugin("ben/two", { before: "ann/two" })];
		rmSync(folder.root, { recursive: true });
		for (const _run of ["the first by the new name", "one after it was not published"])
			assert.deepEqual([(await updater().update(REPO)).failures, ids()], [[], ["ben/one#", "ben/two#"]]);
	});

	it("tells the next run by which rules the page was made, also where it doesn't say", async () => {
		const { published } = repositoryAt(folder, runProgram);
		await updater().publish(REPO);
		assert.equal((await published())!.rules, RULES.version);
		const page = join(gitHub.place, "page");
		gitHub.git(gitHub.place, "clone", "--quiet", "--branch", "gh-pages", gitHub.at(REPO), page);
		gitHub.git(page, "rm", "--quiet", "data/rules.json");
		gitHub.git(page, "commit", "--quiet", "--message", "Change");
		gitHub.git(page, "push", "--quiet", "origin", "gh-pages");
		git("fetch", "--quiet", "origin");
		const { entries, rules } = (await published())!;
		assert.deepEqual([entries.length, rules], [2, 1]);
	});

	it("gives a new folder the published page back, with all descriptions", async () => {
		await updater().publish(REPO);
		const before = readFileSync(folder.site("data", "catalog.json"), "utf8");
		rmSync(folder.root, { recursive: true });
		const again = await updater({ askModel: null }).update(REPO);
		assert.deepEqual([again.failures, again.published, again.added], [[], 2, []]);
		assert.equal(readFileSync(folder.site("data", "catalog.json"), "utf8"), before);
		assert.ok(!existsSync(folder.site("data", "catalog.json.new")));
	});
});
