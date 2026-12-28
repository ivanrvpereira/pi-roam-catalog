import { posix } from "node:path";

export type PictureRef = { readonly kind: "repo" | "url" | "attachment"; readonly ref: string; readonly alt: string };

export const plain = (text: string): string =>
	` ${text
		.toLowerCase()
		.replace(/[^\p{L}\p{N}_]+/gu, " ")
		.trim()} `;

/** The names a README may call a plugin by. */
export function slugs({ name, title, path }: { name: string; title: string; path: string }): Set<string> {
	const last = name.split(".").at(-1)!.toLowerCase();
	const parts = path.toLowerCase().split("/");
	const folder = parts.at(-1)!;
	const generic = ["plugin", "roam", "src", "pi-roam"].includes(folder);
	const names = [last, title.toLowerCase(), generic ? (parts.at(-2) ?? last) : folder];
	const all = [...names, ...names.map((each) => each.replace(/^(pi-roam-|pi-|roam-)/, ""))];
	return new Set(all.filter((each) => each.length > 2));
}

/** Longer lines are cut, so that what looks at one line has little to look at. */
const LINE_MAX = 10_000;
export const withoutLongLines = (text: string): string =>
	text
		.split("\n")
		.map((line) => line.slice(0, LINE_MAX))
		.join("\n");

type Named = { readonly name: string; readonly title: string; readonly path: string };
const HEADINGS_MAX = 1_000;
const SECTION_MAX = 20_000;
/** What follows a folder's name where it is meant and not the start of a longer one. */
const AFTER_PATH = /[/)`\]|]|[^\S\n]/;

/**
 * Finds the part of a shared README about one plugin: its heading's section, else the lines naming it, else nothing.
 * The README is taken apart once for all its plugins.
 */
export function sectionsOf(readme: string): (plugin: Named) => string {
	const lines = readme.split("\n");
	const heads = headingsIn(lines);
	const lower = readme.toLowerCase();
	const lineAt = new Map<number, number>();
	let start = 0;
	for (const [at, line] of lower.split("\n").entries()) {
		lineAt.set(start, at);
		start += line.length + 1;
	}
	/** The lines that hold `words`, where `isMeant` takes the character after them. */
	const linesWith = (words: string, isMeant: (next: string) => boolean): number[] => {
		const found: number[] = [];
		for (let at = lower.indexOf(words); at !== -1; ) {
			const end = at + words.length;
			if (!isMeant(lower[end] ?? "")) at = lower.indexOf(words, end);
			else {
				found.push(lineAt.get(lower.lastIndexOf("\n", at) + 1)!);
				const next = lower.indexOf("\n", end);
				at = next === -1 ? -1 : lower.indexOf(words, next);
			}
		}
		return found;
	};
	const joined = (numbers: readonly number[]): string =>
		numbers
			.map((at) => lines[at]!)
			.join("\n")
			.slice(0, SECTION_MAX)
			.trim();

	return (plugin) => {
		const keys = [...slugs(plugin)].map(plain);
		let best: Heading | undefined;
		for (const [n, head] of heads.entries()) {
			const { level, text } = head;
			if ((level === 1 && n === 0) || text.length >= 90 || !keys.some((key) => text.includes(key))) continue;
			if (best === undefined || text.length < best.text.length) best = head;
		}
		if (best !== undefined) {
			const { from, to } = best;
			return joined(Array.from({ length: Math.min(to - from, SECTION_MAX) }, (_, at) => from + at));
		}
		const path = plugin.path.toLowerCase();
		const naming = new Set([
			...(path === "" ? [] : linesWith(path, (next) => AFTER_PATH.test(next))),
			...linesWith(`\`${plugin.name.toLowerCase()}\``, () => true),
		]);
		return joined([...naming].sort((a, b) => a - b).slice(0, SECTION_MAX));
	};
}

type Heading = { readonly level: number; readonly text: string; readonly from: number; to: number };

/** The headings outside of code blocks, each with the lines up to the next one of its level or above. */
function headingsIn(lines: readonly string[]): Heading[] {
	const heads: Heading[] = [];
	const open: Heading[] = [];
	let fenced = false;
	for (const [from, line] of lines.entries()) {
		if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
		const head = fenced ? null : /^(#{1,6})\s+(.*)/.exec(line);
		if (!head || heads.length === HEADINGS_MAX) continue;
		const level = head[1]!.length;
		while (open.length > 0 && open.at(-1)!.level >= level) open.pop()!.to = from;
		const text = plain(head[2]!.slice(0, HEADING_MAX).replace(/\]\([^)]*\)/g, " "));
		const heading: Heading = { level, text, from, to: lines.length };
		heads.push(heading);
		open.push(heading);
	}
	return heads;
}

/** The first heading as plain text. */
export const titleOf = (readme: string): string =>
	(/^#[^\S\n]+(.+)$/m.exec(readme)?.[1] ?? "")
		.slice(0, HEADING_MAX)
		.replace(/<[^>]+>|!?\[([^\]]*)\]\([^)]*\)|[`*]/g, (_, label: string | undefined) => label ?? "")
		.trim();

/** Every repetition has an end, one way to match, and stops where the next match may start: no text makes this take long. */
const IMAGE =
	/!\[([^[\]]{0,300}(?:\[[^[\]]{0,300}\][^[\]]{0,300}){0,3})\]\(\s{0,20}<?([^()\s>]{1,1000})(?:[\s>][^)]{0,300})?\)|!\[([^\]]{0,300})\]\[([^\]]{0,300})\]|<(?:img|video)\b[^<>]{0,2000}>/gis;
const NAMED_ADDRESS = /^[ \t]{0,20}\[([^\]\n]{1,300})\]:\s{0,20}<?(\S{1,1000}?)>?(?:\s|$)/gm;
const HEADING_MAX = 500;
const SMALL_WIDTH = 130;

function references(readme: string): { readonly url: string; readonly alt: string }[] {
	const named = new Map([...readme.matchAll(NAMED_ADDRESS)].map(([, name, url]) => [name!.toLowerCase(), url!]));
	return [...readme.matchAll(IMAGE)].flatMap(([tag, alt, url, namedAlt, name]) => {
		if (!tag.startsWith("<")) {
			const address = url ?? named.get((name || namedAlt || "").toLowerCase());
			return address === undefined ? [] : [{ url: address, alt: (url === undefined ? namedAlt : alt) ?? "" }];
		}
		const attribute = /^<video/i.test(tag) ? "poster" : "src";
		const address = new RegExp(`${attribute}\\s*=\\s*["']([^"']+)`).exec(tag)?.[1];
		const width = Number(/width\s*=\s*["']?(\d{1,9})(?![\d%])/.exec(tag)?.[1] ?? SMALL_WIDTH);
		if (address === undefined || width < SMALL_WIDTH) return [];
		return [{ url: address, alt: /alt\s*=\s*(["'])(.{0,1000}?)\1/s.exec(tag)?.[2] ?? "" }];
	});
}

const decoded = (text: string): string => {
	try {
		return decodeURIComponent(text);
	} catch {
		return text;
	}
};

/** The pictures a README in folder `base` of `repo` shows from the same author, in order. */
export function pictures(readme: string, base: string, repo: string, known: ReadonlySet<string>): PictureRef[] {
	return references(readme).flatMap(({ url: written, alt: words }): PictureRef[] => {
		const alt = words.replace(/\s+/g, " ").trim();
		const url = written.replaceAll("&amp;", "&").trim().replace(/^\/\//, "https://");
		if (!/^https?:/.test(url)) {
			if (/^[a-z]+:/.test(url)) return [];
			const path = decoded(url.split("?")[0]!.split("#")[0]!);
			const full = posix.normalize(path.startsWith("/") ? path.replace(/^\/+/, "") : posix.join(base, path));
			return known.has(full) ? [{ kind: "repo", ref: full, alt }] : [];
		}
		if (!URL.canParse(url)) return [];
		const { host: given, pathname, search } = new URL(url);
		const host = given === "www.github.com" ? "github.com" : given;
		const address = `https://${host}${pathname}${search}`;
		const parts = pathname.split("/").filter(Boolean).map(decoded);
		if (host.endsWith(".github.io")) {
			const own = host.slice(0, -".github.io".length) === repo.split("/")[0]!.toLowerCase();
			return own ? [{ kind: "url", ref: address, alt }] : [];
		}
		const onGitHub = host === "github.com";
		const attached =
			host === "user-images.githubusercontent.com" ||
			(onGitHub &&
				(pathname.startsWith("/user-attachments/assets/") || (parts.length > 3 && parts[2] === "assets")));
		if (attached) return [{ kind: "attachment", ref: address, alt }];
		const raw = host === "raw.githubusercontent.com" && parts.length > 3;
		const blob = onGitHub && parts.length > 4 && ["blob", "raw"].includes(parts[2]!);
		if (!raw && !blob) return [];
		if (`${parts[0]}/${parts[1]}`.toLowerCase() !== repo.toLowerCase()) return [];
		const rest = parts
			.slice(raw ? 2 : 3)
			.join("/")
			.replace(/^refs\/heads\//, "");
		// A branch's name may hold slashes too: the longest path there is counts.
		for (let at = rest.indexOf("/"); at !== -1; at = rest.indexOf("/", at + 1))
			if (known.has(rest.slice(at + 1))) return [{ kind: "repo", ref: rest.slice(at + 1), alt }];
		return [{ kind: "url", ref: `https://raw.githubusercontent.com/${repo}/${rest}`, alt }];
	});
}
