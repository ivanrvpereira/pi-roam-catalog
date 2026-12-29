import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Curation } from "./curation.ts";
import { entryProblems, isPictureAddress, isPictureFile } from "./entry-problems.ts";
import { featuredOf } from "./featured.ts";
import { type Folder, pooled, write, writeList } from "./folder.ts";
import { RULES } from "./plugin-rules.ts";
import { type Note, reasonOf } from "./problem.ts";
import { secretsIn } from "./secrets.ts";
import type { CatalogEntry, Picture, PicturedEntry, StoredAnswer } from "./types.ts";
import type { Pictures } from "./webp.ts";

export const PAGE_FILES = ["index.html", "style.css", "rank.js", "app.js", "favicon.svg", "pi-logo.svg", "social.png"];
export const PAGE_DATA = "window.CATALOG = ";

const INVISIBLE = /[\p{Cc}\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/gu;
const VISIBLE = /[\p{L}\p{N}\p{P}\p{S}]/u;
const clean = (words: string): string =>
	VISIBLE.test(words) ? words.replace(/\s+/g, " ").replace(INVISIBLE, "").trim() : "";
const cleanOrNull = (words: string | null): string | null => (words === null ? null : clean(words) || null);

export type Building = {
	/** Entries that stay as the page has them. */
	readonly kept: readonly CatalogEntry[];
	readonly curation: Curation;
	readonly pictures: Pictures;
	readonly asOf: string;
	readonly note: Note;
	readonly signal: AbortSignal | undefined;
};

/**
 * Writes the page: its files, its data, and a small picture for each card. Entries without an answer wait. One that the
 * checks would refuse the page for is left out.
 */
export async function build(
	folder: Folder,
	entries: readonly PicturedEntry[],
	answers: Readonly<Record<string, StoredAnswer>>,
	{ kept, curation, pictures, asOf, note, signal }: Building,
): Promise<void> {
	mkdirSync(folder.site(), { recursive: true });
	for (const file of PAGE_FILES) copyFileSync(join(folder.root, "page", file), folder.site(file));
	write(folder.site(".nojekyll"), "");
	write(folder.site("data", "rules.json"), `${JSON.stringify({ version: RULES.version })}\n`);

	const isShown = (address: string) =>
		isPictureFile(address) ? existsSync(folder.site(address)) : isPictureAddress(address);
	const buildOne = async (entry: PicturedEntry): Promise<CatalogEntry> => {
		const images = entry.images.filter((image) => isShown("file" in image ? image.file : image.url));
		const [first] = images;
		const { category, summary, tags } = answers[entry.id]!;
		const name = clean(entry.name) || entry.repo.split("/")[1]!;
		return {
			id: entry.id,
			type: entry.type,
			repo: entry.repo,
			path: clean(entry.path),
			url: entry.url,
			name,
			title: clean(entry.title) || name,
			author: clean(entry.author),
			description: clean(entry.description),
			stars: entry.stars,
			createdAt: entry.createdAt,
			pushedAt: entry.pushedAt,
			archived: entry.archived,
			license: cleanOrNull(entry.license),
			version: cleanOrNull(entry.version),
			piVersion: cleanOrNull(entry.piVersion),
			install: entry.install,
			category,
			summary,
			tags,
			images: images.map((image) => ({ ...image, alt: clean(image.alt) })),
			thumb: first === undefined ? null : await thumbOf(folder, first, pictures),
		};
	};
	const answered = entries.filter(({ id }) => answers[id] !== undefined);
	const built = await pooled(answered, 6, async (entry): Promise<CatalogEntry[]> => {
		try {
			return [await buildOne(entry)];
		} catch (error) {
			note("entry left out", `${entry.id}: ${reasonOf(error, signal)}`);
			return [];
		}
	});
	const ids = new Set<string>();
	const shown = [...built.flat(), ...kept].filter((entry) => {
		const problems = [
			...entryProblems(entry, curation),
			...secretsIn(JSON.stringify(entry)).map((kind) => `possible secret (${kind})`),
			...(ids.has(entry.id) ? ["id used twice"] : []),
		];
		ids.add(entry.id);
		if (problems.length > 0) note("entry left out", `${entry.id}: ${problems.join(", ")}`);
		return problems.length === 0;
	});
	shown.sort((a, b) => (a.id < b.id ? -1 : 1));

	const used = new Set(shown.map(({ thumb }) => thumb));
	if (existsSync(folder.site("thumbs")))
		for (const name of readdirSync(folder.site("thumbs")))
			if (!used.has(`thumbs/${name}`)) rmSync(folder.site("thumbs", name));
	const images = new Set(shown.flatMap((entry) => entry.images.map((image) => ("file" in image ? image.file : ""))));
	if (existsSync(folder.site("images")))
		for (const name of readdirSync(folder.site("images")))
			if (!images.has(`images/${name}`)) rmSync(folder.site("images", name));
	writeList(folder.site("data", "catalog.json"), shown);
	const featured = featuredOf(curation, shown, note);
	write(folder.site("data.js"), `${PAGE_DATA}${JSON.stringify({ asOf, featured, entries: shown })};\n`);
}

async function thumbOf(folder: Folder, picture: Picture, pictures: Pictures): Promise<string | null> {
	if ("url" in picture) return picture.url;
	const thumb = picture.file.replace(/^images\//, "thumbs/");
	if (existsSync(folder.site(thumb))) return thumb;
	const made = await pictures.thumb(readFileSync(folder.site(picture.file)));
	if (made === null) return picture.file;
	write(folder.site(thumb), made);
	return thumb;
}
