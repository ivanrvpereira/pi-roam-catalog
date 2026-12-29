import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";
import { gitHub } from "../collect/github.ts";
import { LOG_FILE, readLog, runLog } from "../collect/log.ts";
import { Problem } from "../collect/problem.ts";
import { type Progress, updaterAt } from "../collect/update.ts";
import { plugin, type World, world } from "./world.ts";

const REPO = "someone/catalogue";
let w: World;
afterEach(() => w.close());
const logged = () => readLog(w.folder, 1000).map(({ text }) => text);
const updateSeen = async (tools = w.tools()) => {
	const seen: Progress[] = [];
	await updaterAt(w.folder.root, tools).update(REPO, (progress) => void seen.push(progress));
	return seen;
};

describe("while a run is at work, one can see", () => {
	it("which stage it is in, how much of it is done and what the model was asked", async () => {
		w = world(plugin("ann/one"), plugin("ann/two"));
		const seen = await updateSeen();
		const stages = [...new Set(seen.map(({ stage }) => stage))];
		assert.deepEqual(stages, ["prepare", "discover", "gate", "judge", "fetch", "describe", "build", "check"]);
		assert.ok(seen.some(({ stage, count }) => stage === "discover" && count > 1));
		const { count, total, asked } = seen.findLast(({ stage }) => stage === "describe")!;
		assert.deepEqual([count, total, asked], [2, 2, 2]);
	});

	it("what isn't complete as soon as it is known", async () => {
		w = world(plugin("ann/one"));
		w.failing.add("file");
		const seen = await updateSeen();
		const { stage, notes } = seen.find(({ notes }) => notes.length > 0)!;
		assert.equal(stage, "discover");
		assert.match(notes[0]!.kind, /pi-roam-directory not read/);
	});

	it("nothing of the run before it", async () => {
		w = world(plugin("ann/one"));
		w.failing.add("file");
		await updateSeen();
		w.failing.clear();
		const seen = await updateSeen();
		assert.deepEqual(
			seen.flatMap(({ notes }) => notes),
			[],
		);
		assert.equal(seen[0]!.asked, 0);
	});
});

describe("the log", () => {
	it("says what was read and described, and why something wasn't", async () => {
		w = world(plugin("ann/one"), plugin("ann/two"));
		const { askModel } = w.tools();
		await updateSeen(
			w.tools(async (prompt) => {
				if (prompt.user.includes("The two")) throw new Error("no credit left");
				return askModel!(prompt);
			}),
		);
		const lines = logged();
		for (const line of [
			"discover: started",
			"read ann/one",
			"described ann/one#",
			"no answer about ann/two#: no credit left",
		])
			assert.ok(lines.includes(line), `${line} in\n${lines.join("\n")}`);
		assert.ok(lines.some((line) => /^check: done in /.test(line)));
	});

	it("is of one run: a new one begins it anew, one that goes on adds to it", async () => {
		w = world(plugin("ann/one"));
		const cutOff = w.tools(async () => {
			throw new Problem("offline");
		});
		await assert.rejects(updaterAt(w.folder.root, cutOff).update(REPO));
		await updateSeen();
		const starts = () => logged().filter((line) => line === "discover: started").length;
		assert.deepEqual([starts(), logged().filter((line) => line === "describe: started").length], [1, 2]);
		await updateSeen();
		assert.deepEqual([starts(), logged().filter((line) => line === "describe: started").length], [1, 1]);
	});

	it("keeps no secret, and nothing of a stranger's text can look like a line of its own", () => {
		w = world();
		const log = runLog(w.folder);
		log.begin(true);
		log.say(`read ann/ghp_${"a1B2".repeat(9)}`);
		log.say("read ann/one\n2026-12-28T10:00:00.000Z published\u202e");
		assert.deepEqual(logged(), [
			"a line is left out: possible secret (GitHub token)",
			"read ann/one 2026-12-28T10:00:00.000Z published",
		]);
	});

	it("is read from its end, whatever else is in the file", () => {
		w = world();
		const log = runLog(w.folder);
		log.begin(true);
		for (let at = 0; at < 5000; at++) log.say(`line ${at}`);
		assert.deepEqual(
			readLog(w.folder, 2).map(({ text }) => text),
			["line 4998", "line 4999"],
		);
		writeFileSync(w.folder.work(LOG_FILE), "nonsense\n\n");
		assert.deepEqual(readLog(w.folder, 2), []);
	});

	it("says that GitHub makes the run wait", async () => {
		w = world();
		const said: string[] = [];
		const limited = async () => ({
			code: 1,
			stdout: Buffer.from(""),
			stderr: "gh: API rate limit exceeded (HTTP 403)",
		});
		const gh = gitHub(
			limited,
			undefined,
			async () => {},
			(text) => said.push(text),
		);
		await assert.rejects(gh.tree("ann/one", "abc"));
		assert.equal(said[0], "GitHub's limit is reached: trying again in 65 s");
	});
});
