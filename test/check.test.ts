import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, it } from "node:test";
import { PAGE_DATA } from "../collect/build.ts";
import { check, type Expected } from "../collect/check.ts";
import { NO_CURATION } from "../collect/curation.ts";
import { NOT_LOADED, RULES } from "../collect/plugin-rules.ts";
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

/** What the check says where the public page has `more` beside today's entries. */
const failures = (more: CatalogEntry[] = [], expected: Partial<Expected> = {}) =>
	check(w.folder, {
		published: { entries: [...readable(), ...more], rules: RULES.version },
		names: {},
		curation: NO_CURATION,
		...expected,
	});
const readable = () => {
	try {
		return readCatalog(w);
	} catch {
		return [];
	}
};
const kinds = (more?: CatalogEntry[], expected?: Partial<Expected>) => failures(more, expected).map(({ kind }) => kind);
/** `count` entries like today's first one, each in a repository of its own unless said otherwise. */
const entries = (count: number, more: Partial<CatalogEntry> = {}): CatalogEntry[] =>
	Array.from({ length: count }, (_, at) => {
		const { repo = `ben/p${at}`, path = "", ...rest } = more;
		const own = { repo, path, id: `${repo}#${path}`, url: `https://github.com/${repo}`, install: null };
		return { ...readCatalog(w)[0]!, name: `ben.p${at}`, ...rest, ...own };
	});

function rewrite(change: (entries: CatalogEntry[]) => unknown): void {
	const entries = readCatalog(w);
	change(entries);
	writeFileSync(w.folder.site("data", "catalog.json"), JSON.stringify(entries));
	writeFileSync(w.folder.site("data.js"), `${PAGE_DATA}${JSON.stringify({ asOf: "", entries })};\n`);
}

describe("the check refuses a page", () => {
	it("that lost more than a tenth of its entries, unless a person allows it", () => {
		assert.deepEqual(kinds(entries(1)), []);
		assert.deepEqual(failures(entries(2)), [{ kind: "too many entries gone", about: "2 of 12: ben/p0#, ben/p1#" }]);
		assert.deepEqual(kinds(entries(2), { allowDrop: true }), []);
	});
	it("that lost as many entries as it won", () => {
		const published = { entries: [...readable().slice(0, 7), ...entries(3)], rules: RULES.version };
		assert.deepEqual(failures([], { published }), [
			{ kind: "too many entries gone", about: "3 of 10: ben/p0#, ben/p1#, ben/p2#" },
		]);
	});
	it("whose plugins came back as projects because their code wasn't found, and says so", async () => {
		const published = { entries: readable(), rules: RULES.version - 1 };
		for (const { files } of w.repos.slice(0, 6)) delete files["server.ts"];
		await updaterAt(w.folder.root, w.tools()).update("someone/catalogue");
		assert.equal(readable().filter(({ type }) => type === "project").length, 6);
		const lost = `6 with "${NOT_LOADED.facets}": ${Array.from({ length: 6 }, (_, at) => `ann/plugin-${at}#`).join(", ")}`;
		assert.deepEqual(failures([], { published }), [
			{ kind: "too many entries gone", about: `6 of 10, ${lost}` },
			{ kind: "too much of a category gone", about: `Fun & games, 6 of 10, ${lost}` },
		]);
	});
	it("that lost more than half of a category that had ten entries or more", () => {
		rewrite((all) => all.push(...entries(100, { category: "Other" })));
		const themes = (count: number) => entries(count, { repo: "cy/themes", category: "Themes & look" });
		const page = (lost: number, of: number) => {
			const all = themes(of).map((entry, at) => ({ ...entry, path: `t${at}`, id: `cy/themes#t${at}` }));
			rewrite((now) => now.splice(110, now.length, ...all.slice(lost)));
			return failures(all.slice(0, lost)).map(({ kind }) => kind);
		};
		assert.deepEqual(page(5, 10), []);
		assert.deepEqual(page(6, 10), ["too much of a category gone"]);
		assert.deepEqual(page(6, 9), []);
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

describe("the check doesn't take for lost", () => {
	const fine = (gone: CatalogEntry[], expected: Partial<Expected> = {}) =>
		assert.deepEqual(failures(gone, expected), []);

	it("a repository with another name now", () => {
		const gone = readable().map((entry) => ({
			...entry,
			id: entry.id.replace("ann/", "Ben/"),
			repo: entry.repo.replace("ann/", "Ben/"),
		}));
		const names = Object.fromEntries(gone.map(({ repo }) => [repo.toLowerCase(), repo.replace("Ben/", "ann/")]));
		fine(gone, { names });
		assert.deepEqual(kinds(gone), ["too many entries gone"]);
	});

	it("a plugin in another folder of its repository, nor a project that has plugins now", () => {
		const { repo, name } = readable()[0]!;
		fine([...entries(2, { repo, name, path: "old" }), ...entries(1, { repo, type: "project", path: "x" })]);
	});

	it("what a person removed or left out by hand", () => {
		const removed = entries(9, { repo: "ben/suite" });
		fine(removed, { curation: { ...NO_CURATION, removed: [{ repo: "Ben/Suite", why: "asked by the author" }] } });
		const notListed = { "ben/suite": "only a stub" };
		fine(removed, { curation: { ...NO_CURATION, repos: { ...NO_CURATION.repos, notListed } } });
	});

	it("what new rules leave out in the first run by them, but no other", () => {
		const gone = entries(5);
		const leftOut = (reason: string) =>
			writeFileSync(
				w.folder.site("data", "excluded.json"),
				JSON.stringify(gone.map(({ id, repo, path, name }) => ({ id, repo, path, name, reason }))),
			);
		const older = { published: { entries: [...readable(), ...gone], rules: RULES.version - 1 } };
		leftOut(`${NOT_LOADED.manifest} (title missing)`);
		fine(gone, older);
		assert.deepEqual(kinds(gone), ["too many entries gone"]);
		leftOut(NOT_LOADED.facets);
		assert.deepEqual(kinds(gone, older), ["too many entries gone"]);
	});
});
