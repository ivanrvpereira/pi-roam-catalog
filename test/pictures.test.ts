import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { runProgram } from "../collect/run.ts";
import { updaterAt } from "../collect/update.ts";
import { webpPictures } from "../collect/webp.ts";
import { PNG, plugin, readCatalog, type World, world } from "./world.ts";

let w: World;
afterEach(() => w?.close());

const LONG = `${"long-folder-name/".repeat(20)}docs`;

describe("a picture that can't be used is left out, with a note, and the entry stays", () => {
	const pictures = webpPictures(runProgram);
	const cases: Record<string, Uint8Array> = {
		"a PNG that ends after its first bytes": PNG.subarray(0, 12),
		"a PNG that says it is huge": withSize(PNG, 50_000, 50_000),
		"a GIF that says it is huge": gif(60_000, 60_000, 1),
		"a GIF whose frame is larger than it says": gif(10, 10, 1, 60_000),
		"a GIF with frames without end": gif(400, 300, 5_000),
		"a GIF that is broken": gif(400, 300, 3).subarray(0, 30),
		"a WebP that is none": Buffer.from("RIFF\x04\x00\x00\x00WEBPnothing"),
	};
	for (const [what, bytes] of Object.entries(cases))
		it(what, async () => {
			w = world(plugin("ann/one", { files: { "docs/screenshot.png": "a picture" } }));
			const asked: string[] = [];
			const run: typeof runProgram = (program, ...rest) => {
				asked.push(program);
				return runProgram(program, ...rest);
			};
			const tools = { ...w.tools(), pictures: webpPictures(run), fetchPicture: async () => bytes };
			const result = await updaterAt(w.folder.root, tools).update("someone/catalogue");
			assert.deepEqual([result.failures, readCatalog(w).map(({ images }) => images)], [[], [[]]]);
			assert.match(JSON.stringify(result.notes), /ann\/one.*screenshot\.png/);
			if (/huge|larger|without end/.test(what)) assert.deepEqual(asked, []);
		});

	it("one that takes too long to convert", async () => {
		w = world(plugin("ann/one", { files: { "docs/screenshot.png": "a picture" } }));
		const slow = webpPictures((_program, _args, options) =>
			runProgram("sleep", ["30"], { ...options, timeoutMs: 50 }),
		);
		const tools = { ...w.tools(), pictures: slow, fetchPicture: async () => gif(400, 300, 2) };
		const result = await updaterAt(w.folder.root, tools).update("someone/catalogue");
		assert.deepEqual([result.failures, readCatalog(w).length], [[], 1]);
		assert.match(JSON.stringify(result.notes), /too long/);
	});

	it("while a sound animation is taken", async () => {
		const measured = await pictures.measure(gif(400, 300, 3), "gif");
		assert.deepEqual(measured, { width: 400, height: 300, frames: 3, pieces: false });
		assert.notEqual(await pictures.still(gif(400, 300, 3), "gif"), null);
	});
});

it("a picture deep in folders gets a file name that systems take", async () => {
	w = world(
		plugin("ann/one", {
			files: {
				[`${LONG}/plugin.json`]: JSON.stringify({ name: "ann.deep", title: "Deep" }),
				[`${LONG}/docs/screenshot.png`]: "a picture",
			},
		}),
	);
	const { failures } = await updaterAt(w.folder.root, w.tools()).update("someone/catalogue");
	const deep = readCatalog(w).find(({ title }) => title === "Deep");
	assert.deepEqual([failures, deep?.images.length], [[], 1]);
});

it("a picture GitHub doesn't hand over now keeps the one there was, and is asked for again", async () => {
	w = world(plugin("ann/one", { files: { "docs/screenshot.png": "a picture" } }));
	await updaterAt(w.folder.root, w.tools()).update("someone/catalogue");
	const before = readCatalog(w)[0]!.images;
	assert.equal(before.length, 1);
	w.repos[0]!.files["docs/screenshot.png"] = "a newer picture";
	const fetchPicture = async () => {
		throw new Error("HTTP 503");
	};
	const result = await updaterAt(w.folder.root, { ...w.tools(), fetchPicture }).update("someone/catalogue");
	assert.deepEqual([result.failures, readCatalog(w)[0]!.images], [[], before]);
	assert.match(JSON.stringify(result.notes), /HTTP 503/);
	const newer = Buffer.from(PNG);
	newer[100] = 1;
	await updaterAt(w.folder.root, { ...w.tools(), fetchPicture: async () => newer }).update("someone/catalogue");
	assert.notDeepEqual(readCatalog(w)[0]!.images, before);
});

function withSize(png: Buffer, width: number, height: number): Buffer {
	const changed = Buffer.from(png);
	changed.writeUInt32BE(width, 16);
	changed.writeUInt32BE(height, 20);
	return changed;
}

/** A GIF whose frames paint one dot in turn black and white, each frame said to be `side` wide and high. */
function gif(width: number, height: number, frames: number, side = 1): Buffer {
	const u16 = (value: number) => [value & 0xff, value >> 8];
	const head = [...Buffer.from("GIF89a"), ...u16(width), ...u16(height), 0x80, 0, 0, 0, 0, 0, 255, 255, 255];
	const frame = (at: number) => [0x2c, 0, 0, 0, 0, ...u16(side), ...u16(side), 0, 2, 2, at % 2 ? 0x44 : 0x4c, 0x01, 0];
	return Buffer.from([...head, ...Array.from({ length: frames }, (_, at) => frame(at)).flat(), 0x3b]);
}
