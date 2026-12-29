import {
	type Api,
	type Ctx,
	type JsonValue,
	type Model,
	type PiRoamPrincipal,
	type Provider,
	type Self,
	until,
} from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { ModelProvider, SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { normalizeContext, Things, thingAs } from "@earendil-works/pi-roam/v1/server";
import { ModelProviderTypes, redactedAnswer } from "@earendil-works/pi-roam/v1/server/providers";
import type { AskDecider } from "../collect/decider.ts";
import type { AskModel } from "../collect/questions.ts";

const ANSWER_WITHIN_MS = 5 * 60_000;
const DECISION_WITHIN_MS = 60_000;

type Context = Ctx<PiRoamPrincipal>;
type DecisionModel = Parameters<NonNullable<Provider<Api>["classify"]>>[0];
type Chosen = Pick<ModelChoice, "provider" | "model">;
/** A model as its provider defines it, and what a request to it takes. */
type Reached = {
	readonly code: Provider<Api>;
	readonly definition: JsonValue;
	readonly baseUrl: string | undefined;
	readonly apiKey: string | undefined;
	readonly options: {
		readonly apiKey?: string;
		readonly headers?: Record<string, string | null>;
		readonly env?: Record<string, string>;
		readonly signal: AbortSignal;
	};
};

export type ModelAskers = {
	/**
	 * Asks a model one question through the Pi's own sign-in: a system text and a user text, no tools and no session, so
	 * nothing in the question can act. Only the text of the answer comes back.
	 */
	readonly model: (choice: ModelChoice, ctx: Context) => AskModel;
	/** Asks decision model `model` of the first provider that offers it, through the Pi's own sign-in as well. */
	readonly decider: (model: string, ctx: Context) => AskDecider;
};

export function modelAskers(self: Self<PiRoamPrincipal>): ModelAskers {
	const requestCode = self.registry(ModelProviderTypes);
	const asProvider = thingAs(self, ModelProvider);
	const modelsOf = async (ctx: Context) => {
		const workspace = await (await ctx.get(Things, {})).pi({}, ctx);
		const models = await ctx.get(SessionModels, { workspace, agents: "new" });
		await until(models.complete, (complete) => complete, ctx);
		return { workspace, models };
	};
	const reach = async <T>(
		choose: (models: Awaited<ReturnType<typeof modelsOf>>["models"]) => Promise<Chosen>,
		withinMs: number,
		ctx: Context,
		use: (reached: Reached) => Promise<T>,
	): Promise<T> => {
		const { workspace, models } = await modelsOf(ctx);
		const { provider: thing, model } = await choose(models);
		const definition = (await models.definition!({ provider: thing, model }, ctx)) as JsonValue;
		const provider = await asProvider({ workspace, thing }, ctx);
		try {
			const { providerType, providerName } = provider.info.value;
			const code = await requestCode.value.get(providerType)?.value.load();
			if (code === undefined) throw new Error(`${providerName} can only be used in sessions`);
			const { auth, env } = await provider.authorize!({}, ctx);
			const limit = AbortSignal.timeout(withinMs);
			return await use({
				code,
				definition,
				baseUrl: auth.baseUrl,
				apiKey: auth.apiKey,
				options: {
					...(auth.apiKey === undefined ? {} : { apiKey: auth.apiKey }),
					...(auth.headers === undefined ? {} : { headers: auth.headers }),
					...(env === undefined ? {} : { env }),
					signal: ctx.abortSignal === undefined ? limit : AbortSignal.any([ctx.abortSignal, limit]),
				},
			});
		} finally {
			provider.release();
		}
	};

	return {
		model:
			(choice, ctx) =>
			({ system, user }) =>
				reach(
					async () => choice,
					ANSWER_WITHIN_MS,
					ctx,
					async ({ code, definition, baseUrl, apiKey, options }) => {
						// pi-ai's model as its provider's kind defines it: `SessionModels` types it as unknown JSON.
						const model = definition as unknown as Model<Api>;
						const answer = await code
							.streamSimple(
								{ ...model, provider: code.id, baseUrl: baseUrl ?? model.baseUrl },
								normalizeContext({
									systemPrompt: system,
									messages: [{ role: "user", content: user, timestamp: Date.now() }],
								}),
								{
									...options,
									...(choice.thinking === "off" ? {} : { reasoning: choice.thinking }),
									cacheRetention: "none",
								},
							)
							.result();
						ctx.abortSignal?.throwIfAborted();
						if (answer.stopReason !== "stop")
							throw new Error(
								redactedAnswer(answer.errorMessage ?? `ended early (${answer.stopReason})`, apiKey ?? ""),
							);
						return answer.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
					},
				),
		decider:
			(id, ctx) =>
			({ state, questions }) =>
				reach(
					async (models) => {
						for (const { provider, models: offered } of await models.typed!({ type: "classifier" }, ctx)) {
							const found = offered.find(({ model }) => model === id);
							if (found !== undefined) return { provider, model: found.model };
						}
						throw new Error(`no model provider of this Pi offers ${id}`);
					},
					DECISION_WITHIN_MS,
					ctx,
					async ({ code, definition, baseUrl, apiKey, options }) => {
						const model = definition as unknown as DecisionModel;
						if (code.classify === undefined) throw new Error(`${code.name} has no decision models`);
						const { stopReason, errorMessage, answers } = await code.classify(
							{ ...model, provider: code.id, baseUrl: baseUrl ?? model.baseUrl },
							{ state: { ...state }, questions: { ...questions } },
							options,
						);
						ctx.abortSignal?.throwIfAborted();
						if (stopReason !== "stop")
							throw new Error(redactedAnswer(errorMessage ?? `ended early (${stopReason})`, apiKey ?? ""));
						return Object.fromEntries(
							Object.entries(answers).flatMap(([question, answer]) =>
								answer.type === "bool" ? [[question, answer.probability]] : [],
							),
						);
					},
				),
	};
}
