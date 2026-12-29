import { type Api, defineFacet, type Provider } from "@earendil-works/pi-roam/v1";
import type { ProviderTypeId } from "@earendil-works/pi-roam/v1/providers";
import { type AssistantMessage, createAssistantMessageEventStream } from "@earendil-works/pi-roam/v1/server";
import { ModelProviderTypes } from "@earendil-works/pi-roam/v1/server/providers";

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
	isFailing: boolean;
};
const testModel: TestModel = { requests: [], decisions: [], isFailing: false };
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

export default defineFacet((_host, self) => {
	self.contribute(ModelProviderTypes, [
		{ providerType: "faux" as ProviderTypeId, name: "Faux", load: async () => provider },
	]);
});
