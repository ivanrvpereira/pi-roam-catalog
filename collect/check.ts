import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { PAGE_DATA, PAGE_FILES } from "./build.ts";
import { CATEGORIES } from "./categories.ts";
import { type Curation, isEntryRemoved } from "./curation.ts";
import { FIRST_DAY } from "./discover.ts";
import { type Folder, readJson, write } from "./folder.ts";
import { secretsIn } from "./secrets.ts";
import type { CatalogEntry } from "./types.ts";

const DROP_MAX = 0.1;
/** GitHub Pages takes no site over 1 GB. */
const SITE_MAX_BYTES = 900 * 1024 * 1024;
const DATA_FILES = ["answers", "catalog", "excluded", "pictures", "repos"].map((name) => `data/${name}.json`);
const PLAIN_FILES = new Set([...PAGE_FILES, ...DATA_FILES, "data.js", ".nojekyll"]);
const TEXT = /\.(html|css|js|json|svg)$/;
/** The only hosts the page's policy lets a picture come from. */
const PICTURE_HOSTS = /^https:\/\/(github\.com|(raw|media|user-images)\.githubusercontent\.com|[\w-]+\.github\.io)\//;

export type Failure = { readonly kind: string; readonly about: string };
export type Checked = { readonly failures: Failure[]; readonly entries: number; readonly bytes: number };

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

/**
 * Looks at the built page before anyone can publish it, and notes the content that passed. `published`: how many
 * entries the public page has now, `null` before the first time. `allowDrop`: a person has looked at a large drop.
 */
export function check(
	folder: Folder,
	{ published, curation, allowDrop = false }: { published: number | null; curation: Curation; allowDrop?: boolean },
): Checked {
	const failures: Failure[] = [];
	const fail = (kind: string, about = "") => failures.push({ kind, about });
	const passed = folder.work("checked.json");
	rmSync(passed, { force: true });

	const files = siteFiles(folder);
	const present = new Set(files);
	for (const file of PLAIN_FILES) if (!present.has(file)) fail("file missing", file);

	const entries = entriesIn(folder, fail);
	if (entries.length === 0) fail("no entries");
	if (published !== null && !allowDrop && entries.length < published * (1 - DROP_MAX))
		fail("too many entries gone", `${published} → ${entries.length}`);

	const referenced = new Set<string>();
	const seen = new Set<string>();
	for (const entry of entries) {
		const about = typeof entry.id === "string" ? entry.id : "an entry without an id";
		if (seen.has(about)) fail("id used twice", about);
		seen.add(about);
		for (const problem of problemsOf(entry)) fail(problem, about);
		if (isEntryRemoved(curation, String(entry.repo), String(entry.path))) fail("removed entry is back", about);
		const shown = Array.isArray(entry.images) ? entry.images : [];
		for (const picture of [...shown.map((each) => ("file" in each ? each.file : each.url)), entry.thumb]) {
			if (picture === null || picture === undefined) continue;
			if (/^(images|thumbs)\/[^/\\]+$/.test(picture)) {
				referenced.add(picture);
				if (!present.has(picture) || statSync(folder.site(picture)).size === 0) fail("picture missing", about);
			} else if (!PICTURE_HOSTS.test(picture)) fail("picture from another host", about);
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
	return { failures, entries: entries.length, bytes };
}

export const isChecked = (folder: Folder): boolean =>
	readJson<{ digest: string } | null>(folder.work("checked.json"), null)?.digest === digestOf(folder);

function entriesIn(folder: Folder, fail: (kind: string, about?: string) => void): Partial<CatalogEntry>[] {
	try {
		const entries: unknown = JSON.parse(readFileSync(folder.site("data", "catalog.json"), "utf8"));
		const page = readFileSync(folder.site("data.js"), "utf8");
		const shown = JSON.parse(page.slice(PAGE_DATA.length).replace(/;\s*$/, "")).entries;
		if (!page.startsWith(PAGE_DATA) || JSON.stringify(shown) !== JSON.stringify(entries))
			fail("page shows other data");
		if (Array.isArray(entries)) return entries;
	} catch {
		// The error would quote the data.
	}
	fail("data not valid");
	return [];
}

function problemsOf(entry: Partial<CatalogEntry>): string[] {
	const problems: string[] = [];
	const { id, type, repo, url, title, createdAt, pushedAt, stars, category, summary, tags, images } = entry;
	const isDate = (value: unknown) => typeof value === "string" && !Number.isNaN(Date.parse(value));
	const valid =
		typeof id === "string" &&
		(type === "plugin" || type === "project") &&
		/^[\w.-]+\/[\w.-]+$/.test(repo ?? "") &&
		(url === `https://github.com/${repo}` || url?.startsWith(`https://github.com/${repo}/tree/`)) &&
		typeof title === "string" &&
		title !== "" &&
		isDate(createdAt) &&
		isDate(pushedAt) &&
		Number.isInteger(stars) &&
		Array.isArray(tags) &&
		Array.isArray(images);
	if (!valid) problems.push("entry not valid");
	if ((createdAt ?? "") < FIRST_DAY) problems.push("repository too old");
	if (!(CATEGORIES as readonly (string | undefined)[]).includes(category)) problems.push("no category");
	if (typeof summary !== "string" || summary.trim() === "") problems.push("no summary");
	return problems;
}
