import { rmSync } from "node:fs";
import { build } from "./build.ts";
import { check, type Failure, type Published } from "./check.ts";
import { type Curation, isEntryRemoved, readCuration } from "./curation.ts";
import { type Candidates, type DirectoryListing, discover } from "./discover.ts";
import { entriesOf } from "./entries.ts";
import { fetchRepos, PLUGINS_MAX, pluginsUnread } from "./fetch.ts";
import { type Folder, folderAt, hash, readJson, write, writeList, writeRecords } from "./folder.ts";
import { type Gate, gate } from "./gate.ts";
import { type GitHub, gitHub as gitHubOver } from "./github.ts";
import { choosePictures, type FetchPicture, pictureFetcher } from "./pictures.ts";
import { RULES } from "./plugin-rules.ts";
import { type Note, Problem, reasonOf } from "./problem.ts";
import { type Repository, repositoryAt } from "./publish.ts";
import { type AskModel, askAll, relatedOf, summaryOf } from "./questions.ts";
import { lookAtTools, type Run, requireTools } from "./run.ts";
import { secretsIn } from "./secrets.ts";
import { select } from "./select.ts";
import type { Answer, CatalogEntry, Decision, PicturedEntry, Related, StoredAnswer } from "./types.ts";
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
	/** Requests to the model so far. */
	readonly asked: number;
	readonly notes: readonly Failure[];
};
export type Progress = (stage: Stage, count: number) => void;

export type Updater = {
	/** Goes on with the run that was cut off, or starts one. */
	update(repo: string, progress?: Progress): Promise<Result>;
	stage(stage: Stage, repo: string, options?: { readonly allowDrop?: boolean }): Promise<Result | null>;
	publish(repo: string): Promise<boolean>;
};

const MODEL_FAILED = "the model failed";
/** One entry takes one request, or two. What is over this waits for the next run. */
export const MODEL_REQUESTS_MAX = 300;
/** Of these, the most that may go to judging repositories: the rest is for descriptions. */
const JUDGING_REQUESTS_MAX = 150;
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
	const keptEntries = () => readJson<CatalogEntry[]>(folder.work("kept.json"), []);
	const gated = () => readJson<Gate>(folder.work("gate.json"), NOTHING_GATED);
	const state = () => readJson<RunState | null>(stateFile, null)!;
	const change = (more: Partial<RunState>) => write(stateFile, JSON.stringify({ ...state(), ...more }));
	const begin = (repo: string) => {
		rmSync(folder.work("search"), { recursive: true, force: true });
		const curation = hash(readCuration(folder));
		const fresh: RunState = { repo, started: tools.now().toISOString(), curation, asked: 0, done: [], notes: [] };
		write(stateFile, JSON.stringify(fresh));
	};
	/** The decisions made by hand, which also hold for a repository's present name. */
	const rules = (): Curation => {
		const curation = readCuration(folder);
		const { renamed, names } = gated();
		const { repos, badLines } = curation.submitted;
		const now = repos.map(({ line, repo }) => ({ line, repo: names[repo.toLowerCase()] ?? repo }));
		return { ...curation, submitted: { repos: now, badLines }, removed: [...curation.removed, ...renamed] };
	};
	const mayAsk = (max: number) => () => {
		const { asked } = state();
		if (asked >= max) {
			const what = max === JUDGING_REQUESTS_MAX ? " which repositories are about Pi Roam" : "";
			note("questions left for the next run", `a run asks the model${what} ${max} times at most`);
			return false;
		}
		change({ asked: asked + 1 });
		return true;
	};
	const note: Note = (kind, about) => {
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
			// What a run after a failed one knows only by its new name is on the page by the old one.
			const shown = ((await repository.published())?.entries ?? []).map(({ repo }) => repo);
			const today = tools.now().toISOString().slice(0, 10);
			const { fetchJson } = tools;
			await discover(folder, { gitHub, fetchJson, known: [...known, ...byHand, ...shown], today, note, signal });
			return null;
		},
		async gate() {
			const candidates = readJson<Candidates>(folder.work("candidates.json"), {});
			const result = await gate(candidates, decided(), readCuration(folder), gitHub, note, signal);
			write(folder.work("gate.json"), JSON.stringify(result));
			writeRecords(decisionsFile, result.decisions);
			return null;
		},
		async judge(_repo, count) {
			const judged = { ...decided() };
			const unclear = gated().unclear.filter(({ question, seen }) => judged[question.repo]?.seen !== seen);
			let given = 0;
			if (askModel !== null) {
				const questions = unclear.map(({ question }) => question);
				const answered = (at: number, related: Related) => {
					const { question, seen, evidence } = unclear[at]!;
					judged[question.repo] = { related, by: "model", seen, evidence };
					writeRecords(decisionsFile, judged);
					given += 1;
					count(given);
				};
				const failure = await askAll("related", questions, {
					ask: askModel,
					accept: relatedOf,
					answered,
					mayAsk: mayAsk(JUDGING_REQUESTS_MAX),
					signal,
				});
				if (failure !== null) note(MODEL_FAILED, failure);
			}
			if (given < unclear.length) note("repositories no model has judged", String(unclear.length - given));
			return null;
		},
		async fetch(_repo, count) {
			const curation = rules();
			const yes = decided();
			const { related, unclear, unknown } = gated();
			/** Repositories whose entries stay as the page has them. */
			const unread = new Set<string>();
			const failed = (repo: string, error: unknown) => {
				note("repository not read, its entries stay as they were", `${repo}: ${reasonOf(error, signal)}`);
				unread.add(repo.toLowerCase());
			};
			const newlyRelated = unclear
				.map(({ question }) => question.repo)
				.filter((repo) => yes[repo]?.related === "yes");
			const more = await gitHub.facts(newlyRelated);
			for (const repo of [...unknown, ...newlyRelated.filter((repo) => more.get(repo) === "unknown")])
				failed(repo, new Problem("github", "no whole answer"));
			const repos = [...related, ...[...more.values()].filter((facts) => typeof facts === "object")].sort((a, b) =>
				a.repo.toLowerCase() < b.repo.toLowerCase() ? -1 : 1,
			);
			const read = await fetchRepos(folder, gitHub, repos, { done: count, signal });
			for (const [repo, why] of read.failed)
				if (read.files.has(repo)) note("repository not read, its older files are used", `${repo}: ${why}`);
				else failed(repo, new Error(why));

			const all = repos.flatMap((facts) => {
				const files = read.files.get(facts.repo);
				return files === undefined ? [] : [{ facts, files }];
			});
			for (const { facts, files } of all) {
				const unread = pluginsUnread(files);
				if (unread > 0)
					note("plugins left out", `${unread} of ${facts.repo}: no more than ${PLUGINS_MAX} are read`);
			}
			const { selected, excluded } = select(all, curation, failed);
			const listings = readJson<DirectoryListing[]>(folder.work("directory.json"), []);
			const found = entriesOf(selected, listings, curation, failed).filter(({ id, repo }) => {
				const secrets = secretsIn(id);
				if (secrets.length > 0)
					note("entry left out", `one of ${repo}: possible secret (${secrets.join(", ")}) in its path`);
				return secrets.length === 0;
			});
			const ids = new Set(found.map(({ id }) => id));
			const kept = readJson<CatalogEntry[]>(folder.site("data", "catalog.json"), []).filter(
				(entry) => unread.has(entry.repo.toLowerCase()) && !ids.has(entry.id) && !isEntryRemoved(curation, entry),
			);
			write(folder.work("kept.json"), JSON.stringify(kept));
			const byRepo = new Map(all.map((each) => [each.facts.repo, each]));
			const { fetchPicture } = tools;
			const deps = { gitHub, fetchPicture, pictures, curation, kept, note, signal };
			write(folder.work("entries.json"), JSON.stringify(await choosePictures(folder, found, byRepo, deps)));
			writeList(
				folder.site("data", "excluded.json"),
				excluded.filter((each) => secretsIn(JSON.stringify(each)).length === 0),
			);
			return null;
		},
		async describe(_repo, count) {
			const before = answers();
			const listed = entries();
			const { kept, open } = answersFor(listed, before);
			for (const { id } of keptEntries()) if (before[id] !== undefined) kept[id] = before[id];
			if (open.length > 0 && askModel !== null) {
				const asking = inTurns(open, ({ id }) => kept[id] === undefined);
				const questions = asking.map(({ question }) => question);
				let given = 0;
				const answered = (at: number, answer: Answer) => {
					const { id, textHash } = asking[at]!;
					kept[id] = { ...answer, textHash };
					writeRecords(answersFile, kept);
					given += 1;
					count(given);
				};
				const failure = await askAll("summary", questions, {
					ask: askModel,
					accept: summaryOf,
					answered,
					mayAsk: mayAsk(MODEL_REQUESTS_MAX),
					signal,
				});
				if (failure !== null) note(MODEL_FAILED, failure);
			}
			writeRecords(answersFile, kept);
			const old = listed.filter(
				({ id, textHash }) => kept[id] !== undefined && kept[id].textHash !== textHash,
			).length;
			if (old > 0) note("entries that keep an older description", String(old));
			return null;
		},
		async build() {
			const building = { kept: keptEntries(), curation: rules(), pictures, asOf: state().started, note, signal };
			await build(folder, entries(), answers(), building);
			return null;
		},
		async check(_repo, _count, allowDrop) {
			const published = (await repository.published()) ?? NOTHING_PUBLISHED;
			const failures = check(folder, { published, names: gated().names, curation: rules(), allowDrop });
			const now = readJson<CatalogEntry[]>(folder.site("data", "catalog.json"), []);
			const described = answers();
			const waiting = entries().flatMap(({ id }) => (described[id] === undefined ? [id] : []));
			// First of all what holds for the whole run: the plugin's page doesn't show every note.
			const notes = state().notes.toSorted(
				(a, b) => Number(b.kind === MODEL_FAILED) - Number(a.kind === MODEL_FAILED),
			);
			return { ...changes(published.entries, now), waiting, failures, notes };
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
			change({ curation, done: before.done.filter((stage) => stage === "discover") });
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

const NOTHING_PUBLISHED: Published = { entries: [], rules: RULES.version };
const NOTHING_GATED: Gate = { related: [], decisions: {}, unclear: [], unknown: [], renamed: [], names: {} };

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

/**
 * One entry of each repository, then a second of each, and so on, so that none with many entries uses up the requests.
 * In every turn, entries that wait for their first description come before those that only change.
 */
function inTurns(entries: readonly PicturedEntry[], isWaiting: (entry: PicturedEntry) => boolean): PicturedEntry[] {
	const turns = new Map<string, number>();
	return [...entries.filter(isWaiting), ...entries.filter((entry) => !isWaiting(entry))]
		.map((entry) => {
			const turn = turns.get(entry.repo) ?? 0;
			turns.set(entry.repo, turn + 1);
			return { entry, turn };
		})
		.sort((a, b) => a.turn - b.turn)
		.map(({ entry }) => entry);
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
