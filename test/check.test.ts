import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, it } from "node:test";
import { PAGE_DATA } from "../collect/build.ts";
import { check } from "../collect/check.ts";
import { NO_CURATION } from "../collect/curation.ts";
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
