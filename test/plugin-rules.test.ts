import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";
import type { Excluded } from "../collect/types.ts";
import { updaterAt } from "../collect/update.ts";
import { curate, inFolder, manifest, plugin, type Repo, readCatalog, suite, type World, world } from "./world.ts";

let w: World;
afterEach(() => w.close());

const update = () => updaterAt(w.folder.root, w.tools()).update("someone/catalogue");
/** The plugins listed of one repository, and why its others are not, by folder. */
async function outcomeOf(repo: Repo) {
	w = world(repo);
	curate(w, "repos.json", { related: { [repo.repo]: "yes" } });
	await update();
	const entries = readCatalog(w).filter(({ type }) => type === "plugin");
	const excluded: Excluded[] = JSON.parse(readFileSync(w.folder.site("data", "excluded.json"), "utf8"));
	return {
		listed: entries.map(({ path }) => path),
		reasons: Object.fromEntries(excluded.map(({ path, reason }) => [path, reason])),
	};
}
const listing = (...plugins: unknown[]) => ({
	"package.json": JSON.stringify({ peerDependencies: { "@earendil-works/pi-roam": "*" }, chord: { plugins } }),
});

describe("a plugin.json that Pi Roam refuses is no plugin", () => {
	const refused: Record<string, string> = {
		"name missing": manifest("x", { name: undefined }),
		"name not allowed": manifest("Ann_One"),
		"version missing": manifest("ann.one", { version: undefined }),
		"title missing": manifest("ann.one", { title: undefined }),
		"title without a text": manifest("ann.one", { title: " " }),
		"title longer than 200 characters": manifest("ann.one", { title: "a".repeat(201) }),
		"description missing": manifest("ann.one", { description: undefined }),
		"icon not a text": manifest("ann.one", { icon: null }),
		"requires not a list of plugin names": manifest("ann.one", { requires: ["ann.two", "ann.two"] }),
		"default neither on nor off": manifest("ann.one", { default: true }),
		"larger than 16 KiB": manifest("ann.one", { more: "a".repeat(16_384) }),
		"not a JSON object": "[1]",
	};
	for (const [why, text] of Object.entries(refused))
		it(why, async () => {
			const files = { ...inFolder("good", "ann.good"), "bad/plugin.json": text, "bad/server.ts": "" };
			assert.deepEqual(await outcomeOf(suite("ann/tools", files)), {
				listed: ["good"],
				reasons: { bad: `Pi Roam refuses its plugin.json (${why})` },
			});
		});

	it("but one with an unknown field or icon is", async () => {
		const files = inFolder("one", "ann.one", { colour: "red", icon: "nothing_like_it", title: "é".repeat(200) });
		assert.deepEqual(await outcomeOf(suite("ann/tools", files)), { listed: ["one"], reasons: {} });
	});
});

describe("a repository's package.json says which folders are plugins", () => {
	const folders = Object.assign(
		{},
		...["plugins/one", "plugins/two", "evals/deep/provider", "extra"].map((path, at) => inFolder(path, `ann.p${at}`)),
	);
	const cases: Record<string, readonly [plugins: readonly string[], listed: readonly string[]]> = {
		"by paths": [
			["./plugins/two/", "extra"],
			["extra", "plugins/two"],
		],
		"by a glob for one level": [["plugins/*"], ["plugins/one", "plugins/two"]],
		"by a glob for all levels": [
			["evals/**", "**/one"],
			["evals/deep/provider", "plugins/one"],
		],
		"with exceptions": [
			["plugins/*", "extra", "!plugins/t?o"],
			["extra", "plugins/one"],
		],
	};
	for (const [what, [plugins, listed]] of Object.entries(cases))
		it(what, async () => {
			const outcome = await outcomeOf(suite("ann/tools", { ...folders, ...listing(...plugins) }));
			assert.deepEqual(outcome.listed, listed);
			assert.deepEqual(
				new Set(Object.values(outcome.reasons)),
				new Set(["not one of the plugins the repository's package.json lists"]),
			);
			assert.equal(Object.keys(outcome.reasons).length, 4 - listed.length);
		});

	it("where an exception that ends in a slash excepts nothing", async () => {
		const outcome = await outcomeOf(suite("ann/tools", { ...folders, ...listing("plugins/*", "!plugins/two/") }));
		assert.deepEqual(outcome.listed, ["plugins/one", "plugins/two"]);
	});

	it("and where it says nothing, or in a way only Pi Roam can read, every folder counts", async () => {
		for (const said of [{}, listing("{plugins,evals}/*")]) {
			assert.equal((await outcomeOf(suite("ann/tools", { ...folders, ...said }))).listed.length, 4);
			w.close();
		}
	});

	it("and where Pi Roam can't read it, none does", async () => {
		const reason = "Pi Roam can't read which plugins the repository's package.json lists";
		for (const text of ["{", '{"chord":{"plugins":"plugins/*"}}', '{"chord":{"plugins":[1]}}']) {
			const { listed, reasons } = await outcomeOf(
				suite("ann/tools", { ...folders, "package.json": text }, { description: "Tools" }),
			);
			assert.deepEqual([listed, new Set(Object.values(reasons))], [[], new Set([reason])], text);
			w.close();
		}
	});
});

describe("a part of a plugin is no plugin of its own", () => {
	it("in a folder below it", async () => {
		const files = { ...inFolder("mail", "ann.mail"), ...inFolder("mail/packs/gmail", "ann.gmail") };
		assert.deepEqual(await outcomeOf(suite("ann/tools", files)), {
			listed: ["mail"],
			reasons: { "mail/packs/gmail": "part of another plugin" },
		});
	});

	it("below a repository that is one plugin", async () => {
		assert.deepEqual(await outcomeOf(plugin("ann/tools", { files: inFolder("extra", "ann.extra") })), {
			listed: [""],
			reasons: { extra: "part of another plugin" },
		});
	});

	it("except that a copy of a built-in plugin is named as one, also without a version", async () => {
		const files = { ...inFolder("mail", "ann.mail"), ...inFolder("tools", "pi.tools", { version: undefined }) };
		const { reasons } = await outcomeOf(suite("ann/tools", files));
		assert.deepEqual(reasons, { tools: "copy of one of Pi's built-in plugins" });
	});

	it("and says nothing of the plugin where that was removed", async () => {
		w = world(suite("ann/tools", { ...inFolder("mail", "ann.mail"), ...inFolder("mail/gmail", "ann.gmail") }));
		curate(w, "removed.json", [{ repo: "ann/tools", path: "mail", why: "asked by the author" }]);
		await update();
		assert.equal(readFileSync(w.folder.site("data", "excluded.json"), "utf8"), "[]\n");
	});
});

describe("a plugin has code that Pi Roam runs", () => {
	const NO_CODE = "no code Pi Roam runs: no server, worker or web file";
	const only = (...files: string[]) => ({
		"one/plugin.json": manifest("ann.one"),
		...Object.fromEntries(files.map((file) => [file, ""])),
	});
	/** Every name Pi Roam 1.12.0 (`KINDS`) and Chord (`FACET_EXTENSIONS`) take. */
	const kinds = ["server", "worker", "web"];
	const extensions = ["ts", "tsx", "js", "mjs"];
	const names = kinds.flatMap((kind) => extensions.map((extension) => `${kind}.${extension}`));
	for (const name of names)
		it(`in ${name}, at the top of a repository, of a folder, or in src of either`, async () => {
			for (const folder of ["", "one"])
				for (const file of [name, `src/${name}`]) {
					const path = (inside: string) => (folder === "" ? inside : `${folder}/${inside}`);
					const files = { [path("plugin.json")]: manifest("ann.one"), [path(file)]: "" };
					assert.deepEqual((await outcomeOf(suite("ann/tools", files))).listed, [folder], path(file));
					w.close();
				}
		});

	it("in any of these at the top of a folder that the repository lists, not in its src", async () => {
		for (const name of names) {
			const listed = { ...only(`one/${name}`), ...listing("one") };
			assert.deepEqual((await outcomeOf(suite("ann/tools", listed))).listed, ["one"], name);
			w.close();
			const files = { ...only(`one/src/${name}`), ...listing("one") };
			assert.equal((await outcomeOf(suite("ann/tools", files))).reasons.one, NO_CODE, name);
			w.close();
		}
	});

	it("and is left out without", async () => {
		for (const file of [
			"one/index.ts",
			"one/plugin.ts",
			"one/tui.ts",
			"one/server.py",
			"one/server.mts",
			"one/web.jsx",
			"one/worker.cjs",
			"one/contract.web.ts",
			"one/Server.ts",
			"one/server.ts/index.ts",
			"one/lib/server.ts",
			"one/src/lib/server.ts",
			"server.ts",
		]) {
			assert.deepEqual((await outcomeOf(suite("ann/tools", only(file)))).reasons.one, NO_CODE, file);
			w.close();
		}
	});

	it("each kind once: Pi Roam refuses two files of one kind, but not one at the top beside one in src", async () => {
		const twice = await outcomeOf(suite("ann/tools", only("one/server.ts", "one/server.js", "one/web.tsx")));
		assert.equal(twice.reasons.one, "two server, worker or web files of one kind");
		w.close();
		const apart = await outcomeOf(
			suite("ann/tools", only("one/server.ts", "one/src/server.js", "one/src/server.ts")),
		);
		assert.deepEqual(apart.listed, ["one"]);
	});

	it("which is looked for again in a repository read before that was noted", async () => {
		w = world(suite("ann/tools", { ...inFolder("two", "ann.two"), ...only() }));
		await update();
		const file = w.folder.work("repos", "ann__tools.json");
		const { facets: _, ...older } = JSON.parse(readFileSync(file, "utf8"));
		writeFileSync(file, JSON.stringify(older));
		w.failing.add("tree ann/tools");
		await update();
		assert.deepEqual(
			readCatalog(w).map(({ path }) => path),
			["one", "two"],
		);
		w.failing.clear();
		await update();
		assert.deepEqual(
			readCatalog(w).map(({ path }) => path),
			["two"],
		);
	});
});
