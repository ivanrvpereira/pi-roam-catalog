export type RepoFacts = {
	readonly repo: string;
	readonly owner: string;
	readonly description: string;
	readonly topics: readonly string[];
	readonly createdAt: string;
	readonly pushedAt: string;
	readonly stars: number;
	readonly archived: boolean;
	/** The licence GitHub recognises: `NOASSERTION` for a licence file it can't name, `null` for none. */
	readonly licence: string | null;
	readonly branch: string | null;
	readonly head: string | null;
	readonly parent: { readonly repo: string; readonly branch: string } | null;
};

export type Related = "yes" | "no" | "unsure";

/** `seen`: what the decision was made from, so that the same facts are not judged again. */
export type Decision = { readonly related: Related; readonly by: "listing" | "model"; readonly seen: string };

export type Picture = {
	readonly source: string;
	readonly alt: string;
	readonly width: number;
	readonly height: number;
} & ({ readonly file: string } | { readonly url: string });

export type EntryBase = {
	readonly id: string;
	readonly type: "plugin" | "project";
	readonly repo: string;
	readonly path: string;
	readonly url: string;
	readonly name: string;
	readonly title: string;
	readonly author: string;
	readonly description: string;
	readonly stars: number;
	readonly createdAt: string;
	readonly pushedAt: string;
	readonly archived: boolean;
	readonly license: string | null;
	readonly version: string | null;
	readonly piVersion: string | null;
	readonly install: string | null;
};

export type Candidate = {
	readonly score: number;
	readonly kind: "repo" | "url" | "attachment";
	readonly ref: string;
	readonly alt: string;
};

export type FoundEntry = EntryBase & {
	readonly mayCopyPictures: boolean;
	readonly candidates: readonly Candidate[];
	readonly question: SummaryQuestion;
	readonly textHash: string;
};

export type PicturedEntry = FoundEntry & { readonly images: readonly Picture[] };

export type SummaryQuestion = {
	readonly type: "plugin" | "project";
	readonly title: string;
	readonly description: string;
	readonly hint: string;
	readonly pictures: readonly string[];
	readonly readme: string;
};

export type RelatedQuestion = {
	readonly repo: string;
	readonly created: string;
	readonly description: string;
	readonly topics: readonly string[];
	readonly rootFiles: readonly string[];
	readonly pluginJson: string;
};

export type Answer = { readonly category: string; readonly summary: string; readonly tags: readonly string[] };
export type StoredAnswer = Answer & { readonly textHash: string };

export type CatalogEntry = EntryBase & Answer & { readonly images: readonly Picture[]; readonly thumb: string | null };

export type Excluded = {
	readonly id: string;
	readonly repo: string;
	readonly path: string;
	readonly name: string | null;
	readonly reason: string;
	readonly original?: string;
};
