import { type Api, defineFacet, type Provider } from "@earendil-works/pi-roam/v1";
import type { ProviderTypeId } from "@earendil-works/pi-roam/v1/providers";
import { type AssistantMessage, createAssistantMessageEventStream } from "@earendil-works/pi-roam/v1/server";
import { ModelProviderTypes } from "@earendil-works/pi-roam/v1/server/providers";

export type SeenRequest = {
	readonly model: string;
	readonly key: string | undefined;
	/** All that went to the model, tools too if it got any. */
	readonly context: { readonly messages: readonly { readonly role: string }[] };
};

/** What this model was asked, for the test in the same process. */
const seen: SeenRequest[] = [];
Object.assign(globalThis, { modelRequests: seen });

const answerTo = (user: string): string => {
	const { items } = JSON.parse(user) as { items: { i: number }[] };
	const answer = { category: "Fun & games", summary: "Counts the things you own.", tags: ["counter", "things"] };
	return JSON.stringify({ answers: items.map(({ i }) => ({ i, related: "yes", ...answer })) });
};

const provider = {
	id: "faux",
	name: "Faux",
	auth: {},
	getModels: () => [],
	streamSimple: (model, context, options) => {
		const { messages } = context;
		seen.push({ model: model.id, key: options?.apiKey, context });
		const asked = messages.findLast(({ role }) => role === "user")!.content;
		const text = answerTo(
			typeof asked === "string" ? asked : asked.map((part) => ("text" in part ? part.text : "")).join(""),
		);
		const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
		const message: AssistantMessage = {
			role: "assistant",
			content: [{ type: "text", text }],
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
