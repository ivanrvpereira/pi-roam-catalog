// `node test/hostile.ts <name>` lets one of the hostile repositories below go through a whole run and prints its result.
import { TEXT_MAX } from "../collect/fetch.ts";
import { updaterAt } from "../collect/update.ts";
import { inFolder, plugin, readCatalog, suite, world } from "./world.ts";

const PLUGINS = 40;

/** `part` over and over, as long as a file may be that is read at all. */
const filled = (part: string, end = ""): string =>
	part.repeat(Math.ceil(TEXT_MAX / part.length)).slice(0, TEXT_MAX - 1 - end.length) + end;
const spaces = (before: string, after: string): string =>
	before + " ".repeat(TEXT_MAX - 1 - before.length - after.length) + after;

type Files = Record<string, string>;
const inFolders = (count: number, folder: (at: number) => string, more: object = {}): Files =>
	Object.assign({}, ...Array.from({ length: count }, (_, at) => inFolder(folder(at), `eve.p${at}`, more)));
const some = inFolders(PLUGINS, (at) => `ab${at || ""}`);
const names = Array.from({ length: 200 }, (_, at) => `\`eve.p${at}\` plugins/p${at}/`).join(" ");
const pictures = (count: number): Files =>
	Object.fromEntries(Array.from({ length: count }, (_, at) => [`docs/screens/p${at}.png`, `${at}`]));

const readmes: Record<string, string> = {
	"an install command for a folder, with spaces up to a line's odd end": spaces("plugin install ./x", "\ry"),
	"an install command with spaces up to a line's odd end": spaces("plugin install x", "\ry"),
	"install commands without end": filled("plugin install "),
	"a line that names a folder over and over": filled("ab"),
	"a line that names a folder over and over, with an end": filled("ab", "ab/"),
	"a line of a folder's name and slash": filled("ab/"),
	"headings alone": filled("# ab1\n"),
	"headings within headings": filled("# ab\n## ab1\n### ab2\n#### ab3\n"),
	"a heading of spaces": spaces("#", "\rx"),
	"pictures that begin": filled("!["),
	"pictures that begin in brackets": filled(`${"![".repeat(149)}]`),
	"pictures that hold brackets": filled(`![${"[]".repeat(140)}`),
	"pictures without an end": filled("![]("),
	"pictures whose title has no end": filled("![](a "),
	"pictures by names that aren't there": filled("![a][b]"),
	"named addresses": filled("[a]:\n"),
	"picture tags without an end": filled("<img "),
	"picture tags with a long width": filled(`<img src="a" width="${"1".repeat(1950)}%">`),
	"picture tags with many texts": filled(`<img src="a" ${"alt='alt=\"".repeat(150)}>`),
	"pictures of its own": filled("![a](https://raw.githubusercontent.com/eve/odd/main/docs/x.png)"),
	"addresses in backticks": filled("`https://github.com/"),
	"line ends alone": filled("\n"),
	"spaces alone": filled(" "),
	"every plugin's name in every line": filled(`${names}\n`),
};
const manifests: Record<string, object> = {
	"a licence of spaces": { license: spaces("MIT", "x") },
	"a description like the start of signed tokens": { description: filled("-eyJ") },
	"a description like the start of addresses": { description: filled("a.") },
	"a title without end": { title: filled("ab1 ") },
	"a name without end": { name: filled("ab1.") },
	"a version of spaces": { version: spaces("1", "\r1") },
};
/** What is in the repository, by what is hostile about it. */
export const repositories: Record<string, Files> = {
	...Object.fromEntries(
		Object.entries(readmes).map(([what, readme]) => [
			`a README of ${what}`,
			{ ...some, "README.md": `# Tools\n## ab2\n${readme}`, "ab1/README.md": readme },
		]),
	),
	...Object.fromEntries(
		Object.entries(manifests).map(([what, more]) => [
			`plugins with ${what}`,
			{
				...inFolders(7, (at) => `ab${at}`, more),
				"package.json": JSON.stringify({ peerDependencies: { "@earendil-works/pi-roam": "*" }, ...more }),
			},
		]),
	),
	"thousands of plugins, and a README about all": {
		...inFolders(5_000, (at) => `plugins/p${at}`),
		"README.md": filled(`${names}\n`),
	},
	"plugins that each have a README of the largest size": {
		...some,
		...Object.fromEntries(
			Array.from({ length: PLUGINS }, (_, at) => [`ab${at || ""}/README.md`, filled(`![${at}[]`)]),
		),
	},
	"tens of thousands of pictures": {
		...inFolders(200, (at) => `plugins/p${at}`),
		...pictures(50_000),
		"README.md": readmes["pictures of its own"]!,
	},
	"a list of plugins that matches slowly": {
		...inFolders(500, (at) => `${"a".repeat(480)}${at}`),
		"package.json": JSON.stringify({
			chord: { plugins: Array.from({ length: 5_000 }, (_, at) => `${"*a".repeat(80)}${at}*`) },
		}),
	},
	"a list of plugins of globs in globs": {
		...inFolders(200, (at) => `p${at}/${"a/".repeat(240)}x`),
		"package.json": JSON.stringify({
			chord: { plugins: Array.from({ length: 50 }, () => `${"**/*/".repeat(35)}y`) },
		}),
	},
	"a README of mentions, and nothing else that says what it is": {
		...some,
		"package.json": "{}",
		"README.md": filled("pi-roam pi "),
	},
	"a README of lines with mentions, and nothing else that says what it is": {
		...some,
		"package.json": "{}",
		"README.md": filled("pi-roam\n\n\n"),
	},
	"folders in folders without end": {
		...inFolders(200, (at) => `p${at}/${"a/".repeat(240)}x`),
		...Object.fromEntries(Array.from({ length: 200 }, (_, at) => [`p${at}/${"a/".repeat(200)}README.md`, "# Deep"])),
	},
};

const [name] = process.argv.slice(2);
if (import.meta.main && name !== undefined) {
	const w = world(plugin("ann/kept"), suite("eve/odd", repositories[name]!));
	try {
		const { failures } = await updaterAt(w.folder.root, w.tools()).update("someone/catalogue");
		const isKept = readCatalog(w).some(({ id }) => id === "ann/kept#");
		process.stdout.write(JSON.stringify({ failures, isKept }));
	} finally {
		w.close();
	}
}
