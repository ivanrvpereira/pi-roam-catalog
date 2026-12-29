import { type Curation, type Featured, folder, same } from "./curation.ts";
import { entryProblems } from "./entry-problems.ts";
import type { Note } from "./problem.ts";
import type { CatalogEntry } from "./types.ts";

/**
 * What the page features, in the order a person chose: the id of a listed plugin, or an entry made for a whole
 * repository. Only what is listed can be featured, so a removal holds here too.
 */
export function featuredOf(curation: Curation, listed: readonly CatalogEntry[], note: Note): (string | CatalogEntry)[] {
	return curation.featured.flatMap((featured): (string | CatalogEntry)[] => {
		const { repo, path = "", whole } = featured;
		const ofRepo = listed.filter((entry) => entry.type === "plugin" && same(entry.repo, repo));
		const found = whole === undefined ? ofRepo.find((entry) => entry.path === folder(path)) : ofRepo[0];
		if (found === undefined) {
			note("featured plugin left out", `${repo}${path === "" ? "" : `#${path}`}: not listed`);
			return [];
		}
		if (whole === undefined) return [found.id];
		const entry = entryOf(found, whole);
		// A person wrote the command, so it needn't be one the catalogue makes.
		const problems = entryProblems({ ...entry, install: null }, curation);
		if (problems.length === 0) return [entry];
		note("featured plugin left out", `${repo}: ${problems.join(", ")}`);
		return [];
	});
}

/** The facts of the repository are those of any plugin in it. Its id has no `#`, so no plugin has the same. */
function entryOf(plugin: CatalogEntry, { picture, ...words }: NonNullable<Featured["whole"]>): CatalogEntry {
	const { repo } = plugin;
	const url = `https://raw.githubusercontent.com/${repo}/HEAD/${picture.path}`;
	const { alt, width, height } = picture;
	return {
		...plugin,
		...words,
		id: repo,
		path: "",
		url: `https://github.com/${repo}`,
		name: repo,
		description: "",
		version: null,
		tags: [],
		images: [{ source: `https://github.com/${repo}/blob/HEAD/${picture.path}`, alt, width, height, url }],
		thumb: url,
	};
}
