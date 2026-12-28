import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { isRepoRemoved, NO_CURATION, type Removal } from "../collect/curation.ts";
import type { RelatedQuestion } from "../collect/types.ts";

const read = <T>(path: string): T => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8")) as T;

/** What is known of a repository whose README nobody kept. */
type Partly = Omit<RelatedQuestion, "readme">;
/** Real repositories of December 2026 that only a model or a person can judge, by the right answer. */
type Judging = {
	readonly yes: readonly RelatedQuestion[];
	readonly no: readonly Partly[];
	/** Those that took a person: kept apart, so that how often a model is right about them can be told on its own. */
	readonly hard: { readonly evidence: string; readonly yes: readonly Partly[]; readonly no: readonly Partly[] };
};

describe("the set of repositories to judge", () => {
	const { yes, no, hard } = read<Judging>("judging.json");
	const all = [...yes, ...no, ...hard.yes, ...hard.no];

	it("has every repository once, and as many clear related as unrelated ones", () => {
		assert.deepEqual([yes.length, no.length], [30, 30]);
		assert.deepEqual([hard.yes.length, hard.no.length], [15, 16]);
		assert.equal(new Set(all.map(({ repo }) => repo.toLowerCase())).size, all.length);
	});

	it("says that the evidence of the hard ones is incomplete, and holds no README lines for them", () => {
		assert.match(hard.evidence, /^Incomplete/);
		assert.ok([...hard.yes, ...hard.no].every((question) => !("readme" in question)));
	});

	it("holds none that was removed", () => {
		const curation = { ...NO_CURATION, removed: read<Removal[]>("../curation/removed.json") };
		assert.deepEqual(
			all.filter(({ repo }) => isRepoRemoved(curation, repo)).map(({ repo }) => repo),
			[],
		);
	});
});
