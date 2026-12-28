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

const failures = (more: string[] = [], allowDrop = false) => {
	const published = [...readable().map(({ id }) => id), ...more];
	return check(w.folder, { published, curation: NO_CURATION, allowDrop });
};
const readable = () => {
	try {
		return readCatalog(w);
	} catch {
		return [];
	}
};
const kinds = (more?: string[], allowDrop?: boolean) => failures(more, allowDrop).map(({ kind }) => kind);

function rewrite(change: (entries: CatalogEntry[]) => unknown): void {
	const entries = readCatalog(w);
	change(entries);
	writeFileSync(w.folder.site("data", "catalog.json"), JSON.stringify(entries));
	writeFileSync(w.folder.site("data.js"), `${PAGE_DATA}${JSON.stringify({ asOf: "", entries })};\n`);
}

describe("the check refuses a page", () => {
	it("that lost more than a tenth of its entries, unless a person allows it", () => {
		assert.deepEqual(kinds(["ben/a#"]), []);
		assert.deepEqual(failures(["ben/a#", "ben/b#"]), [
			{ kind: "too many entries gone", about: "12 → 10, without ben/a#, ben/b#" },
		]);
		assert.deepEqual(kinds(["ben/a#", "ben/b#"], true), []);
	});
	it("with an entry without a category or summary", () => {
		rewrite((entries) => {
			Object.assign(entries[0]!, { category: "Fun" });
			Object.assign(entries[1]!, { summary: " " });
		});
		assert.deepEqual(kinds(), ["no category", "no summary"]);
	});
	it("with an install command nobody but this catalogue would write", () => {
		for (const install of [
			"pi-roam plugin install git:github.com/ann/plugin-0 && id",
			"pi-roam plugin install git:github.com/eve/other",
			"pi-roam plugin install npm:one two",
			"pi-roam plugin install npm:one@a/b",
			"pi-roam plugin install npm:one@1.0.0@2.0.0",
			"pi-roam plugin install git:github.com/ann/plugin-0@<ref>",
			"pi-roam plugin install git:github.com/ann/plugin-0@v1;id",
			"pi-roam plugin install git:github.com/ann/plugin-0@0123456789abcdef",
			"pi-roam plugin install git:github.com/ann/plugin-0@v1\nid",
			"pi-roam plugin install git:github.com/eve/other@v1",
			"git clone https://github.com/ann/plugin-0\ncd plugin-0\npi-roam plugin install ./a/../../b",
		]) {
			rewrite((entries) => Object.assign(entries[0]!, { install }));
			assert.deepEqual(kinds(), ["install command not plain"], install);
		}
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
		const part = "a1B2".repeat(9);
		for (const secret of [`ghp_${part}`, `eyJ${part}.eyJ${part}.${part}`, `https://ann:${part}@example.com`]) {
			rewrite((entries) => Object.assign(entries[0]!, { description: `Set TOKEN=${secret}` }));
			assert.deepEqual(new Set(kinds()), new Set(["possible secret"]));
			assert.ok(!JSON.stringify(failures()).includes(secret));
		}
	});
});
