import { type Api, type Ctx, type Model, type PiRoamPrincipal, type Self, until } from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { ModelProvider, SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { normalizeContext, Things, thingAs } from "@earendil-works/pi-roam/v1/server";
import { ModelProviderTypes, redactedAnswer } from "@earendil-works/pi-roam/v1/server/providers";
import type { AskModel } from "../collect/questions.ts";

const ANSWER_WITHIN_MS = 5 * 60_000;

export type ModelAsker = (choice: ModelChoice, ctx: Ctx<PiRoamPrincipal>) => AskModel;

/**
 * Asks a model one question through the Pi's own sign-in: a system text and a user text, no tools and no session, so
 * nothing in the question can act. Only the text of the answer comes back.
 */
export function modelAsker(self: Self<PiRoamPrincipal>): ModelAsker {
	const requestCode = self.registry(ModelProviderTypes);
	const asProvider = thingAs(self, ModelProvider);
	return (choice, ctx) =>
		async ({ system, user }) => {
			const workspace = await (await ctx.get(Things, {})).pi({}, ctx);
			const models = await ctx.get(SessionModels, { workspace, agents: "new" });
			await until(models.complete, (complete) => complete, ctx);
			// pi-ai's model as its provider's kind defines it: `SessionModels` types it as unknown JSON.
			const model = (await models.definition!(
				{ provider: choice.provider, model: choice.model },
				ctx,
			)) as Model<Api>;
			const provider = await asProvider({ workspace, thing: choice.provider }, ctx);
			try {
				const { providerType, providerName } = provider.info.value;
				const code = await requestCode.value.get(providerType)?.value.load();
				if (code === undefined) throw new Error(`${providerName} can only be used in sessions`);
				const { auth, env } = await provider.authorize!({}, ctx);
				const limit = AbortSignal.timeout(ANSWER_WITHIN_MS);
				const answer = await code
					.streamSimple(
						{ ...model, provider: code.id, baseUrl: auth.baseUrl ?? model.baseUrl },
						normalizeContext({
							systemPrompt: system,
							messages: [{ role: "user", content: user, timestamp: Date.now() }],
						}),
						{
							...(auth.apiKey === undefined ? {} : { apiKey: auth.apiKey }),
							...(auth.headers === undefined ? {} : { headers: auth.headers }),
							...(env === undefined ? {} : { env }),
							...(choice.thinking === "off" ? {} : { reasoning: choice.thinking }),
							signal: ctx.abortSignal === undefined ? limit : AbortSignal.any([ctx.abortSignal, limit]),
							cacheRetention: "none",
						},
					)
					.result();
				ctx.abortSignal?.throwIfAborted();
				if (answer.stopReason !== "stop")
					throw new Error(
						redactedAnswer(answer.errorMessage ?? `ended early (${answer.stopReason})`, auth.apiKey ?? ""),
					);
				return answer.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
			} finally {
				provider.release();
			}
		};
}
