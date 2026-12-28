import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { gitHub } from "../collect/github.ts";
import { Problem } from "../collect/problem.ts";
import type { Run } from "../collect/run.ts";
import type { RepoFacts } from "../collect/types.ts";

/** `gh` as it answers: a query GitHub answers in part has an exit code of 1, its data on stdout and words on stderr. */
const answering =
	(answer: (args: readonly string[]) => { readonly body: unknown; readonly words?: string }): Run =>
	async (_program, args) => {
		const { body, words = "" } = answer(args);
		return { code: words === "" ? 0 : 1, stdout: Buffer.from(JSON.stringify(body)), stderr: words };
	};
const isGitHub = (error: unknown) => error instanceof Problem && error.kind === "github";
const notFound = (...path: string[]) => ({ type: "NOT_FOUND", path, message: "Could not resolve to a Repository" });
const failed = (...path: string[]) => ({ path, message: "Something went wrong while executing your query." });

describe("what GitHub doesn't answer isn't taken for missing", () => {
	it("a repository: gone only when GitHub says so, else unknown", async () => {
		const gh = gitHub(
			answering(([, , , , , query = ""]) => {
				const aliases = [...query.matchAll(/(\w+):repository\(owner:"ann",name:"(\w+)"\)/g)];
				const errors = aliases.map(([, alias, name]) => (name === "gone" ? notFound(alias!) : failed(alias!)));
				const data = Object.fromEntries(aliases.map(([, alias]) => [alias, null]));
				return { body: { data, errors }, words: "gh: Something went wrong" };
			}),
		);
		assert.deepEqual(
			[...(await gh.facts(["ann/gone", "ann/there"]))],
			[
				["ann/gone", "gone"],
				["ann/there", "unknown"],
			],
		);
	});

	it("a repository whose files came in part", async () => {
		const gh = gitHub(
			answering(() => ({
				body: { data: { r: { f0: { text: "one" }, f1: null } }, errors: [failed("r", "f1")] },
				words: "gh: Something went wrong",
			})),
		);
		await assert.rejects(gh.texts("ann/one", ["a", "b"]), isGitHub);
	});

	it("a list of files GitHub refuses, or cuts short", async () => {
		const refusing = gitHub(answering(() => ({ body: { message: "Not Found" }, words: "gh: Not Found (HTTP 404)" })));
		await assert.rejects(refusing.tree("ann/one", "abc"), isGitHub);
		const cutting = gitHub(answering(() => ({ body: { sha: "abc", tree: [], truncated: true } })));
		await assert.rejects(cutting.tree("ann/one", "abc"), isGitHub);
	});

	it("a search", async () => {
		const gh = gitHub(
			answering(() => ({ body: { data: { search: null }, errors: [failed("search")] }, words: "gh: x" })),
		);
		await assert.rejects(gh.searchRepos("pi-roam", null), isGitHub);
	});

	it("how far a fork has moved on: unknown, not nothing", async () => {
		const fork = { parent: { repo: "ann/one", branch: "main" }, owner: "ben", branch: "main" } as RepoFacts;
		const gh = gitHub(
			answering(() => ({ body: { data: { r: null }, errors: [failed("r")] }, words: "gh: Something went wrong" })),
		);
		assert.equal(await gh.ahead(fork), null);
	});
});
