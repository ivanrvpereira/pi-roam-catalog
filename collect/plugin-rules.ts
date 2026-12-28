import { posix } from "node:path";
import type { RepoFiles } from "./fetch.ts";

export type Manifest = { readonly name: string; readonly [field: string]: unknown };
export type PluginFolder = { readonly path: string; readonly manifest: Manifest };
export type Refused = {
	readonly path: string;
	/** What its `plugin.json` calls it, where that is a text. */
	readonly name: string | null;
	readonly reason: string;
	/** The folder of the plugin it is a part of. */
	readonly outer?: string;
};

/** Why Pi Roam doesn't load a folder with a `plugin.json`. Each reason starts with one of these. */
export const NOT_LOADED = {
	manifest: "Pi Roam refuses its plugin.json",
	listing: "Pi Roam can't read which plugins the repository's package.json lists",
	unlisted: "not one of the plugins the repository's package.json lists",
	part: "part of another plugin",
	folder: "in a folder whose name Pi Roam doesn't take",
	facets: "no code Pi Roam runs: no server, worker or web file",
	twice: "two server, worker or web files of one kind",
} as const;

/**
 * The version goes up when the rules for what is listed change on purpose. What they then leave out for one of these
 * reasons isn't taken for lost in the first run by them: a person has looked at what falls away.
 */
export const RULES = {
	version: 2,
	lookedAt: [NOT_LOADED.manifest, NOT_LOADED.unlisted, NOT_LOADED.part],
} as const;

const MANIFEST_MAX_BYTES = 16_384;
const NAME_MAX = 128;
const TEXTS = { version: 256, title: 200, description: 600 } as const;
const NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?:\.[a-z][a-z0-9]*(?:-[a-z0-9]+)*)*$/;
const FOLDER = /^(?:(?!\.\.?(?:\/|$))[A-Za-z0-9._-]+(?:\/|$))*$/;
const FACET = /^(?:server|worker|web)\.(?:ts|tsx|js|mjs)$/;

export const isFacet = (path: string): boolean => FACET.test(posix.basename(path));

type Fields = Readonly<Record<string, unknown>>;
const isFields = (value: unknown): value is Fields =>
	typeof value === "object" && value !== null && !Array.isArray(value);
function fieldsIn(text: string): Fields | null {
	try {
		const value: unknown = JSON.parse(text);
		return isFields(value) ? value : null;
	} catch {
		return null;
	}
}

/** The fields of a JSON object, none where the text holds no such thing. */
export const parsed = (text: string | undefined): Fields => fieldsIn(text ?? "") ?? {};

/** Names only Pi Roam's own plugins may have. */
export const isBuiltIn = (name: string | null): boolean => /^(?:pi|earendil)\./.test(name ?? "");

const isPluginName = (value: unknown): boolean =>
	typeof value === "string" &&
	value.length <= NAME_MAX &&
	NAME.test(value) &&
	value !== "pi" &&
	value.split(".")[0] !== "mcp";

/** What Pi Roam refuses a manifest for, or `null` where it reads it. An unknown field or icon only warns there. */
function problemIn(text: string, fields: Fields | null): string | null {
	if (Buffer.byteLength(text) > MANIFEST_MAX_BYTES) return "larger than 16 KiB";
	if (fields === null) return "not a JSON object";
	if (fields.name === undefined) return "name missing";
	if (!isPluginName(fields.name)) return "name not allowed";
	for (const [field, max] of Object.entries(TEXTS)) {
		const value = fields[field];
		if (value === undefined) return `${field} missing`;
		if (typeof value !== "string" || value.trim() === "") return `${field} without a text`;
		if ([...value].length > max) return `${field} longer than ${max} characters`;
	}
	const { icon = "", requires = [], default: isOn = "on" } = fields;
	if (typeof icon !== "string") return "icon not a text";
	if (!Array.isArray(requires) || !requires.every(isPluginName) || new Set(requires).size < requires.length)
		return "requires not a list of plugin names";
	return isOn === "on" || isOn === "off" ? null : "default neither on nor off";
}

const GLOBS_MAX = 50;
const GLOB_MAX = 200;
const asFolder = (written: string): string => posix.normalize(written).replace(/\/$/, "");

/** Whether `text` matches `pattern`, in which `*` stands for any characters and `?` for one. */
function matchesSegment(text: string, pattern: string): boolean {
	let at = 0;
	let star = -1;
	let from = 0;
	let next = 0;
	while (at < text.length)
		if (pattern[next] === "*") {
			star = next++;
			from = at;
		} else if (next < pattern.length && (pattern[next] === "?" || pattern[next] === text[at])) {
			at++;
			next++;
		} else if (star !== -1) {
			next = star + 1;
			at = ++from;
		} else return false;
	while (pattern[next] === "*") next++;
	return next === pattern.length;
}

function matchesGlob(path: readonly string[], pattern: readonly string[]): boolean {
	let ends = new Set([0]);
	for (const [nth, segment] of pattern.entries()) {
		const after = new Set<number>();
		const isLast = nth === pattern.length - 1;
		for (const at of ends)
			if (segment === "**") for (let to = at + Number(isLast); to <= path.length; to++) after.add(to);
			else if (at < path.length && matchesSegment(path[at]!, segment)) after.add(at + 1);
		ends = after;
	}
	return ends.has(path.length);
}

type Folders = (path: string) => boolean;

/** The folders these paths and globs name, or `null` where only Pi Roam itself can tell. */
function foldersNamed(written: readonly string[]): Folders | null {
	const paths = new Set(written.filter((each) => !/[*?]/.test(each)).map(asFolder));
	const globs = written.filter((each) => /[*?]/.test(each)).map(asFolder);
	const isPlain = (glob: string) =>
		glob.length <= GLOB_MAX && glob.split("/").every((segment) => segment === "**" || !segment.includes("**"));
	if (written.some((each) => /[[{]/.test(each)) || globs.length > GLOBS_MAX || !globs.every(isPlain)) return null;
	const patterns = globs.map((glob) => glob.split("/"));
	return (path) =>
		paths.has(path || ".") || patterns.some((pattern) => path !== "" && matchesGlob(path.split("/"), pattern));
}

type Listing = "none" | "unreadable" | Folders;

/** Which folders the repository says are its plugins: `chord.plugins` in its own `package.json`. */
function listingOf({ texts }: RepoFiles): Listing {
	const text = texts["package.json"];
	if (text === undefined) return "none";
	const fields = fieldsIn(text);
	if (fields === null) return "unreadable";
	const listed = isFields(fields.chord) ? fields.chord.plugins : undefined;
	if (listed === undefined) return "none";
	if (!Array.isArray(listed) || !listed.every((each) => typeof each === "string")) return "unreadable";
	const named = foldersNamed(listed.filter((each) => !each.startsWith("!")));
	// Chord compares an exception as it is written, and no folder's path ends in a slash.
	const left = foldersNamed(listed.filter((each) => /^!.*[^/]$/s.test(each)).map((each) => each.slice(1)));
	return named === null || left === null ? "none" : (path) => named(path) && !left(path);
}

/**
 * The plugins of a repository by the rules Pi Roam installs and loads them by (its `docs/plugins.md`, "The manifest" and
 * "Layouts", and Chord's `docs/plugin-authoring.md`, "Layout"). A folder of a repository that lists no plugins counts too: it
 * can be installed by its path.
 */
export function pluginsIn(files: RepoFiles): { readonly plugins: PluginFolder[]; readonly refused: Refused[] } {
	const listing = listingOf(files);
	const facets = files.facets && Map.groupBy(files.facets, (path) => posix.dirname(path));
	const reasonAgainstCode = (path: string): string | null => {
		if (facets === undefined) return null;
		const inSource = typeof listing === "function" ? undefined : facets.get(posix.join(path, "src"));
		const found = facets.get(path || ".") ?? inSource;
		if (found === undefined) return NOT_LOADED.facets;
		const kinds = new Set(found.map((file) => posix.basename(file).split(".")[0]));
		return kinds.size < found.length ? NOT_LOADED.twice : null;
	};
	const reasonAgainst = (path: string, text: string, fields: Fields | null): string | null => {
		const problem = problemIn(text, fields);
		if (problem !== null) return `${NOT_LOADED.manifest} (${problem})`;
		if (listing === "unreadable") return NOT_LOADED.listing;
		if (typeof listing === "function" && !listing(path)) return NOT_LOADED.unlisted;
		if (typeof listing === "function" && !FOLDER.test(path)) return NOT_LOADED.folder;
		return reasonAgainstCode(path);
	};

	const plugins: PluginFolder[] = [];
	const refused: Refused[] = [];
	const folders = new Set<string>();
	const outerOf = (path: string): string | undefined => {
		for (let at = path; at !== ""; ) {
			at = at.includes("/") ? posix.dirname(at) : "";
			if (folders.has(at)) return at;
		}
		return undefined;
	};
	const manifests = Object.keys(files.texts)
		.filter((path) => posix.basename(path) === "plugin.json")
		.map((file) => ({ file, path: file.replace(/\/?plugin\.json$/, "") }))
		.sort((a, b) => (a.path < b.path ? -1 : 1));
	for (const { file, path } of manifests) {
		const text = files.texts[file]!;
		const fields = fieldsIn(text);
		const name = typeof fields?.name === "string" && fields.name.length <= NAME_MAX ? fields.name : null;
		const reason = reasonAgainst(path, text, fields);
		const outer = outerOf(path);
		if (outer !== undefined) refused.push({ path, name, reason: NOT_LOADED.part, outer });
		else if (reason !== null) refused.push({ path, name, reason });
		else {
			folders.add(path);
			plugins.push({ path, manifest: fields as Manifest });
		}
	}
	return { plugins, refused };
}
