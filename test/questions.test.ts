import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type AskModel, askAll, summaryOf } from "../collect/questions.ts";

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

it("asks once more for what got no usable answer, and leaves the rest without one", async () => {
	const asked: number[][] = [];
	const model: AskModel = async ({ user }) => {
		const items = (JSON.parse(user).items as { i: number }[]).map(({ i }) => i);
		asked.push(items);
		const answers = items.flatMap((i) => (i === 0 || (i === 1 && asked.length > 1) ? [{ i, ...good }] : []));
		return `Here you are:\n${JSON.stringify({ answers })}`;
	};
	const { answers } = await askAll("summary", ["a", "b", "c"].map(question), summaryOf, model);
	assert.deepEqual(asked, [
		[0, 1, 2],
		[1, 2],
	]);
	assert.deepEqual([...answers.keys()], [0, 1]);
});
