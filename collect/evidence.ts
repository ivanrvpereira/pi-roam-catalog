import { posix } from "node:path";
import { folderOf, manifestsIn, README, TEXT_MAX } from "./fetch.ts";
import type { GitHub, Tree } from "./github.ts";
import { isBuiltIn, parsed } from "./plugin-rules.ts";
import { withoutLongLines } from "./readme.ts";
import type { RelatedQuestion, RepoFacts } from "./types.ts";

const PLUGIN_SCHEMA = "pi-roam-plugin.schema";
const PACKAGE = '"@earendil-works/pi-roam"';
/** The manifests nearest to the top say enough. */
const MANIFESTS_READ = 20;
const PATH_SHOWN = 200;
const MENTION = /\bpi[\s_-]?roam|\bearendil\b/i;
const MENTIONS_MAX = 5;
const LINE_SHOWN = 240;
const README_SHOWN = 1_200;
const NO_TREE: Pick<Tree, "blobs" | "top"> = { blobs: {}, top: [] };

const depth = (path: string): number => path.split("/").length;

/**
 * What says whether a repository has to do with Pi Roam. A manifest or package of it that names Pi Roam does by itself;
 * else a model has to judge, and only then is a README read.
 */
export async function evidenceOf(gitHub: GitHub, facts: RepoFacts): Promise<"clear" | RelatedQuestion> {
	const { repo, head } = facts;
	const { blobs, top } = head === null ? NO_TREE : await gitHub.tree(repo, head);
	const read = async (paths: readonly string[]): Promise<string[]> => {
		const ids = paths.flatMap((path) =>
			blobs[path] !== undefined && blobs[path][1] < TEXT_MAX ? [blobs[path][0]] : [],
		);
		if (ids.length === 0) return [];
		const texts = await gitHub.texts(repo, [...new Set(ids)]);
		return ids.flatMap((id) => texts.get(id) ?? []);
	};

	const manifests = manifestsIn(Object.keys(blobs)).sort((a, b) => depth(a) - depth(b) || (a < b ? -1 : 1));
	const nearest = manifests.slice(0, MANIFESTS_READ);
	const written = await read(nearest);
	const own = written.filter((text) => {
		const { name } = parsed(text);
		return !isBuiltIn(typeof name === "string" ? name : null);
	});
	const packages = await read([
		...new Set(["package.json", ...nearest.map((path) => posix.join(folderOf(path), "package.json"))]),
	]);
	if (own.some((text) => text.includes(PLUGIN_SCHEMA)) || packages.some((text) => text.includes(PACKAGE)))
		return "clear";

	const readme = ["", ".github", "docs"]
		.flatMap((folder) =>
			Object.keys(blobs)
				.filter((path) => folderOf(path) === folder && README.test(path))
				.sort(mdFirst),
		)
		.at(0);
	const [text = ""] = readme === undefined ? [] : await read([readme]);
	return {
		repo,
		created: facts.createdAt.slice(0, 10),
		description: facts.description.slice(0, 300),
		topics: facts.topics.slice(0, 12),
		rootFiles: top.slice(0, 40).map((name) => name.slice(0, PATH_SHOWN)),
		pluginFiles: nearest.map((path) => path.slice(0, PATH_SHOWN)),
		pluginJson: (written[0] ?? "").slice(0, 400),
		readme: mentionsIn(text),
	};
}

const mdFirst = (a: string, b: string): number =>
	Number(!/\/?readme\.md$/i.test(a)) - Number(!/\/?readme\.md$/i.test(b)) || (a < b ? -1 : 1);

/** The first lines of a README that name Pi Roam or Earendil, each with its neighbours. */
export function mentionsIn(readme: string): string {
	const lines = withoutLongLines(readme).split("\n");
	const mentions = lines.flatMap((line, at) => (MENTION.test(line) ? [at] : [])).slice(0, MENTIONS_MAX);
	const shown: string[] = [];
	let next = 0;
	for (const at of mentions) {
		const from = Math.max(at - 1, next);
		if (next > 0 && from > next) shown.push("…");
		next = Math.max(next, Math.min(at + 2, lines.length));
		shown.push(...lines.slice(from, next).map(cut));
	}
	return shown.join("\n").slice(0, README_SHOWN).trim();
}

/** The part of a long line around its mention, or its start. */
function cut(line: string): string {
	const at = MENTION.exec(line)?.index ?? 0;
	const from = Math.max(0, Math.min(at - LINE_SHOWN / 2, line.length - LINE_SHOWN));
	return line.slice(from, from + LINE_SHOWN).trim();
}
