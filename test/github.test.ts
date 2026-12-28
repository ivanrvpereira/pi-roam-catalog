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

	it("a list of files GitHub refuses; one it cuts short says so", async () => {
		const refusing = gitHub(answering(() => ({ body: { message: "Not Found" }, words: "gh: Not Found (HTTP 404)" })));
		await assert.rejects(refusing.tree("ann/one", "abc"), isGitHub);
		const cutting = gitHub(answering(() => ({ body: { sha: "abc", tree: [], truncated: true } })));
		assert.equal((await cutting.tree("ann/one", "abc")).isWhole, false);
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

describe("a question that fails again and again", () => {
	const ending = (words: string): Promise<unknown> =>
		gitHub(
			async () => ({ code: 1, stdout: Buffer.from(""), stderr: words }),
			undefined,
			async () => {},
		)
			.tree("ann/one", "abc")
			.catch((error: unknown) => error);
	for (const words of [
		"gh: HTTP 502: Bad Gateway (https://api.github.com/graphql)",
		"gh: We couldn't respond to your request in time. (HTTP 504)",
		"gh: The connection to the database failed: timeout (HTTP 500)",
		'Post "https://api.github.com/graphql": net/http: timeout awaiting response headers',
		'Get "https://api.github.com/repos/ann/one": read tcp 10.0.0.2:5000->140.82.121.5:443: connection reset by peer',
		"gh timed out",
	])
		it(`is about its repository alone: ${words}`, async () => {
			assert.ok(isGitHub(await ending(words)));
		});

	for (const words of [
		"error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com",
		'Post "https://api.github.com/graphql": dial tcp: lookup api.github.com: no such host',
		'Post "https://api.github.com/graphql": dial tcp 140.82.121.5:443: i/o timeout',
		'Get "https://api.github.com/": dial tcp 140.82.121.5:443: connect: network is unreachable',
	])
		it(`ends the run where there is no connection: ${words}`, async () => {
			const error = await ending(words);
			assert.ok(error instanceof Problem && error.kind === "offline");
		});
});
