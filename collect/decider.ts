import type { SummaryQuestion } from "./types.ts";

type YesNo = {
	readonly type: "bool";
	readonly instructions: string;
	readonly criteria: { readonly true: string; readonly false: string };
};
export type Asked = {
	readonly state: Readonly<Record<string, string>>;
	readonly questions: Readonly<Record<string, YesNo>>;
};
/** Asks a decision model yes-or-no questions about `state`: how probable `true` is, by question. It writes no text. */
export type AskDecider = (asked: Asked) => Promise<Readonly<Record<string, number>>>;

/** The decision model `DOUBTED_FROM` was measured with. Another one answers with other probabilities. */
export const DECIDER = "gemini-decision-2";

const QUESTIONS = {
	wrong: {
		type: "bool",
		instructions:
			"`summary` is the catalogue's text about a plugin, written from an older version of its title, description and README. The other fields are the present ones. Is anything the summary says no longer true by the present text? The present README may be cut off, so a statement that merely isn't mentioned any more is not wrong.",
		criteria: {
			true: "A statement in the summary contradicts the present text: another purpose, place, requirement, limit or number of things supported",
			false: "Nothing in the summary contradicts the present text",
		},
	},
	missing: {
		type: "bool",
		instructions:
			"`summary` is the catalogue's text of at most 55 words about a plugin. Does the present title, description or README show a main feature a person choosing plugins would want to know, which the summary leaves out? Settings, install steps, fixes, versions and small details don't count.",
		criteria: { true: "A main feature is left out", false: "The main features are covered" },
	},
} as const satisfies Asked["questions"];

/**
 * From which probability on a description is written anew. Low for what is wrong: a description kept by mistake stays
 * until its entry's text changes again, one written anew for nothing costs a request.
 */
const DOUBTED_FROM: Readonly<Record<keyof typeof QUESTIONS, number>> = { wrong: 0.1, missing: 0.7 };

/** Whether `summary` still says what an entry's present text does. */
export async function stillFits(
	ask: AskDecider,
	summary: string,
	{ title, description, readme }: SummaryQuestion,
): Promise<boolean> {
	const answers = await ask({ state: { summary, title, description, readme }, questions: QUESTIONS });
	return Object.entries(DOUBTED_FROM).every(([question, from]) => {
		const probability = answers[question];
		if (probability === undefined || !(probability >= 0 && probability <= 1)) throw new Error("no usable answer");
		return probability < from;
	});
}
