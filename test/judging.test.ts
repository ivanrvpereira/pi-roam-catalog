import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { isRepoRemoved, NO_CURATION, type Removal } from "../collect/curation.ts";
import type { RelatedQuestion } from "../collect/types.ts";

const read = <T>(path: string): T => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8")) as T;

/** What is known of a repository whose README nobody kept. */
type Partly = Omit<RelatedQuestion, "readme">;
/**
 * Real repositories of December 2026 that only a model or a person can judge: 60 with a clear answer, and those that
 * wait for a person's.
 */
type Judging = {
	readonly yes: readonly RelatedQuestion[];
	readonly no: readonly Partly[];
	readonly toLabel: readonly Partly[];
};

describe("the set of repositories to judge", () => {
	const { yes, no, toLabel } = read<Judging>("judging.json");
	const all = [...yes, ...no, ...toLabel];

	it("has every repository once, and as many related as unrelated ones", () => {
		assert.deepEqual([yes.length, no.length], [30, 30]);
		assert.equal(new Set(all.map(({ repo }) => repo.toLowerCase())).size, all.length);
	});

	it("holds none that was removed", () => {
		const curation = { ...NO_CURATION, removed: read<Removal[]>("../curation/removed.json") };
		assert.deepEqual(
			all.filter(({ repo }) => isRepoRemoved(curation, repo)).map(({ repo }) => repo),
			[],
		);
	});
});
