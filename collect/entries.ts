import { posix } from "node:path";
import type { Curation } from "./curation.ts";
import type { DirectoryListing } from "./discover.ts";
import { hash } from "./folder.ts";
import { mayCopyPictures } from "./licence.ts";
import { installCommands, pictures, section, slugs, titleOf } from "./readme.ts";
import { parsed, type Repo, type Selected } from "./select.ts";
import type { Candidate, EntryBase, FoundEntry } from "./types.ts";

const PACKAGE = "@earendil-works/pi-roam";
const EXCERPT_MAX = 3500;
const README_KEPT = 5000;
const CANDIDATES_MAX = 9;

const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
const join = (folder: string, name: string): string => (folder === "" ? name : `${folder}/${name}`);
const escaped = (words: string): string => words.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const oneLine = (words: string): string => words.replace(/\s+/g, " ").trim();

/** The entries of all selected plugins and projects, with what a model is to read and the pictures to choose from. */
export function entriesOf(
	selected: readonly Selected[],
	listings: readonly DirectoryListing[],
	curation: Curation,
): FoundEntry[] {
	const byRepo = Map.groupBy(selected, ({ repo }) => repo);
	const listed = listingIndex(listings);
	const entries = [...byRepo].flatMap(([repo, mates]) => entriesOfRepo(repo, mates, listed, curation));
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

function readmeAt({ files }: Repo, folder: string): string | null {
	const here = Object.keys(files.texts)
		.filter((path) => folderOf(path) === folder && /^readme(\.\w+)?$/i.test(posix.basename(path)))
		.sort((a, b) => Number(!/\.md$/i.test(a)) - Number(!/\.md$/i.test(b)) || (a < b ? -1 : 1));
	const elsewhere =
		folder === ""
			? [".github/README.md", "docs/README.md"].find((path) => files.texts[path] !== undefined)
			: undefined;
	return here[0] ?? elsewhere ?? null;
}

function entriesOfRepo(repo: Repo, mates: readonly Selected[], listings: Listings, curation: Curation): FoundEntry[] {
	const { facts, files } = repo;
	const plugins = mates.filter(({ type }) => type === "plugin");
	const rootReadme = readmeAt(repo, "");
	const rootText = rootReadme === null ? "" : files.texts[rootReadme]!;
	return mates.map((mate): FoundEntry => {
		const { path, type } = mate;
		const others = plugins.filter((other) => other !== mate);
		const manifest: Readonly<Record<string, unknown>> = mate.type === "plugin" ? mate.manifest : {};
		const ownPackage = parsed(files.texts[join(path, "package.json")]);
		const rootPackage = parsed(files.texts["package.json"]);
		const name = text(manifest.name) ?? facts.repo.split("/")[1]!;
		const heading = type === "project" ? titleOf(rootText) : "";
		const title =
			text(manifest.title) ?? (heading.length > 2 && heading.length < 60 ? heading : facts.repo.split("/")[1]!);
		const named = { name, title, path };
		const clash = type === "project" && plugins.some((plugin) => plugin.path === "");
		const licences = [facts.licence, text(ownPackage.license), text(rootPackage.license)];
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
			description: text(manifest.description) ?? facts.description,
			stars: facts.stars,
			createdAt: facts.createdAt,
			pushedAt: facts.pushedAt,
			archived: facts.archived,
			license: licences.find((each) => each !== null && each !== "NOASSERTION") ?? null,
			version:
				text(manifest.version) ??
				text(ownPackage.version) ??
				(type === "project" ? text(rootPackage.version) : null),
			piVersion: needsPi(ownPackage) ?? needsPi(rootPackage),
		};

		const own = nearestReadme(repo, path);
		const sharedAbove =
			own !== null &&
			own.folder !== path &&
			others.some((other) => own.folder === "" || other.path.startsWith(`${own.folder}/`));
		const sharedAtRoot =
			type === "plugin" && own !== null && path === "" && others.some((other) => other.path !== "");
		const shared = sharedAbove || sharedAtRoot;
		const whole = own === null ? "" : files.texts[own.readme]!;
		const part = shared && path !== "" ? section(whole, named) : whole;
		const single = others.length === 0 || type === "project";
		const rootPart = rootReadme === null ? "" : single ? rootText : section(rootText, named);
		const short =
			own !== null && !shared && (part || whole).length < 400 && rootReadme !== null && rootReadme !== own.readme;
		const body = [part || whole, ...(short && rootPart !== "" ? [rootPart] : [])].join("\n\n---\n\n").trim();
		const readme = body.slice(0, README_KEPT);

		const references = [
			...(own === null ? [] : pictures(part, folderOf(own.readme), facts.repo, Object.keys(files.blobs))),
			...(rootReadme !== null && rootReadme !== own?.readme
				? pictures(rootPart, folderOf(rootReadme), facts.repo, Object.keys(files.blobs))
				: []),
		];
		const candidates = candidatesFor(repo, named, others, single, references, curation);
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
			install: installFor(base, text(ownPackage.name), part, rootText, listing?.install_cmd ?? null, plugins.length),
			mayCopyPictures: mayCopyPictures(licences),
			candidates,
			question,
			textHash: hash([title, base.description, notItsOwn ? "" : oneLine(question.readme)]),
		};
	});
}

const folderOf = (path: string): string => (path.includes("/") ? posix.dirname(path) : "");

function nearestReadme(repo: Repo, path: string): { readonly readme: string; readonly folder: string } | null {
	for (let folder = path; ; folder = folderOf(folder)) {
		const readme = readmeAt(repo, folder);
		if (readme !== null) return { readme, folder };
		if (folder === "") return null;
	}
}

function needsPi(manifest: Readonly<Record<string, unknown>>): string | null {
	for (const field of ["peerDependencies", "dependencies"]) {
		const ranges = manifest[field];
		if (typeof ranges === "object" && ranges !== null && PACKAGE in ranges)
			return text((ranges as Record<string, unknown>)[PACKAGE]);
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

function candidatesFor(
	{ facts, files }: Repo,
	named: { readonly name: string; readonly title: string; readonly path: string },
	others: readonly Selected[],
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
	const othersNames = others.flatMap((other) =>
		other.type === "plugin"
			? [...slugs({ name: other.manifest.name, title: String(other.manifest.title ?? ""), path: other.path })].map(
					letters,
				)
			: [],
	);
	for (const file of Object.keys(files.blobs).sort()) {
		if (!PICTURE.test(file) || seen.has(file) || NO_SCREENSHOT.test(file) || !PICTURE_FOLDER.test(folderOf(file)))
			continue;
		if (files.blobs[file]![1] < PICTURE_MIN_BYTES) continue;
		const inside = path !== "" && file.startsWith(`${path}/`);
		const anothers = others.some((other) => other.path !== "" && file.startsWith(`${other.path}/`));
		const base = posix.basename(file);
		const stem = letters(base.replace(/\.[^.]*$/, "").replace(/(dark|light|desktop|mobile|en|zh|\d+)/gi, ""));
		const names =
			own.some((slug) => slug.length > 3 && letters(inside ? file.slice(path.length) : file).includes(slug)) ||
			(stem.length > 4 && own.some((slug) => slug.length > 4 && (stem.includes(slug) || slug.includes(stem))));
		const namesAnother = othersNames.some((slug) => slug.length > 3 && letters(base).includes(slug));
		if (inside || (single && !anothers) || (names && !namesAnother && !anothers)) {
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
		.filter(({ ref }) => !skipped.has(ref))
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

function installFor(
	entry: Omit<EntryBase, "install">,
	packageName: string | null,
	own: string,
	root: string,
	listed: string | null,
	pluginsHere: number,
): string | null {
	const repo = entry.repo.toLowerCase();
	const single = pluginsHere <= 1;
	const names = [...slugs(entry)];
	const usable = (command: string): boolean => {
		const words = command.toLowerCase();
		if (/\$pwd|\/path\/|<|…|\.\.\.|install \.|install ["']?[~.]|\$\{?\w/.test(words)) return false;
		return (
			new RegExp(`${escaped(repo)}(?![\\w-])`).test(words) ||
			(packageName !== null && new RegExp(`npm:${escaped(packageName.toLowerCase())}(?![\\w/-])`).test(words))
		);
	};
	const ownCommands = installCommands(own);
	const rootCommands = installCommands(root);
	const first = ownCommands.find(usable);
	if (first !== undefined) return first;
	const elsewhere = rootCommands.filter(usable);
	if (single && elsewhere[0] !== undefined) return elsewhere[0];
	const naming = elsewhere.find((command) => {
		const rest = command.toLowerCase().split(repo).at(-1)!;
		return names.some((name) => new RegExp(`[/@:#-]${escaped(name)}(?![\\w-])`).test(rest));
	});
	if (naming !== undefined) return naming;
	const whole = elsewhere.find((command) =>
		new RegExp(`${escaped(repo)}(\\.git)?(@[\\w.-]+)?(["']|\\s|$)`).test(command.toLowerCase()),
	);
	if (whole !== undefined) return whole;
	if (listed !== null && usable(listed)) return listed;
	const fromNpm = ownCommands.find(
		(command) => / npm:\S+$/.test(command) && names.some((name) => command.toLowerCase().includes(name)),
	);
	if (fromNpm !== undefined) return fromNpm;
	const address = new RegExp(
		`\`((?:git:|https://)github\\.com/${escaped(entry.repo)}(?:\\.git)?(?:@[\\w./-]+)?)\``,
		"i",
	);
	for (const readme of [own, root]) {
		const source = address.exec(readme)?.[1];
		if (source !== undefined && (single || !source.startsWith("https"))) return `pi-roam plugin install ${source}`;
	}
	const { path } = entry;
	const local = new RegExp(`install\\s+["']?(?:\\$PWD/|\\./|<[^>]*>/|[^"\\s]*/)?${escaped(path)}/?["']?(\\s|$)`);
	if (path !== "" && [listed ?? "", ...ownCommands, ...rootCommands].some((command) => local.test(command)))
		return `git clone https://github.com/${entry.repo}\ncd ${entry.repo.split("/")[1]}\npi-roam plugin install "$PWD/${path}"`;
	return entry.type === "plugin" && path === "" ? `pi-roam plugin install git:github.com/${entry.repo}` : null;
}
