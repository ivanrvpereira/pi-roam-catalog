import { type Api, defineFacet, type KindName, type Provider } from "@earendil-works/pi-roam/v1";
import type { ModelId, ProviderTypeId } from "@earendil-works/pi-roam/v1/providers";
import { type AssistantMessage, createAssistantMessageEventStream } from "@earendil-works/pi-roam/v1/server";
import { ModelDefinitions, ModelProviderTypes } from "@earendil-works/pi-roam/v1/server/providers";

type ClassifierContext = Parameters<NonNullable<Provider<Api>["classify"]>>[1];

export type SeenRequest = {
	readonly model: string;
	readonly key: string | undefined;
	/** All that went to the model, tools too if it got any. */
	readonly context: { readonly messages: readonly { readonly role: string }[] };
};

/** What this model was asked, and what the test in the same process wants of it. */
export type TestModel = {
	readonly requests: SeenRequest[];
	readonly decisions: (Omit<SeenRequest, "context"> & { readonly context: ClassifierContext })[];
	/** Decision models its provider has. */
	readonly offered: string[];
	isFailing: boolean;
};
const testModel: TestModel = { requests: [], decisions: [], offered: [], isFailing: false };
Object.assign(globalThis, { testModel });

const ANSWER = JSON.stringify({
	related: "yes",
	category: "Fun & games",
	summary: "Counts the things you own.",
	tags: ["counter", "things"],
});

const provider = {
	id: "faux",
	name: "Faux",
	auth: {},
	getModels: () => [],
	classify: async (model, context, options) => {
		testModel.decisions.push({ model: model.id, key: options?.apiKey, context });
		return {
			api: model.api,
			provider: model.provider,
			model: model.id,
			answers: {
				related: { type: "bool", probability: 0.99 },
				wrong: { type: "bool", probability: 0.01 },
				missing: { type: "bool", probability: 0.2 },
			},
			stopReason: "stop",
			timestamp: 0,
		};
	},
	streamSimple: (model, context, options) => {
		if (testModel.isFailing) throw new Error("no credit left");
		testModel.requests.push({ model: model.id, key: options?.apiKey, context });
		const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
		const message: AssistantMessage = {
			role: "assistant",
			content: [{ type: "text", text: ANSWER }],
			api: model.api,
			provider: model.provider,
			model: model.id,
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost },
			stopReason: "stop",
			timestamp: 0,
		};
		const stream = createAssistantMessageEventStream();
		stream.push({ type: "start", partial: message });
		stream.push({ type: "done", reason: "stop", message });
		return stream;
	},
} as Partial<Provider<Api>> as Provider<Api>;

const definition = (id: string, more: object) => ({
	id,
	name: id,
	provider: "faux",
	baseUrl: "http://localhost:0",
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	...more,
});

export default defineFacet((_host, self) => {
	// The test model provider's own definitions have no decision models a test could name.
	self.contribute(ModelDefinitions, [
		{
			kind: "pi.test-model-provider.faux" as KindName,
			definition: async (_provider, model) =>
				testModel.offered.includes(model)
					? definition(model, { type: "classifier", api: "faux-classify" })
					: definition(model, { api: "faux", reasoning: false, contextWindow: 128_000, maxTokens: 16_384 }),
			typed: async () =>
				testModel.offered.map((id) => ({
					type: "classifier" as const,
					model: id as ModelId,
					name: id,
					input: ["text"],
				})),
		},
	]);
	self.contribute(ModelProviderTypes, [
		{ providerType: "faux" as ProviderTypeId, name: "Faux", load: async () => provider },
	]);
});
