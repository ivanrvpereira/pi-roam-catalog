import { rmSync } from "node:fs";
import { build } from "./build.ts";
import { check, type Failure, type Published } from "./check.ts";
import { type Curation, isEntryRemoved, readCuration } from "./curation.ts";
import { type AskDecider, clearlyRelated, type Deciders, stillFits } from "./decider.ts";
import { type Candidates, type DirectoryListing, discover } from "./discover.ts";
import { entriesOf } from "./entries.ts";
import { fetchRepos, PLUGINS_MAX, pluginsUnread } from "./fetch.ts";
import { type Folder, folderAt, hash, inTurns, pooled, readJson, write, writeList, writeRecords } from "./folder.ts";
import { type Gate, gate, type Unclear } from "./gate.ts";
import { type GitHub, gitHub as gitHubOver } from "./github.ts";
import { type Log, type LogLine, runLog } from "./log.ts";
import { choosePictures, type FetchPicture, pictureFetcher } from "./pictures.ts";
import { RULES } from "./plugin-rules.ts";
import { type Note, Problem, reasonOf } from "./problem.ts";
import { type Repository, repositoryAt } from "./publish.ts";
import { type AskModel, AT_ONCE, askAll, FAILURES_IN_A_ROW_MAX, relatedOf, summaryOf } from "./questions.ts";
import { lookAtTools, type Run, requireTools } from "./run.ts";
import { secretsIn } from "./secrets.ts";
import { select } from "./select.ts";
import { MODEL_REQUESTS_MAX, STAGES, type Stage } from "./stages.ts";
import type { Answer, CatalogEntry, Decision, PicturedEntry, Related, StoredAnswer } from "./types.ts";
import { type Pictures, webpPictures } from "./webp.ts";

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

export { folderAt, MODEL_REQUESTS_MAX, STAGES, type Stage };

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
	/** Settle what they can before `askModel` is asked. `null`: it is asked about everything. */
	readonly deciders: Deciders | null;
	readonly log: Log;
	/** Stops a run where it is. */
	readonly signal?: AbortSignal | undefined;
};

export function toolsFor(
	folder: Folder,
	run: Run,
	{ askModel, deciders }: Pick<Tools, "askModel" | "deciders">,
	signal?: AbortSignal,
	heard?: (line: LogLine) => void,
): Tools {
	const log = runLog(folder, heard);
	return {
		run,
		gitHub: gitHubOver(run, signal, undefined, log.say),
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
		deciders,
		log,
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
/** Where a run is: `count` things of `stage` are done, of `total` where that is known. */
export type Progress = Pick<RunState, "asked" | "notes"> & {
	readonly stage: Stage;
	readonly count: number;
	readonly total: number | null;
};
type Count = (count: number, total?: number) => void;

export type Updater = {
	/** Goes on with the run that was cut off, or starts one. */
	update(repo: string, seen?: (progress: Progress) => void): Promise<Result>;
	stage(stage: Stage, repo: string, options?: { readonly allowDrop?: boolean }): Promise<Result | null>;
	publish(repo: string): Promise<boolean>;
};

const MODEL_FAILED = "the model failed";
const DECIDER_FAILED = "the decision model failed";
/** Of `MODEL_REQUESTS_MAX`, the most that may go to judging repositories: the rest is for descriptions. */
const JUDGING_REQUESTS_MAX = 150;
/** A run that was cut off longer ago than this starts from the beginning. */
const RESUME_WITHIN_MS = 12 * 3_600_000;

export function updaterAt(root: string, tools: Tools): Updater {
	const folder = folderAt(root);
	const { gitHub, repository, pictures, askModel, deciders, log, signal } = tools;
	const stateFile = folder.work("run.json");
	const decisionsFile = folder.site("data", "repos.json");
	const answersFile = folder.site("data", "answers.json");
	const decided = () => readJson<Record<string, Decision>>(decisionsFile, {});
	const answers = () => readJson<Record<string, StoredAnswer>>(answersFile, {});
	const entries = () => readJson<PicturedEntry[]>(folder.work("entries.json"), []);
	const keptEntries = () => readJson<CatalogEntry[]>(folder.work("kept.json"), []);
	const gated = () => readJson<Gate>(folder.work("gate.json"), NOTHING_GATED);
	const state = () => readJson<RunState | null>(stateFile, null)!;
	const change = (more: Partial<RunState>) => {
		write(stateFile, JSON.stringify({ ...state(), ...more }));
		changed();
	};
	/** Tells who follows the run that its state has changed. */
	let changed = () => {};
	const begin = (repo: string) => {
		rmSync(folder.work("search"), { recursive: true, force: true });
		const curation = hash(readCuration(folder));
		const fresh: RunState = { repo, started: tools.now().toISOString(), curation, asked: 0, done: [], notes: [] };
		write(stateFile, JSON.stringify(fresh));
	};
	/** The decisions made by hand, which also hold for a repository's present name. */
	const rules = (): Curation => {
		const curation = readCuration(folder);
		return { ...curation, removed: [...curation.removed, ...gated().renamed] };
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
		if (notes.some((each) => each.kind === kind && each.about === about)) return;
		log.say(`${kind}: ${about}`);
		change({ notes: [...notes, { kind, about }] });
	};

	/** Asks a decision model about each of `list`, until it fails too often in a row. */
	const decideEach = async <T>(
		list: readonly T[],
		nameOf: (each: T) => string,
		decide: (each: T) => Promise<void>,
	): Promise<void> => {
		let failure: string | null = null;
		let failedInARow = 0;
		await pooled(list, AT_ONCE, async (each) => {
			if (failedInARow >= FAILURES_IN_A_ROW_MAX) return;
			try {
				await decide(each);
				failedInARow = 0;
			} catch (error) {
				failure = reasonOf(error, signal);
				failedInARow += 1;
				log.say(`no decision about ${nameOf(each)}: ${failure}`);
			}
		});
		signal?.throwIfAborted();
		if (failure !== null) note(DECIDER_FAILED, failure);
	};
	/** Keeps the descriptions in `kept` that still fit the changed text of their entries, and answers the other entries. */
	const withoutFitting = async (
		open: readonly PicturedEntry[],
		kept: Record<string, StoredAnswer>,
		ask: AskDecider,
	): Promise<PicturedEntry[]> => {
		const changed = open.filter(({ id }) => kept[id] !== undefined);
		await decideEach(
			changed,
			({ id }) => id,
			async ({ id, question, textHash }) => {
				const answer = kept[id]!;
				const fits = await stillFits(ask, answer.summary, question);
				log.say(fits ? `still fits ${id}` : `to describe anew ${id}`);
				if (!fits) return;
				kept[id] = { ...answer, textHash };
				writeRecords(answersFile, kept);
			},
		);
		return open.filter(({ id, textHash }) => kept[id]?.textHash !== textHash);
	};

	const stages: Record<Stage, (repo: string, count: Count, allowDrop: boolean) => Promise<Result | null>> = {
		async prepare() {
			await repository.prepare();
			await repository.restore();
			return null;
		},
		async discover(_repo, done) {
			const known = Object.entries(decided()).flatMap(([repo, { related }]) => (related === "yes" ? [repo] : []));
			const byHand = Object.entries(readCuration(folder).repos.related).flatMap(([repo, is]) =>
				is === "yes" ? [repo] : [],
			);
			// What a run after a failed one knows only by its new name is on the page by the old one.
			const shown = ((await repository.published())?.entries ?? []).map(({ repo }) => repo);
			const today = tools.now().toISOString().slice(0, 10);
			const { fetchJson } = tools;
			const everyKnown = [...known, ...byHand, ...shown];
			await discover(folder, { gitHub, fetchJson, known: everyKnown, today, note, done, say: log.say, signal });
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
			const isOpen = ({ question, seen }: Unclear) => judged[question.repo]?.seen !== seen;
			const unclear = gated().unclear.filter(isOpen);
			let given = 0;
			const judge = ({ question, seen, evidence }: Unclear, related: Related) => {
				judged[question.repo] = { related, by: "model", seen, evidence };
				writeRecords(decisionsFile, judged);
				log.say(`judged ${question.repo}: ${related}`);
				given += 1;
				count(given, unclear.length);
			};
			if (deciders !== null || askModel !== null) count(0, unclear.length);
			if (deciders !== null)
				await decideEach(
					unclear,
					({ question }) => question.repo,
					async (each) => {
						const related = await clearlyRelated(deciders.judging, each.question);
						if (related !== null) judge(each, related);
					},
				);
			const open = unclear.filter(isOpen);
			if (open.length > 0 && askModel !== null) {
				const questions = open.map(({ question }) => question);
				const failure = await askAll("related", questions, {
					ask: askModel,
					accept: relatedOf,
					answered: (at, related) => judge(open[at]!, related),
					unanswered: (at, why) => log.say(`no answer about ${questions[at]!.repo}: ${why}`),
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
			const read = await fetchRepos(folder, gitHub, repos, {
				done: (fetched, repo) => {
					log.say(`read ${repo}`);
					count(fetched);
				},
				signal,
			});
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
			const deps = { gitHub, fetchPicture, pictures, curation, kept, note, say: log.say, signal };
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
			const { kept, open: unanswered } = answersFor(listed, before);
			for (const { id } of keptEntries()) if (before[id] !== undefined) kept[id] = before[id];
			const open = deciders === null ? unanswered : await withoutFitting(unanswered, kept, deciders.describing);
			if (open.length > 0 && askModel !== null) {
				// In every turn, entries that wait for their first description come before those that only change.
				const waitingFirst = open.toSorted(
					(a, b) => Number(kept[a.id] !== undefined) - Number(kept[b.id] !== undefined),
				);
				const asking = inTurns(waitingFirst, ({ repo }) => repo);
				const questions = asking.map(({ question }) => question);
				let given = 0;
				const answered = (at: number, answer: Answer) => {
					const { id, textHash } = asking[at]!;
					kept[id] = { ...answer, textHash };
					writeRecords(answersFile, kept);
					log.say(`described ${id}`);
					given += 1;
					count(given, open.length);
				};
				count(0, open.length);
				const failure = await askAll("summary", questions, {
					ask: askModel,
					accept: summaryOf,
					answered,
					unanswered: (at, why) => log.say(`no answer about ${asking[at]!.id}: ${why}`),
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
		log.begin(!goesOn);
		if (!goesOn) begin(repo);
		else if (before.curation !== curation)
			change({ curation, done: before.done.filter((stage) => stage === "discover") });
	};
	/** Does the stage and says so. */
	const logged = async <T>(stage: Stage, work: () => Promise<T>): Promise<T> => {
		const from = performance.now();
		log.say(`${stage}: started`);
		const result = await work();
		signal?.throwIfAborted();
		log.say(`${stage}: done in ${Math.round((performance.now() - from) / 1000)} s`);
		return result;
	};
	const claim = async (repo: string) => {
		requireTools(await lookAtTools(tools.run, signal));
		await repository.claim(repo);
	};

	return {
		async update(repo, seen = () => {}) {
			seen({ stage: "prepare", count: 0, total: null, asked: 0, notes: [] });
			await claim(repo);
			return repository.hold(repo, async () => {
				await logged("prepare", () => stages.prepare(repo, () => {}, false));
				goOn(repo);
				let result: Result | null = null;
				for (const stage of STAGES.slice(1)) {
					signal?.throwIfAborted();
					if (state().done.includes(stage)) continue;
					let count = 0;
					let total: number | null = null;
					changed = () => {
						const { asked, notes } = state();
						seen({ stage, count, total, asked, notes });
					};
					changed();
					const counted: Count = (now, of) => {
						count = now;
						total = of ?? null;
						changed();
					};
					result = await logged(stage, () => stages[stage](repo, counted, false));
					change({ done: [...state().done, stage] });
				}
				return result!;
			});
		},
		async stage(stage, repo, { allowDrop = false } = {}) {
			if (stage === "prepare") await claim(repo);
			return repository.hold(repo, async () => {
				if (stage === "prepare") {
					await logged(stage, () => stages.prepare(repo, () => {}, allowDrop));
					log.begin(true);
					begin(repo);
					return null;
				}
				if (readJson<RunState | null>(stateFile, null)?.repo !== repo) begin(repo);
				log.begin(false);
				return logged(stage, () => stages[stage](repo, () => {}, allowDrop));
			});
		},
		publish: (repo) =>
			repository.hold(repo, async () => {
				if (readJson<RunState | null>(stateFile, null)?.repo !== repo) throw new Problem("not-checked");
				log.begin(false);
				log.say("publish: started");
				const isNew = await repository.publish(repo);
				log.say(isNew ? "publish: the page is online" : "publish: the page was online already");
				return isNew;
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
