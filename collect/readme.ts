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

/** The part of a shared README about one plugin: its heading's section, else the lines naming it, else nothing. */
export function section(readme: string, plugin: { name: string; title: string; path: string }): string {
	const keys = [...slugs(plugin)].map(plain);
	const lines = readme.split("\n");
	const heads: { readonly at: number; readonly level: number; readonly text: string }[] = [];
	let fenced = false;
	for (const [at, line] of lines.entries()) {
		if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
		const head = fenced ? null : /^(#{1,6})\s+(.*)/.exec(line);
		if (head) heads.push({ at, level: head[1]!.length, text: plain(head[2]!.replace(/\]\([^)]*\)/g, " ")) });
	}
	let best: { readonly length: number; readonly from: number; readonly to: number } | undefined;
	for (const [n, { at, level, text }] of heads.entries()) {
		if ((level === 1 && n === 0) || text.length >= 90 || !keys.some((key) => text.includes(key))) continue;
		const to = heads.slice(n + 1).find((next) => next.level <= level)?.at ?? lines.length;
		if (best === undefined || text.length < best.length) best = { length: text.length, from: at, to };
	}
	if (best !== undefined) return lines.slice(best.from, best.to).join("\n").trim();
	const path = plugin.path.toLowerCase();
	const name = `\`${plugin.name.toLowerCase()}\``;
	const namesPath = (line: string) =>
		path !== "" &&
		line.split(path).some((_, at, all) => at < all.length - 1 && /^[/)`\]\s|]/.test(all.slice(at + 1).join(path)));
	return lines
		.filter((line) => namesPath(line.toLowerCase()) || line.toLowerCase().includes(name))
		.join("\n")
		.trim();
}

/** The first heading as plain text. */
export const titleOf = (readme: string): string =>
	(/^#\s+(.+)$/m.exec(readme)?.[1] ?? "")
		.replace(/<[^>]+>|!?\[([^\]]*)\]\([^)]*\)|[`*]/g, (_, label: string | undefined) => label ?? "")
		.trim();

const IMAGE =
	/!\[((?:[^[\]]|\[[^\]]*\])*)\]\(\s*<?([^)\s>]+)>?[^)]*\)|!\[([^\]]*)\]\[([^\]]*)\]|<img\b[^>]*>|<video\b[^>]*>/gis;
const SMALL_WIDTH = 130;

function references(readme: string): { readonly url: string; readonly alt: string }[] {
	const named = new Map(
		[...readme.matchAll(/^\s*\[([^\]]+)\]:\s*<?(\S+?)>?(?:\s|$)/gm)].map(([, name, url]) => [
			name!.toLowerCase(),
			url!,
		]),
	);
	return [...readme.matchAll(IMAGE)].flatMap(([tag, alt, url, namedAlt, name]) => {
		if (!tag.startsWith("<")) {
			const address = url ?? named.get((name || namedAlt || "").toLowerCase());
			return address === undefined ? [] : [{ url: address, alt: (url === undefined ? namedAlt : alt) ?? "" }];
		}
		const attribute = /^<video/i.test(tag) ? "poster" : "src";
		const address = new RegExp(`${attribute}\\s*=\\s*["']([^"']+)`).exec(tag)?.[1];
		const width = Number(/width\s*=\s*["']?(\d+)(?!\d*%)/.exec(tag)?.[1] ?? SMALL_WIDTH);
		if (address === undefined || width < SMALL_WIDTH) return [];
		return [{ url: address, alt: /alt\s*=\s*(["'])(.*?)\1/s.exec(tag)?.[2] ?? "" }];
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
export function pictures(readme: string, base: string, repo: string, paths: readonly string[]): PictureRef[] {
	const known = new Set(paths);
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
		const { host, pathname } = new URL(url);
		const parts = pathname.split("/").filter(Boolean).map(decoded);
		if (host.endsWith(".github.io")) {
			const own = host.slice(0, -".github.io".length) === repo.split("/")[0]!.toLowerCase();
			return own ? [{ kind: "url", ref: url.replace(/^http:/, "https:"), alt }] : [];
		}
		const onGitHub = host === "github.com" || host === "www.github.com";
		const attached =
			host === "user-images.githubusercontent.com" ||
			(onGitHub && (url.includes("user-attachments/assets") || (parts.length > 3 && parts[2] === "assets")));
		if (attached) return [{ kind: "attachment", ref: url, alt }];
		const raw = host === "raw.githubusercontent.com" && parts.length > 3;
		const blob = onGitHub && parts.length > 4 && ["blob", "raw"].includes(parts[2]!);
		if (!raw && !blob) return [];
		if (`${parts[0]}/${parts[1]}`.toLowerCase() !== repo.toLowerCase()) return [];
		const rest = parts
			.slice(raw ? 2 : 3)
			.join("/")
			.replace(/^refs\/heads\//, "");
		const path = paths.find((each) => rest.endsWith(`/${each}`));
		if (path !== undefined) return [{ kind: "repo", ref: path, alt }];
		return [{ kind: "url", ref: `https://raw.githubusercontent.com/${repo}/${rest}`, alt }];
	});
}

/** The install commands a README gives. */
export function installCommands(readme: string): string[] {
	return readme.split("\n").flatMap((line) => {
		const inline = [...line.matchAll(/`([^`]*pi-roam plugin install [^`]+)`/g)].map(([, command]) => command!);
		const whole = /^\s*[$>]?\s*(pi-roam|npx \S*pi-roam\S*) plugin install \S/.test(line)
			? [line.trim().replace(/^[$> ]+/, "")]
			: [];
		return (inline.length > 0 ? inline : whole).map((command) => command.replace(/\s+#.*$/, "").trim());
	});
}
