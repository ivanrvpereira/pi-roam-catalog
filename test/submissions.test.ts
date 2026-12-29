import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { NEW_LINES_MAX, problemsIn } from "../collect/check-submissions.ts";
import { NO_CURATION, readCuration } from "../collect/curation.ts";
import { write } from "../collect/folder.ts";
import { Problem } from "../collect/problem.ts";
import { submissionsIn } from "../collect/submissions.ts";
import type { Excluded } from "../collect/types.ts";
import { updaterAt } from "../collect/update.ts";
import { curate, inFolder, plugin, type Repo, readCatalog, suite, type World, world } from "./world.ts";

let w: World;
afterEach(() => w.close());

const OLD = { createdAt: "2025-01-01T00:00:00Z", description: "Tools" };
const submit = (...lines: string[]) => writeFileSync(join(w.folder.root, "submissions.txt"), lines.join("\n"));
const update = () => updaterAt(w.folder.root, w.tools()).update("someone/catalogue");
const ids = () => readCatalog(w).map(({ id }) => id);
const reasons = () =>
	(JSON.parse(readFileSync(w.folder.site("data", "excluded.json"), "utf8")) as Excluded[]).map(
		({ id, reason }) => `${id}: ${reason}`,
	);
/** A world where no search finds anything. */
const unfound = (...repos: Repo[]) => {
	w = world(...repos);
	const { tools } = w;
	w.tools = (ask) => {
		const made = tools(ask);
		return { ...made, gitHub: { ...made.gitHub, searchRepos: async () => ({ total: 0, repos: [], next: null }) } };
	};
};

describe("a submitted repository", () => {
	it("is listed without being found, in any spelling, with comments beside it", async () => {
		unfound(plugin("ann/one"), plugin("ann/two"));
		submit("# Suggested", "", "Ann/One # by Ben\r", "ann/one");
		assert.deepEqual([(await update()).failures, ids()], [[], ["ann/one#"]]);
	});

	it("made before Pi Roam is listed with its plugins alone, and stays without its line", async () => {
		unfound(
			plugin("ann/new"),
			suite("ann/old", { ...inFolder("one", "ann.one"), "bad/plugin.json": "{}" }, OLD),
			suite("ann/tools", { "README.md": "# Tools for Pi Roam" }, OLD),
		);
		curate(w, "repos.json", { alsoProjects: ["ann/old"] });
		submit("ann/new", "ann/old", "ann/tools");
		assert.deepEqual([(await update()).failures, ids()], [[], ["ann/new#", "ann/old#one"]]);
		assert.deepEqual(reasons(), [
			"ann/old#bad: Pi Roam refuses its plugin.json (name missing)",
			"ann/tools#: older than Pi Roam and without a plugin for it",
		]);
		w.repos[1] = { ...w.repos[1]!, repo: "ann/renamed", before: "ann/old" };
		assert.deepEqual([(await update()).failures, ids()], [[], ["ann/new#", "ann/renamed#one"]]);
		submit("ann/new");
		assert.deepEqual([(await update()).failures, ids()], [[], ["ann/new#", "ann/renamed#one"]]);
	});

	it("keeps to all other rules", async () => {
		unfound(
			plugin("ann/kept"),
			plugin("ann/removed"),
			plugin("ann/private", { isPrivate: true }),
			plugin("ann/fork", { parent: { repo: "ben/one", branch: "main" } }),
			plugin("ann/tools", { files: { "plugin.json": '{"name":"tools"}' }, ...OLD }),
		);
		curate(w, "removed.json", [{ repo: "ann/removed", why: "asked by the author" }]);
		submit("ann/kept", "ann/removed", "ann/private", "ann/fork", "ann/tools");
		const { failures, notes } = await update();
		assert.deepEqual([failures, ids()], [[], ["ann/kept#"]]);
		assert.deepEqual(notes, [{ kind: "submission left out", about: "ann/private: no public repository" }]);
	});

	it("in a line that holds something else is noted by its number, and the rest goes on", async () => {
		unfound(plugin("ann/one"));
		const bad = [
			"https://github.com/ann/two",
			"ann",
			"ann/one two",
			"ann/..",
			"-ann/x",
			"$(id)/x",
			`ann/ghp_${"a1B2".repeat(9)}`,
		];
		submit(...bad, "ann/one");
		const { failures, notes } = await update();
		assert.deepEqual([failures, ids()], [[], ["ann/one#"]]);
		assert.deepEqual(
			notes.map(({ about }) => about),
			bad.map((_, at) => `line ${at + 1}: no owner/name`),
		);
	});
});

describe("a list of submissions that is no regular file", () => {
	const list = () => join(w.folder.root, "submissions.txt");
	const broken: Record<string, () => void> = {
		"is missing": () => {},
		"is a link to a list": () => {
			writeFileSync(join(w.folder.root, "others.txt"), "ann/one");
			symlinkSync("others.txt", list());
		},
		"is a link to nothing": () => symlinkSync("nowhere.txt", list()),
		"is a folder": () => mkdirSync(list()),
	};
	for (const [what, breakIt] of Object.entries(broken))
		it(`${what}: the run fails, and the page stays`, async () => {
			unfound(plugin("ann/one"));
			submit("ann/one");
			await update();
			rmSync(list());
			breakIt();
			await assert.rejects(update(), (error) => error instanceof Problem && error.kind === "submissions");
			assert.deepEqual(ids(), ["ann/one#"]);
		});
});

describe("a proposed list", () => {
	const problems = async (proposed: string, listed: string[] = []) => {
		const curation = readCuration(w.folder);
		const { gitHub } = w.tools();
		const found = await problemsIn(submissionsIn(proposed), { gitHub, curation, listed });
		return found.map(({ line, problem }) => `${line}: ${problem}`);
	};
	beforeEach(() => {
		w = world(
			plugin("ann/one"),
			suite("ann/old", inFolder("one", "ann.one"), OLD),
			suite("ann/tools", { "README.md": "# Tools" }),
			plugin("ann/refused", { files: { "plugin.json": "{}" } }),
			plugin("ann/private", { isPrivate: true }),
			plugin("ann/renamed", { before: "ann/before" }),
		);
		submit("ann/accepted");
	});

	it("is fine with new lines for repositories that hold a plugin, whatever their age", async () => {
		assert.deepEqual(await problems("# Tools\nann/accepted\nann/one\nann/old\n"), []);
		assert.deepEqual(w.factsAsked, ["ann/one", "ann/old"]);
	});

	it("is refused with the line and the reason", async () => {
		curate(w, "removed.json", [{ repo: "ann/before", why: "asked by the author" }]);
		const lines = [
			"ann one",
			"ann/nothing",
			"ann/private",
			"ann/tools",
			"ann/refused",
			"ann/renamed",
			"Ann/One",
			"ann/old",
			"ANN/old",
		];
		assert.deepEqual(await problems(lines.join("\n"), ["ann/one"]), [
			"1: not one owner/name",
			"2: no public repository on GitHub",
			"3: no public repository on GitHub",
			"4: no plugin to list",
			"5: no plugin to list: Pi Roam refuses its plugin.json (name missing)",
			"6: removed from the catalogue",
			"7: listed already",
			"9: in the list already",
		]);
	});

	it("is refused, not passed, where GitHub gives no answer", async () => {
		w.failing.add("facts ann/one").add("tree ann/old");
		assert.deepEqual(await problems("ann/one\nann/old"), [
			"1: GitHub gave no answer, run this check again",
			"2: its files couldn't be read, run this check again",
		]);
	});

	it("is refused as a whole with too many new lines, before GitHub is asked", async () => {
		const many = Array.from({ length: NEW_LINES_MAX + 1 }, (_, at) => `ann/p${at}`).join("\n");
		assert.deepEqual(await problems(many), [`${NEW_LINES_MAX + 1}: more than ${NEW_LINES_MAX} new lines at once`]);
		assert.deepEqual(w.factsAsked, []);
	});
});

describe("the command that checks a proposed list in a pull request", () => {
	const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));
	let place: string;
	beforeEach(() => {
		w = world();
		place = mkdtempSync(join(tmpdir(), "catalog-submissions-"));
		symlinkSync(at("fake-gh.mjs"), join(place, "gh"));
		const repos = Object.fromEntries([plugin("ann/one"), plugin("ann/two")].map((repo) => [repo.repo, repo]));
		writeFileSync(join(place, "github.json"), JSON.stringify({ repos, pages: [{ repo: "ann/two" }] }));
	});
	afterEach(() => rmSync(place, { recursive: true, force: true }));
	const proposed = () => join(place, "proposed.txt");
	const run = (): Promise<{ readonly code: number; readonly said: string }> => {
		const args = ["submissions", "--repo", "someone/catalogue", "--folder", w.folder.root];
		const env = {
			...process.env,
			PATH: `${place}${delimiter}${process.env.PATH}`,
			FAKE_GITHUB: join(place, "github.json"),
			FAKE_GITHUB_CALLS: join(place, "calls"),
			GITHUB_ACTIONS: "true",
		};
		return new Promise((resolve) =>
			execFile(
				process.execPath,
				[at("../collect/cli.ts"), ...args, "--proposed", proposed()],
				{ env, timeout: 30_000 },
				(error, said) => resolve({ code: Number(error?.code ?? 0), said }),
			),
		);
	};

	it("refuses one that is no regular file, also where the file it leads to is fine", async () => {
		assert.equal((await run()).code, 1);
		write(join(place, "fine.txt"), "ann/one\n");
		symlinkSync("fine.txt", proposed());
		assert.deepEqual(await run(), { code: 1, said: "" });
	});

	it("passes a fine one, and marks the lines of another", async () => {
		write(proposed(), "ann/one\n");
		assert.deepEqual(await run(), { code: 0, said: "fine, but nobody looked for copies of listed plugins\n" });
		write(proposed(), "ann/one\nann/two\n::warning::x\n");
		assert.deepEqual(await run(), {
			code: 1,
			said: "::error file=submissions.txt,line=2::listed already\n::error file=submissions.txt,line=3::not one owner/name\n",
		});
	});

	it("names the repositories a list no longer has, whatever else is wrong with it", async () => {
		submit("ann/two", "ann/kept", "ann/gone # by Ben");
		write(proposed(), "Ann/Kept\n");
		const gone = ["ann/two", "ann/gone"].map(
			(repo) => `::notice file=submissions.txt::no longer in the list: ${repo}\n`,
		);
		assert.deepEqual(await run(), {
			code: 0,
			said: `${gone.join("")}fine, but nobody looked for copies of listed plugins\n`,
		});
		write(proposed(), "ann/kept\nann\n");
		const { code, said } = await run();
		assert.deepEqual([code, said.startsWith(gone.join(""))], [1, true]);
	});
});

it("the catalogue's own list of submissions has no bad line", () => {
	w = world();
	const { badLines } = submissionsIn(readFileSync(new URL("../submissions.txt", import.meta.url), "utf8"));
	assert.deepEqual([badLines, NO_CURATION.submitted.repos], [[], []]);
});
