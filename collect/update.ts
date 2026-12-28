import { rmSync } from "node:fs";
import { build } from "./build.ts";
import { check, type Failure } from "./check.ts";
import { readCuration } from "./curation.ts";
import { type Candidates, type DirectoryListing, discover } from "./discover.ts";
import { entriesOf } from "./entries.ts";
import { fetchRepos } from "./fetch.ts";
import { type Folder, folderAt, hash, readJson, write, writeList, writeRecords } from "./folder.ts";
import { type Gate, gate } from "./gate.ts";
import { type GitHub, gitHub as gitHubOver } from "./github.ts";
import { choosePictures, type FetchPicture, pictureFetcher } from "./pictures.ts";
import { Problem } from "./problem.ts";
import { type Repository, repositoryAt } from "./publish.ts";
import { type AskModel, askAll, relatedOf, summaryOf } from "./questions.ts";
import { lookAtTools, type Run, requireTools } from "./run.ts";
import { select } from "./select.ts";
import type { CatalogEntry, Decision, PicturedEntry, StoredAnswer } from "./types.ts";
import { type Pictures, webpPictures } from "./webp.ts";

/** In order. Each reads what the ones before it wrote, so each can be run alone and again. */
export const STAGES = ["prepare", "discover", "gate", "judge", "fetch", "describe", "build", "check"] as const;
export type Stage = (typeof STAGES)[number];

export type Change = { readonly id: string; readonly title: string };
export type Result = {
	readonly entries: number;
	/** Entries the public page has now. */
	readonly published: number;
	readonly added: readonly Change[];
	readonly changed: readonly Change[];
	readonly dropped: readonly Change[];
	/** New entries no model has described yet, by id: they stay out until one has. */
	readonly waiting: readonly string[];
	readonly failures: readonly Failure[];
	/** What is not complete although the page can be published. */
	readonly notes: readonly Failure[];
};

export { folderAt };

export type Tools = {
	readonly run: Run;
	readonly gitHub: GitHub;
	readonly repository: Repository;
	readonly pictures: Pictures;
	readonly fetchPicture: FetchPicture;
	readonly fetchJson: (address: string) => Promise<unknown>;
	readonly now: () => Date;
	/** `null`: no model chosen; what needs one waits. */
	readonly askModel: AskModel | null;
	/** Stops a run where it is. */
	readonly signal?: AbortSignal | undefined;
};

export function toolsFor(folder: Folder, run: Run, askModel: AskModel | null, signal?: AbortSignal): Tools {
	return {
		run,
		gitHub: gitHubOver(run, signal),
		repository: repositoryAt(folder, run, signal),
		pictures: webpPictures(run, signal),
		fetchPicture: pictureFetcher(signal),
		fetchJson: async (address) => {
			const answer = await fetch(address, { signal: signal ?? null });
			if (!answer.ok) throw new Error(`${new URL(address).host} answered ${answer.status}`);
			return answer.json();
		},
		now: () => new Date(),
		askModel,
		signal,
	};
}

/** `curation`: which hand-made decisions the stages that are done went by. */
type RunState = {
	readonly repo: string;
	readonly started: string;
	readonly curation: string;
	readonly done: readonly Stage[];
	readonly notes: readonly Failure[];
};
export type Progress = (stage: Stage, count: number) => void;

export type Updater = {
	/** Goes on with the run that was cut off, or starts one. */
	update(repo: string, progress?: Progress): Promise<Result>;
	stage(stage: Stage, repo: string, options?: { readonly allowDrop?: boolean }): Promise<Result | null>;
	publish(repo: string): Promise<boolean>;
};

/** Stages that don't depend on the hand-made decisions. */
const ANY_CURATION: readonly Stage[] = ["prepare", "discover"];
/** A run that was cut off longer ago than this starts from the beginning. */
const RESUME_WITHIN_MS = 12 * 3_600_000;

export function updaterAt(root: string, tools: Tools): Updater {
	const folder = folderAt(root);
	const { gitHub, repository, pictures, askModel, signal } = tools;
	const stateFile = folder.work("run.json");
	const decisionsFile = folder.site("data", "repos.json");
	const answersFile = folder.site("data", "answers.json");
	const decided = () => readJson<Record<string, Decision>>(decisionsFile, {});
	const answers = () => readJson<Record<string, StoredAnswer>>(answersFile, {});
	const entries = () => readJson<PicturedEntry[]>(folder.work("entries.json"), []);
	const gated = () => readJson<Gate>(folder.work("gate.json"), NOTHING_GATED);
	const state = () => readJson<RunState | null>(stateFile, null)!;
	const change = (more: Partial<RunState>) => write(stateFile, JSON.stringify({ ...state(), ...more }));
	const begin = (repo: string) => {
		rmSync(folder.work("search"), { recursive: true, force: true });
		const curation = hash(readCuration(folder));
		const fresh: RunState = { repo, started: tools.now().toISOString(), curation, done: [], notes: [] };
		write(stateFile, JSON.stringify(fresh));
	};
	const note = (kind: string, about: string) => {
		const { notes } = state();
		if (!notes.some((each) => each.kind === kind && each.about === about))
			change({ notes: [...notes, { kind, about }] });
	};

	const stages: Record<
		Stage,
		(repo: string, count: (n: number) => void, allowDrop: boolean) => Promise<Result | null>
	> = {
		async prepare() {
			await repository.prepare();
			await repository.restore();
			return null;
		},
		async discover() {
			const known = Object.entries(decided()).flatMap(([repo, { related }]) => (related === "yes" ? [repo] : []));
			const byHand = Object.entries(readCuration(folder).repos.related).flatMap(([repo, is]) =>
				is === "yes" ? [repo] : [],
			);
			const today = tools.now().toISOString().slice(0, 10);
			const { fetchJson } = tools;
			const { incomplete } = await discover(folder, { gitHub, fetchJson, known: [...known, ...byHand], today });
			if (incomplete.length > 0) note("searches with more results than GitHub gives", String(incomplete.length));
			return null;
		},
		async gate() {
			const candidates = readJson<Candidates>(folder.work("candidates.json"), {});
			const result = await gate(candidates, decided(), readCuration(folder), gitHub);
			write(folder.work("gate.json"), JSON.stringify(result));
			writeRecords(decisionsFile, result.decisions);
			return null;
		},
		async judge(_repo, count) {
			const { unclear, decisions } = gated();
			if (unclear.length === 0) return null;
			if (askModel === null) {
				note("repositories no model has judged", String(unclear.length));
				return null;
			}
			const questions = unclear.map(({ question }) => question);
			const { answers: given, failed } = await askAll("related", questions, relatedOf, askModel, ({ size }) =>
				count(size),
			);
			const judged = { ...decisions };
			for (const [i, related] of given) {
				const { question, seen } = unclear[i]!;
				judged[question.repo] = { related, by: "model", seen };
			}
			writeRecords(decisionsFile, judged);
			if (failed !== null) note("the model failed", failed);
			if (given.size < unclear.length) note("repositories no model has judged", String(unclear.length - given.size));
			return null;
		},
		async fetch(_repo, count) {
			const curation = readCuration(folder);
			const yes = decided();
			const { related, unclear } = gated();
			const newlyRelated = unclear
				.map(({ question }) => question.repo)
				.filter((repo) => yes[repo]?.related === "yes");
			const more = [...(await gitHub.facts(newlyRelated)).values()].filter((facts) => facts !== null);
			const repos = [...related, ...more].sort((a, b) => (a.repo.toLowerCase() < b.repo.toLowerCase() ? -1 : 1));
			const { files } = await fetchRepos(folder, gitHub, repos, count);
			const all = repos.map((facts) => ({ facts, files: files.get(facts.repo)! }));
			const { selected, excluded } = select(all, curation);
			const listings = readJson<DirectoryListing[]>(folder.work("directory.json"), []);
			const found = entriesOf(selected, listings, curation);
			const byRepo = new Map(all.map((each) => [each.facts.repo, each]));
			const { fetchPicture } = tools;
			const pictured = await choosePictures(folder, found, byRepo, { gitHub, fetchPicture, pictures, curation });
			write(folder.work("entries.json"), JSON.stringify(pictured));
			writeList(folder.site("data", "excluded.json"), excluded);
			return null;
		},
		async describe(_repo, count) {
			const listed = entries();
			const { kept, open } = answersFor(listed, answers());
			if (open.length > 0 && askModel !== null) {
				const questions = open.map(({ question }) => question);
				const { failed } = await askAll("summary", questions, summaryOf, askModel, (given) => {
					for (const [i, answer] of given) kept[open[i]!.id] = { ...answer, textHash: open[i]!.textHash };
					writeRecords(answersFile, kept);
					count(given.size);
				});
				if (failed !== null) note("the model failed", failed);
			}
			writeRecords(answersFile, kept);
			const old = listed.filter(
				({ id, textHash }) => kept[id] !== undefined && kept[id].textHash !== textHash,
			).length;
			if (old > 0) note("entries that keep an older description", String(old));
			return null;
		},
		async build() {
			await build(folder, entries(), answers(), pictures, state().started);
			return null;
		},
		async check(_repo, _count, allowDrop) {
			const before = await repository.published();
			const { failures } = check(folder, {
				published: before?.length ?? null,
				curation: readCuration(folder),
				allowDrop,
			});
			const now = readJson<CatalogEntry[]>(folder.site("data", "catalog.json"), []);
			const described = new Set(now.map(({ id }) => id));
			const waiting = entries().flatMap(({ id }) => (described.has(id) ? [] : [id]));
			return { ...changes(before ?? [], now), waiting, failures, notes: state().notes };
		},
	};

	/** Goes on with the run that was cut off, by the decisions there are now, or begins one. */
	const goOn = (repo: string) => {
		const before = readJson<RunState | null>(stateFile, null);
		const goesOn =
			before !== null &&
			before.repo === repo &&
			!before.done.includes("check") &&
			tools.now().getTime() - Date.parse(before.started) < RESUME_WITHIN_MS;
		const curation = hash(readCuration(folder));
		if (!goesOn) begin(repo);
		else if (before.curation !== curation)
			change({ curation, done: before.done.filter((stage) => ANY_CURATION.includes(stage)) });
	};
	const claim = async (repo: string) => {
		requireTools(await lookAtTools(tools.run, signal));
		await repository.claim(repo);
	};

	return {
		async update(repo, progress = () => {}) {
			progress("prepare", 0);
			await claim(repo);
			return repository.hold(repo, async () => {
				await stages.prepare(repo, () => {}, false);
				goOn(repo);
				let result: Result | null = null;
				for (const stage of STAGES.slice(1)) {
					signal?.throwIfAborted();
					if (state().done.includes(stage)) continue;
					progress(stage, 0);
					result = await stages[stage](repo, (n) => progress(stage, n), false);
					signal?.throwIfAborted();
					change({ done: [...state().done, stage] });
				}
				return result!;
			});
		},
		async stage(stage, repo, { allowDrop = false } = {}) {
			if (stage === "prepare") await claim(repo);
			return repository.hold(repo, async () => {
				if (stage === "prepare") {
					await stages.prepare(repo, () => {}, allowDrop);
					begin(repo);
					return null;
				}
				if (readJson<RunState | null>(stateFile, null)?.repo !== repo) begin(repo);
				return stages[stage](repo, () => {}, allowDrop);
			});
		},
		publish: (repo) =>
			repository.hold(repo, async () => {
				if (readJson<RunState | null>(stateFile, null)?.repo !== repo) throw new Problem("not-checked");
				return repository.publish(repo);
			}),
	};
}

const NOTHING_GATED: Gate = { related: [], decisions: {}, unclear: [], counts: { removed: 0, gone: 0, old: 0 } };

/**
 * The answers that still have an entry, and the entries whose own text no answer was made from. An entry that moved
 * takes the answer to the same text along; one whose text changed keeps its old answer until there is a new one.
 */
export function answersFor(
	entries: readonly PicturedEntry[],
	before: Readonly<Record<string, StoredAnswer>>,
): { readonly kept: Record<string, StoredAnswer>; readonly open: PicturedEntry[] } {
	const byText = new Map(Object.values(before).map((answer) => [answer.textHash, answer]));
	const kept: Record<string, StoredAnswer> = {};
	const open: PicturedEntry[] = [];
	for (const entry of entries) {
		const own = before[entry.id];
		const answer = own?.textHash === entry.textHash ? own : (byText.get(entry.textHash) ?? own);
		if (answer !== undefined) kept[entry.id] = answer;
		if (answer?.textHash !== entry.textHash) open.push(entry);
	}
	return { kept, open };
}

/** Stars and dates change every day: an entry counts as changed when what it says does. */
const said = ({ stars: _stars, pushedAt: _pushedAt, ...entry }: CatalogEntry): string => JSON.stringify(entry);

function changes(before: readonly CatalogEntry[], now: readonly CatalogEntry[]) {
	const was = new Map(before.map((entry) => [entry.id, entry]));
	const is = new Set(now.map(({ id }) => id));
	const named = (entries: readonly CatalogEntry[]): Change[] => entries.map(({ id, title }) => ({ id, title }));
	return {
		entries: now.length,
		published: before.length,
		added: named(now.filter(({ id }) => !was.has(id))),
		changed: named(now.filter((entry) => was.has(entry.id) && said(was.get(entry.id)!) !== said(entry))),
		dropped: named(before.filter(({ id }) => !is.has(id))),
	};
}
