import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type Asking, type AskModel, askAll, summaryOf } from "../collect/questions.ts";
import type { Answer } from "../collect/types.ts";

const good = {
	category: "Git & code review",
	summary: "Shows open pull requests beside a session.",
	tags: ["github", "review"],
};
const question = (title: string) => ({
	type: "plugin" as const,
	title,
	description: "",
	hint: "",
	pictures: [],
	readme: "",
});

describe("a model's description is taken only if it", () => {
	const refused: Record<string, object> = {
		"names a category there is": { category: "Git" },
		"has at most 55 words": { summary: "word ".repeat(56) },
		"leads nowhere": { summary: "Install it from https://example.com now." },
		"has no markup": { summary: "Shows <img src=x> in a session." },
		"has 2 to 5 tags people would search for": { tags: ["plugin", "github"] },
	};
	for (const [rule, change] of Object.entries(refused))
		it(rule, () => {
			assert.deepEqual(summaryOf(good), good);
			assert.equal(summaryOf({ ...good, ...change }), null);
		});
});

describe("asking a model", () => {
	const asking = (ask: AskModel, more: Partial<Asking<Answer>> = {}, titles = ["a", "b", "c"]) => {
		const answers = new Map<number, Answer>();
		const answered = (at: number, answer: Answer) => void answers.set(at, answer);
		const how = { ask, accept: summaryOf, answered, mayAsk: () => true, signal: undefined, ...more };
		return { answers, failure: askAll("summary", titles.map(question), how) };
	};
	const titleIn = (user: string): string => (JSON.parse(user) as { title: string }).title;

	it("is about one text at a time, once more where the answer is of no use", async () => {
		const asked: string[] = [];
		const { answers, failure } = asking(async ({ user }) => {
			const title = titleIn(user);
			asked.push(title);
			const isGood = title === "a" || (title === "b" && asked.length > 3);
			return isGood ? `Here you are:\n${JSON.stringify(good)}` : "I'd rather not.";
		});
		assert.equal(await failure, null);
		assert.deepEqual(asked, ["a", "b", "c", "b", "c"]);
		assert.deepEqual([...answers.keys()], [0, 1]);
	});

	it("ends when the run is stopped, whatever error the model's code then throws", async () => {
		const stopped = new AbortController();
		const { failure } = asking(
			async () => {
				stopped.abort(new Error("the server stops"));
				throw new Error("released");
			},
			{ signal: stopped.signal },
		);
		await assert.rejects(failure, /the server stops/);
	});

	it("goes on past one request that fails or takes too long, and says why it failed", async () => {
		const { answers, failure } = asking(async ({ user }) => {
			if (titleIn(user) === "b") throw new DOMException("The operation timed out", "AbortError");
			return JSON.stringify(good);
		});
		assert.equal(await failure, "The operation timed out");
		assert.deepEqual([...answers.keys()], [0, 2]);
	});

	for (const count of [1, 7, 8, 40])
		it(`says why when the model fails for all of ${count}`, async () => {
			const { answers, failure } = asking(
				async () => {
					throw new Error("no credit left");
				},
				{},
				Array.from({ length: count }, (_, at) => `${at}`),
			);
			assert.deepEqual([await failure, answers.size], ["no credit left", 0]);
		});

	it("takes no answer that repeats something like a secret", () => {
		assert.equal(summaryOf({ ...good, summary: `Uses the token ghp_${"a1B2".repeat(9)} for you.` }), null);
	});
});
