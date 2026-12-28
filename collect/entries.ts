import { posix } from "node:path";
import type { Curation } from "./curation.ts";
import type { DirectoryListing } from "./discover.ts";
import { hash } from "./folder.ts";
import { commandsIn, installOf } from "./install.ts";
import { mayCopyPictures, statedLicence, UNCLEAR } from "./licence.ts";
import { parsed } from "./plugin-rules.ts";
import { pictures, sectionsOf, slugs, titleOf, withoutLongLines } from "./readme.ts";
import { secretsIn } from "./secrets.ts";
import type { Failed, Repo, Selected } from "./select.ts";
import type { Candidate, EntryBase, FoundEntry } from "./types.ts";

const PACKAGE = "@earendil-works/pi-roam";
const EXCERPT_MAX = 3500;
const README_KEPT = 5000;
const CANDIDATES_MAX = 9;

const TITLE_MAX = 200;
const DESCRIPTION_MAX = 2_000;
const VERSION_MAX = 100;
/** Pictures no README shows that are looked at in one repository. */
const PICTURES_MAX = 1_000;

const text = (value: unknown, max: number): string | null =>
	typeof value === "string" && value !== "" ? value.slice(0, max) : null;
const join = (folder: string, name: string): string => (folder === "" ? name : `${folder}/${name}`);
const oneLine = (words: string): string => words.replace(/\s+/g, " ").trim();

/** The entries of all selected plugins and projects, with what a model is to read and the pictures to choose from. */
export function entriesOf(
	selected: readonly Selected[],
	listings: readonly DirectoryListing[],
	curation: Curation,
	failed: Failed,
): FoundEntry[] {
	const byRepo = Map.groupBy(selected, ({ repo }) => repo);
	const listed = listingIndex(listings);
	const entries = [...byRepo].flatMap(([repo, mates]) => {
		try {
			return entriesOfRepo(repo, mates, listed, curation);
		} catch (error) {
			failed(repo.facts.repo, error);
			return [];
		}
	});
	return withoutSharedPictures(entries);
}

type Listings = ReadonlyMap<string, DirectoryListing>;

function listingIndex(listings: readonly DirectoryListing[]): Listings {
	const index = new Map<string, DirectoryListing>();
	for (const listing of listings) {
		const at = /^https:\/\/github\.com\/([^/]+\/[^/#]+?)(?:\.git)?(?:\/(?:tree|blob)\/[^/]+\/(.*?))?\/?$/.exec(
			listing.repo_url ?? "",
		);
		if (at === null) continue;
		const repo = at[1]!.toLowerCase();
		for (const key of [`${repo}#${at[2] ?? ""}`, `${repo}@${listing.id}`])
			if (!index.has(key)) index.set(key, listing);
	}
	return index;
}

type Readme = { readonly path: string; readonly text: string };

/** The README of each folder that has one. */
function readmesOf({ files }: Repo): ReadonlyMap<string, Readme> {
	const paths = Object.keys(files.texts)
		.filter((path) => /^readme(\.\w+)?$/i.test(posix.basename(path)))
		.sort((a, b) => Number(!/\.md$/i.test(a)) - Number(!/\.md$/i.test(b)) || (a < b ? -1 : 1));
	const byFolder = new Map<string, string>();
	for (const path of paths) if (!byFolder.has(folderOf(path))) byFolder.set(folderOf(path), path);
	const elsewhere = [".github/README.md", "docs/README.md"].find((path) => files.texts[path] !== undefined);
	if (elsewhere !== undefined && !byFolder.has("")) byFolder.set("", elsewhere);
	return new Map(
		[...byFolder].map(([folder, path]) => [folder, { path, text: withoutLongLines(files.texts[path]!) }]),
	);
}

function entriesOfRepo(repo: Repo, mates: readonly Selected[], listings: Listings, curation: Curation): FoundEntry[] {
	const { facts, files } = repo;
	const plugins = mates.filter((mate) => mate.type === "plugin");
	const readmes = readmesOf(repo);
	const rootReadme = readmes.get("") ?? null;
	const rootText = rootReadme?.text ?? "";
	const rootCommands = commandsIn(rootText);
	const rootPackage = parsed(files.texts["package.json"]);
	const heading = titleOf(rootText);
	const sections = new Map<Readme, ReturnType<typeof sectionsOf>>();
	const sectionOf = (readme: Readme, plugin: Parameters<ReturnType<typeof sectionsOf>>[0]): string => {
		const find = sections.get(readme) ?? sectionsOf(readme.text);
		sections.set(readme, find);
		return find(plugin);
	};
	const paths = new Set(Object.keys(files.blobs));
	const shelf = shelfOf(repo, plugins);
	return mates.map((mate): FoundEntry => {
		const { path, type } = mate;
		const others = plugins.filter((other) => other !== mate);
		const manifest: Readonly<Record<string, unknown>> = mate.type === "plugin" ? mate.manifest : {};
		const ownPackage = parsed(files.texts[join(path, "package.json")]);
		const name = text(manifest.name, TITLE_MAX) ?? facts.repo.split("/")[1]!;
		const hasHeading = type === "project" && heading.length > 2 && heading.length < 60;
		const title = text(manifest.title, TITLE_MAX) ?? (hasHeading ? heading : facts.repo.split("/")[1]!);
		const named = { name, title, path };
		const clash = type === "project" && plugins.some((plugin) => plugin.path === "");
		const licences = [facts.licence, statedLicence(ownPackage), statedLicence(rootPackage)];
		const listing =
			listings.get(`${facts.repo.toLowerCase()}#${path}`) ??
			(type === "plugin" ? listings.get(`${facts.repo.toLowerCase()}@${name}`) : undefined);

		const base: Omit<EntryBase, "install"> = {
			id: `${facts.repo}#${path}${clash ? "project" : ""}`,
			type,
			repo: facts.repo,
			path,
			url: `https://github.com/${facts.repo}${path === "" ? "" : `/tree/${facts.branch}/${encodeURI(path)}`}`,
			name,
			title,
			author: facts.owner,
			description: text(manifest.description, DESCRIPTION_MAX) ?? facts.description,
			stars: facts.stars,
			createdAt: facts.createdAt,
			pushedAt: facts.pushedAt,
			archived: facts.archived,
			license: licences.find((each) => each !== null && each !== UNCLEAR) ?? null,
			version:
				text(manifest.version, VERSION_MAX) ??
				text(ownPackage.version, VERSION_MAX) ??
				(type === "project" ? text(rootPackage.version, VERSION_MAX) : null),
			piVersion: needsPi(ownPackage) ?? needsPi(rootPackage),
		};

		const own = nearestReadme(readmes, path);
		const sharedAbove =
			own !== null &&
			own.folder !== path &&
			others.some((other) => own.folder === "" || other.path.startsWith(`${own.folder}/`));
		const sharedAtRoot =
			type === "plugin" && own !== null && path === "" && others.some((other) => other.path !== "");
		const shared = sharedAbove || sharedAtRoot;
		const whole = own?.readme.text ?? "";
		const part = own !== null && shared && path !== "" ? sectionOf(own.readme, named) : whole;
		const single = others.length === 0 || type === "project";
		const rootPart = rootReadme === null ? "" : single ? rootText : sectionOf(rootReadme, named);
		const short =
			own !== null && !shared && (part || whole).length < 400 && rootReadme !== null && rootReadme !== own.readme;
		const body = [part || whole, ...(short && rootPart !== "" ? [rootPart] : [])].join("\n\n---\n\n").trim();
		const readme = body.slice(0, README_KEPT);

		const references = [
			...(own === null ? [] : pictures(part, folderOf(own.readme.path), facts.repo, paths)),
			...(rootReadme !== null && rootReadme !== own?.readme
				? pictures(rootPart, folderOf(rootReadme.path), facts.repo, paths)
				: []),
		];
		const candidates = candidatesFor(repo, named, shelf, single, references, curation);
		const question = {
			type,
			title,
			description: base.description,
			hint: [listing?.category, listing?.notes].filter(Boolean).join(": "),
			pictures: candidates.map(({ alt }) => alt).filter((alt) => alt !== ""),
			readme: readme.slice(0, EXCERPT_MAX),
		};
		// A README about several plugins, with no part about this one, changes for reasons that aren't this one's.
		const notItsOwn = shared && path !== "" && part === "";
		return {
			...base,
			install: installOf({
				entry: base,
				packages: [ownPackage, rootPackage],
				own: part === rootText ? rootCommands : commandsIn(part),
				root: rootCommands,
				listed: commandsIn(listing?.install_cmd ?? ""),
				isSingle: plugins.length <= 1,
				isFork: facts.parent !== null,
			}),
			mayCopyPictures: mayCopyPictures(licences),
			candidates,
			question,
			textHash: hash([title, base.description, notItsOwn ? "" : oneLine(question.readme)]),
		};
	});
}

const folderOf = (path: string): string => (path.includes("/") ? posix.dirname(path) : "");

function nearestReadme(
	readmes: ReadonlyMap<string, Readme>,
	path: string,
): { readonly readme: Readme; readonly folder: string } | null {
	for (let folder = path; ; folder = folderOf(folder)) {
		const readme = readmes.get(folder);
		if (readme !== undefined) return { readme, folder };
		if (folder === "") return null;
	}
}

function needsPi(manifest: Readonly<Record<string, unknown>>): string | null {
	for (const field of ["peerDependencies", "dependencies"]) {
		const ranges = manifest[field];
		if (typeof ranges === "object" && ranges !== null && PACKAGE in ranges)
			return text((ranges as Record<string, unknown>)[PACKAGE], VERSION_MAX);
	}
	return null;
}

const NO_SCREENSHOT =
	/badge|adaptive\.|\/coding-agent\/docs\/|\/chord\/docs\/|(^|\/)cover\.|header-wide|shield|logo|\bicons?\b|favicon|avatar|star-?history|wordmark|sponsor|(^|[/_-])icon([._-]|$)|apple-touch|\/icons?\/|sprite|banner|social|\bog\b|og-?image|opengraph|contributors|sticker|emoji|\/fonts?\/|texture|glyph|architecture|diagram|flowchart|store-badge|qr-?code|mascot|pattern|background[-_.]|wallpapers?\/|baseline|__snapshots__|golden|\/tests?\/|\/fixtures?\//i;
const SCREENSHOT = /screen ?-?_?shots?/i;
const LIKELY =
	/screen ?-?_?shots?|screens?\b|demo|preview|in use|panel|sidebar|dark|light|desktop|\bui\b|pane|view|chat|composer|example|session|overview|showcase/i;
const UNLIKELY =
	/before|stock|without|original|hero|cover|header|title|mobile|phone|settings|config|install|setup|off\b|error|empty|thumb|poster|film|frame|crop|zoom|detail/i;
const OLD_STATE = /before|stock|without/i;
const PICTURE_FOLDER =
	/(^|\/)(docs?|screenshots?|screens|assets?|media|images?|img|\.github|previews?|demo|gallery|pictures?|figures?)(\/|$)/i;
const PICTURE = /\.(png|jpe?g|webp|gif)$/i;
const PICTURE_MIN_BYTES = 6000;

function scoreOf(path: string, alt: string, rank: number): number {
	const words = `${posix.basename(path)} ${alt}`;
	return (
		40 -
		4 * Math.min(rank, 8) +
		(SCREENSHOT.test(`${path} ${alt}`) ? 14 : 0) +
		(LIKELY.test(words) ? 8 : 0) -
		(UNLIKELY.test(words) ? 9 : 0) -
		(OLD_STATE.test(words) ? 14 : 0) +
		(alt.length > 40 ? 6 : 0)
	);
}

const letters = (words: string): string => words.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

type Plugin = Extract<Selected, { type: "plugin" }>;

/** A picture that lies in the repository, and which plugins' folders it is in and whose names it has. */
type Shelved = {
	readonly file: string;
	readonly spelled: string;
	/** Its name without what tells variants of one picture apart. */
	readonly stem: string;
	readonly inside: ReadonlySet<string>;
	readonly names: ReadonlySet<string>;
};

/** The pictures of a repository that may show a plugin although no README says so. */
function shelfOf({ files }: Repo, plugins: readonly Plugin[]): Shelved[] {
	const folders = new Set(plugins.map(({ path }) => path).filter((path) => path !== ""));
	const names = plugins.map(({ path, manifest }) => ({
		path,
		slugs: [...slugs({ name: manifest.name, title: text(manifest.title, TITLE_MAX) ?? "", path })]
			.map(letters)
			.filter((slug) => slug.length > 3),
	}));
	return Object.keys(files.blobs)
		.filter(
			(file) =>
				PICTURE.test(file) &&
				!NO_SCREENSHOT.test(file) &&
				PICTURE_FOLDER.test(folderOf(file)) &&
				files.blobs[file]![1] >= PICTURE_MIN_BYTES,
		)
		.sort()
		.slice(0, PICTURES_MAX)
		.map((file) => {
			const base = posix.basename(file);
			const inside = new Set<string>();
			for (let folder = folderOf(file); folder !== ""; folder = folderOf(folder))
				if (folders.has(folder)) inside.add(folder);
			const spelled = letters(base);
			return {
				file,
				spelled: letters(file),
				stem: letters(base.replace(/\.[^.]*$/, "").replace(/(dark|light|desktop|mobile|en|zh|\d+)/gi, "")),
				inside,
				names: new Set(
					names.filter(({ slugs }) => slugs.some((slug) => spelled.includes(slug))).map(({ path }) => path),
				),
			};
		});
}

const holdsOther = (paths: ReadonlySet<string>, path: string): boolean => paths.size > (paths.has(path) ? 1 : 0);

function candidatesFor(
	{ facts, files }: Repo,
	named: { readonly name: string; readonly title: string; readonly path: string },
	shelf: readonly Shelved[],
	single: boolean,
	references: ReturnType<typeof pictures>,
	curation: Curation,
): Candidate[] {
	const found: Candidate[] = [];
	const seen = new Set<string>();
	for (const { kind, ref, alt } of references) {
		const path = kind === "attachment" ? "" : ref;
		if (seen.has(ref) || NO_SCREENSHOT.test(path) || /\blogo\b|\bbadge\b|\bbanner\b|\bicon\b$/i.test(alt)) continue;
		if (/\.svg$/i.test(ref.split("?")[0]!)) continue;
		found.push({ score: scoreOf(path, alt, seen.size) + 30, kind, ref, alt });
		seen.add(ref);
	}
	const { path } = named;
	const own = [...slugs(named)].map(letters);
	for (const { file, spelled, stem, inside: folders, names: called } of shelf) {
		if (seen.has(file)) continue;
		const inside = folders.has(path);
		const anothers = holdsOther(folders, path);
		const words = inside ? letters(file.slice(path.length)) : spelled;
		const names =
			own.some((slug) => slug.length > 3 && words.includes(slug)) ||
			(stem.length > 4 && own.some((slug) => slug.length > 4 && (stem.includes(slug) || slug.includes(stem))));
		if (inside || (single && !anothers) || (names && !holdsOther(called, path) && !anothers)) {
			found.push({ score: scoreOf(file, "", 4) - (inside || names ? 0 : 4), kind: "repo", ref: file, alt: "" });
			seen.add(file);
		}
	}
	for (const { repo, path: where, picture } of curation.pictures.add)
		if (repo === facts.repo && where === path && files.blobs[picture] !== undefined)
			found.push({ score: 99, kind: "repo", ref: picture, alt: "" });
	const skipped = new Set(
		curation.pictures.skip.filter(({ repo }) => repo === facts.repo).map(({ picture }) => picture),
	);
	return found
		.filter(({ ref, alt }) => !skipped.has(ref) && secretsIn(`${ref} ${alt}`).length === 0)
		.sort((a, b) => b.score - a.score)
		.slice(0, CANDIDATES_MAX);
}

/** A picture several plugins of a repository would show says nothing about one of them. */
function withoutSharedPictures(entries: readonly FoundEntry[]): FoundEntry[] {
	const uses = new Map<string, number>();
	const keyOf = ({ repo }: FoundEntry, { ref }: Candidate) => `${repo}|${ref}`;
	for (const entry of entries)
		if (entry.type === "plugin")
			for (const picture of entry.candidates) {
				const key = keyOf(entry, picture);
				uses.set(key, (uses.get(key) ?? 0) + 1);
			}
	return entries.map((entry) =>
		entry.type === "plugin"
			? { ...entry, candidates: entry.candidates.filter((picture) => uses.get(keyOf(entry, picture)) === 1) }
			: entry,
	);
}
