import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { type Folder, pooled, write, writeList } from "./folder.ts";
import type { CatalogEntry, Picture, PicturedEntry, StoredAnswer } from "./types.ts";
import type { Pictures } from "./webp.ts";

export const PAGE_FILES = ["index.html", "style.css", "app.js", "favicon.svg"];
export const PAGE_DATA = "window.CATALOG = ";

const INVISIBLE = /[\p{Cc}\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/gu;
const clean = (words: string): string => words.replace(/\s+/g, " ").replace(INVISIBLE, "").trim();
const cleanOrNull = (words: string | null): string | null => (words === null ? null : clean(words) || null);
const cleanLines = (words: string | null): string | null =>
	words === null ? null : words.split(/\r?\n/).map(clean).filter(Boolean).join("\n") || null;

/** Writes the page: its files, its data, and a small picture for each card. Entries without an answer wait. */
export async function build(
	folder: Folder,
	entries: readonly PicturedEntry[],
	answers: Readonly<Record<string, StoredAnswer>>,
	pictures: Pictures,
	asOf: string,
): Promise<{ readonly entries: CatalogEntry[]; readonly waiting: string[] }> {
	mkdirSync(folder.site(), { recursive: true });
	for (const file of PAGE_FILES) copyFileSync(join(folder.root, "page", file), folder.site(file));
	write(folder.site(".nojekyll"), "");

	const answered = entries.filter(({ id }) => answers[id] !== undefined);
	const built = await pooled(answered, 6, async (entry): Promise<CatalogEntry> => {
		const [first] = entry.images;
		const { category, summary, tags } = answers[entry.id]!;
		return {
			id: entry.id,
			type: entry.type,
			repo: entry.repo,
			path: clean(entry.path),
			url: entry.url,
			name: clean(entry.name),
			title: clean(entry.title) || clean(entry.name),
			author: clean(entry.author),
			description: clean(entry.description),
			stars: entry.stars,
			createdAt: entry.createdAt,
			pushedAt: entry.pushedAt,
			archived: entry.archived,
			license: cleanOrNull(entry.license),
			version: cleanOrNull(entry.version),
			piVersion: cleanOrNull(entry.piVersion),
			install: cleanLines(entry.install),
			category,
			summary,
			tags,
			images: entry.images.map((image) => ({ ...image, alt: clean(image.alt) })),
			thumb: first === undefined ? null : await thumbOf(folder, first, pictures),
		};
	});
	built.sort((a, b) => (a.id < b.id ? -1 : 1));

	const used = new Set(built.map(({ thumb }) => thumb));
	if (existsSync(folder.site("thumbs")))
		for (const name of readdirSync(folder.site("thumbs")))
			if (!used.has(`thumbs/${name}`)) rmSync(folder.site("thumbs", name));
	writeList(folder.site("data", "catalog.json"), built);
	write(folder.site("data.js"), `${PAGE_DATA}${JSON.stringify({ asOf, entries: built })};\n`);
	return { entries: built, waiting: entries.filter(({ id }) => answers[id] === undefined).map(({ id }) => id) };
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
