import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { PAGE_DATA } from "../collect/build.ts";
import { check } from "../collect/check.ts";
import { NO_CURATION } from "../collect/curation.ts";
import { Problem } from "../collect/problem.ts";
import { repositoryAt } from "../collect/publish.ts";
import { runProgram } from "../collect/run.ts";
import type { CatalogEntry } from "../collect/types.ts";
import { updaterAt } from "../collect/update.ts";
import { plugin, readCatalog, type World, world } from "./world.ts";

let w: World;
beforeEach(async () => {
	const names = Array.from({ length: 10 }, (_, at) => `ann/plugin-${at}`);
	w = world(...names.map((name) => plugin(name, { files: { "docs/screenshot.png": name } })));
	const { failures } = await updaterAt(w.folder.root, w.tools()).update("someone/catalogue");
	assert.deepEqual(failures, []);
});
afterEach(() => w.close());

const kinds = (published: number | null = null, allowDrop = false) =>
	check(w.folder, { published, curation: NO_CURATION, allowDrop }).failures.map(({ kind }) => kind);

function rewrite(change: (entries: CatalogEntry[]) => unknown): void {
	const entries = readCatalog(w);
	change(entries);
	writeFileSync(w.folder.site("data", "catalog.json"), JSON.stringify(entries));
	writeFileSync(w.folder.site("data.js"), `${PAGE_DATA}${JSON.stringify({ asOf: "", entries })};\n`);
}

describe("the check refuses a page", () => {
	it("that lost more than a tenth of its entries, unless a person allows it", () => {
		assert.deepEqual(kinds(11), []);
		assert.deepEqual(kinds(12), ["too many entries gone"]);
		assert.deepEqual(kinds(12, true), []);
	});
	it("with an entry without a category or summary", () => {
		rewrite((entries) => {
			Object.assign(entries[0]!, { category: "Fun" });
			Object.assign(entries[1]!, { summary: " " });
		});
		assert.deepEqual(kinds(), ["no category", "no summary"]);
	});
	it("whose picture is missing", () => {
		rmSync(w.folder.site(readCatalog(w)[0]!.thumb!));
		assert.deepEqual(kinds(), ["picture missing"]);
	});
	it("whose data can't be read", () => {
		writeFileSync(w.folder.site("data", "catalog.json"), "[{");
		assert.ok(kinds().includes("data not valid"));
	});
	it("that holds a file nobody expects", () => {
		writeFileSync(w.folder.site("notes.txt"), "mine");
		assert.deepEqual(kinds(), ["file that doesn't belong to the page"]);
	});
	it("with something that looks like a secret, without repeating it", () => {
		const secret = `ghp_${"a1B2".repeat(9)}`;
		rewrite((entries) => Object.assign(entries[0]!, { description: `Set TOKEN=${secret}` }));
		const { failures } = check(w.folder, { published: null, curation: NO_CURATION });
		assert.deepEqual(new Set(failures.map(({ kind }) => kind)), new Set(["possible secret"]));
		assert.ok(!JSON.stringify(failures).includes(secret));
	});
});

describe("publishing", () => {
	let place: string;
	let online: string;
	const git = (folder: string, ...args: string[]) =>
		execFileSync("git", ["-C", folder, ...args], { encoding: "utf8" }).trim();
	beforeEach(() => {
		place = mkdtempSync(join(tmpdir(), "catalog-online-"));
		online = join(place, "someone", "catalogue.git");
		execFileSync("git", ["init", "--quiet", "--bare", online]);
		git(w.folder.root, "init", "--quiet", "--initial-branch", "main");
		git(w.folder.root, "remote", "add", "origin", online);
	});
	afterEach(() => rmSync(place, { recursive: true, force: true }));
	const repository = () => repositoryAt(w.folder, runProgram);
	const refused = (error: unknown) => error instanceof Problem && error.kind === "not-checked";

	it("refuses a page that changed after its check, or failed it", async () => {
		writeFileSync(w.folder.site("app.js"), "changed()");
		await assert.rejects(repository().publish({ push: true }), refused);
		rewrite((entries) => Object.assign(entries[0]!, { summary: "" }));
		assert.notDeepEqual(kinds(), []);
		await assert.rejects(repository().publish({ push: true }), refused);
		assert.equal(git(online, "for-each-ref"), "");
	});

	it("puts exactly the checked files online, as the branch's only commit", async () => {
		assert.equal(await repository().publish({ push: true }), true);
		assert.equal(await repository().publish({ push: true }), false);
		const gone = readCatalog(w)[0]!.thumb!;
		writeFileSync(w.folder.site("app.js"), "new()");
		assert.deepEqual(kinds(), []);
		assert.equal(await repository().publish({ push: true }), true);
		assert.equal(git(online, "rev-list", "--count", "gh-pages"), "1");
		assert.equal(git(online, "show", "gh-pages:app.js"), "new()");
		assert.ok(git(online, "ls-tree", "-r", "--name-only", "gh-pages").split("\n").includes(gone));
		assert.equal((await repository().published())?.length, 10);
	});

	it("gives an empty folder the published page back", async () => {
		await repository().publish({ push: true });
		const before = readFileSync(w.folder.site("data.js"), "utf8");
		rmSync(w.folder.site(), { recursive: true });
		await repository().restore();
		assert.equal(readFileSync(w.folder.site("data.js"), "utf8"), before);
		assert.deepEqual(kinds(10), []);
	});
});
