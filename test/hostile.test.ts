import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { repositories } from "./hostile.ts";

const RUN = fileURLToPath(new URL("hostile.ts", import.meta.url));
const LIMIT_MS = 10_000;
/** Holds what a run that had to be ended leaves behind. */
const place = mkdtempSync(join(tmpdir(), "catalog-hostile-"));
after(() => rmSync(place, { recursive: true, force: true }));

/** Each in a process of its own: one that is frozen can't stop itself. */
describe("a repository made to take long is dealt with in time, with", { concurrency: 4 }, () => {
	for (const what of Object.keys(repositories))
		it(what, async () => {
			const { stdout } = await promisify(execFile)(process.execPath, [RUN, what], {
				timeout: LIMIT_MS,
				killSignal: "SIGKILL",
				env: { ...process.env, TMPDIR: place },
			});
			assert.deepEqual(JSON.parse(stdout), { failures: [], isKept: true });
		});
});
