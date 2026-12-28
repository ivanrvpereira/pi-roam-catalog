import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { PAGE_DATA, PAGE_FILES } from "./build.ts";
import { type Curation, isLeftOutByHand } from "./curation.ts";
import { entryProblems, isPictureFile } from "./entry-problems.ts";
import { type Folder, readJson, write } from "./folder.ts";
import { RULES } from "./plugin-rules.ts";
import { secretsIn } from "./secrets.ts";
import type { CatalogEntry, Excluded } from "./types.ts";

const LOST_MAX = 0.1;
const LOST_NAMED = 50;
/** Of a category with so many entries, no more than half may go. */
const CATEGORY_SIZE = 10;
/** GitHub Pages takes no site over 1 GB. */
const SITE_MAX_BYTES = 900 * 1024 * 1024;
const DATA_FILES = ["answers", "catalog", "excluded", "pictures", "repos", "rules"].map((name) => `data/${name}.json`);
const PLAIN_FILES = new Set([...PAGE_FILES, ...DATA_FILES, "data.js", ".nojekyll"]);
const TEXT = /\.(html|css|js|json|svg)$/;
export type Failure = { readonly kind: string; readonly about: string };

export function siteFiles(folder: Folder): string[] {
	if (!existsSync(folder.site())) return [];
	return readdirSync(folder.site(), { recursive: true, withFileTypes: true })
		.filter((entry) => !entry.isDirectory())
		.map((entry) => relative(folder.site(), join(entry.parentPath, entry.name)).split(sep).join("/"))
		.sort();
}

/** One value for exactly this content of the page. */
export function digestOf(folder: Folder): string {
	const digest = createHash("sha256");
	for (const file of siteFiles(folder)) {
		const content = readFileSync(folder.site(file));
		digest.update(`${file}\0${content.length}\0`).update(content);
	}
	return digest.digest("hex");
}

/** The public page: its entries, and the version of the rules they were chosen by. */
export type Published = { readonly entries: readonly CatalogEntry[]; readonly rules: number };

export type Expected = {
	readonly published: Published;
	/** The present names of repositories that had another one, by that in lower case. */
	readonly names: Readonly<Record<string, string>>;
	readonly curation: Curation;
	/** A person has looked at a large drop. */
	readonly allowDrop?: boolean;
};

/** Looks at the built page before anyone can publish it, and notes the content that passed. */
export function check(folder: Folder, { published, names, curation, allowDrop = false }: Expected): Failure[] {
	const failures: Failure[] = [];
	const fail = (kind: string, about = "") => failures.push({ kind, about });
	const passed = folder.work("checked.json");
	rmSync(passed, { force: true });

	const files = siteFiles(folder);
	const present = new Set(files);
	for (const file of PLAIN_FILES) if (!present.has(file)) fail("file missing", file);

	const entries = entriesIn(folder, fail);
	if (entries.length === 0) fail("no entries");
	if (!allowDrop) {
		const excluded = readJson<Excluded[]>(folder.site("data", "excluded.json"), []);
		const lost = lostFrom(published, entries, { names, curation, excluded });
		if (lost.length > published.entries.length * LOST_MAX)
			fail("too many entries gone", lossOf(lost, published.entries.length));
		const lostOf = Map.groupBy(lost, ({ entry }) => entry.category);
		for (const [category, before] of Map.groupBy(published.entries, (entry) => entry.category)) {
			const gone = lostOf.get(category) ?? [];
			if (before.length >= CATEGORY_SIZE && gone.length > before.length / 2)
				fail("too much of a category gone", `${category}, ${lossOf(gone, before.length)}`);
		}
	}

	const referenced = new Set<string>();
	const seen = new Set<string>();
	for (const entry of entries) {
		const about = typeof entry.id === "string" ? entry.id : "an entry without an id";
		if (seen.has(about)) fail("id used twice", about);
		seen.add(about);
		for (const problem of entryProblems(entry, curation)) fail(problem, about);
		const shown = Array.isArray(entry.images) ? entry.images : [];
		for (const picture of [...shown.map((each) => ("file" in each ? each.file : null)), entry.thumb]) {
			if (typeof picture !== "string" || !isPictureFile(picture)) continue;
			referenced.add(picture);
			if (!present.has(picture) || statSync(folder.site(picture)).size === 0) fail("picture missing", about);
		}
	}

	let bytes = 0;
	for (const file of files) {
		if (!PLAIN_FILES.has(file) && !referenced.has(file)) fail("file that doesn't belong to the page", file);
		bytes += statSync(folder.site(file)).size;
		if (TEXT.test(file))
			for (const kind of secretsIn(readFileSync(folder.site(file), "utf8")))
				fail("possible secret", `${kind} in ${file}`);
	}
	if (bytes > SITE_MAX_BYTES) fail("page too large", `${Math.round(bytes / 1024 / 1024)} MB`);

	if (failures.length === 0) write(passed, JSON.stringify({ digest: digestOf(folder) }));
	return failures;
}

type Lost = {
	readonly entry: CatalogEntry;
	/** Why the rules leave it out, where they do. */
	readonly reason?: string;
};

/** How many are gone, for which reasons, and which. */
function lossOf(lost: readonly Lost[], before: number): string {
	const reasons = [...Map.groupBy(lost, ({ reason }) => reason)]
		.flatMap(([reason, { length }]) => (reason === undefined ? [] : [{ reason, length }]))
		.sort((a, b) => b.length - a.length)
		.map(({ reason, length }) => `, ${length} with "${reason}"`);
	const names = lost.slice(0, LOST_NAMED).map(({ entry }) => entry.id);
	const more = lost.length > LOST_NAMED ? ` and ${lost.length - LOST_NAMED} more` : "";
	return `${lost.length} of ${before}${reasons.join("")}: ${names.join(", ")}${more}`;
}

/**
 * The published entries that are gone without anyone having wanted it. A plugin is known by its folder or its name in
 * its repository, a project by its repository, and a repository also by the name it has now. A repository listed as a
 * project doesn't stand for a plugin it had.
 */
function lostFrom(
	{ entries, rules }: Published,
	now: readonly Partial<CatalogEntry>[],
	{ names, curation, excluded }: Pick<Expected, "names" | "curation"> & { readonly excluded: readonly Excluded[] },
): Lost[] {
	const keysOf = (repo: string, { path, name, type }: Partial<CatalogEntry>): string[] =>
		type === "project" ? [repo] : [`${repo}#${path}`, `${repo}@${name}`];
	const there = new Set(
		now.flatMap((entry) => {
			const repo = String(entry.repo).toLowerCase();
			return [repo, ...keysOf(repo, entry)];
		}),
	);
	const reasons = new Map(excluded.map(({ repo, path, reason }) => [`${repo.toLowerCase()}#${path}`, reason]));
	const isByNewRules = (reason: string | undefined) =>
		rules < RULES.version && RULES.lookedAt.some((each) => reason?.startsWith(each));
	return entries.flatMap((entry): Lost[] => {
		const repo = names[entry.repo.toLowerCase()] ?? entry.repo;
		if (isLeftOutByHand(curation, entry) || isLeftOutByHand(curation, { ...entry, repo })) return [];
		const keys = keysOf(repo.toLowerCase(), entry);
		const reason = keys.map((key) => reasons.get(key)).find((each) => each !== undefined);
		if (keys.some((key) => there.has(key)) || isByNewRules(reason)) return [];
		return [{ entry, ...(reason === undefined ? {} : { reason }) }];
	});
}

export const isChecked = (folder: Folder): boolean =>
	readJson<{ digest: string } | null>(folder.work("checked.json"), null)?.digest === digestOf(folder);

function entriesIn(folder: Folder, fail: (kind: string, about?: string) => void): Partial<CatalogEntry>[] {
	try {
		const entries: unknown = JSON.parse(readFileSync(folder.site("data", "catalog.json"), "utf8"));
		const page = readFileSync(folder.site("data.js"), "utf8");
		const shown = JSON.parse(page.slice(PAGE_DATA.length, page.lastIndexOf(";"))).entries;
		if (!page.startsWith(PAGE_DATA) || JSON.stringify(shown) !== JSON.stringify(entries))
			fail("page shows other data");
		if (Array.isArray(entries)) return entries;
	} catch {
		// The error would quote the data.
	}
	fail("data not valid");
	return [];
}
