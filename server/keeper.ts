import { homedir } from "node:os";
import { isAbsolute, join, normalize } from "node:path";
import {
	bool,
	contribute,
	EpochMs,
	type FacetHost,
	int,
	invalid,
	method,
	nullable,
	obj,
	oneOf,
	type PiRoamPrincipal,
	reportError,
	type Static,
	sleep,
	str,
} from "@earendil-works/pi-roam/v1";
import { Problem } from "../collect/problem.ts";
import { lookAtTools, runProgram } from "../collect/run.ts";
import { type Change, folderAt, type Result, toolsFor, updaterAt } from "../collect/update.ts";
import { messages } from "../messages.ts";
import { Fact, LastRun, type Names, Outcome, Report, Running, Settings, SettingsChange, ToolsFound } from "../own.ts";
import { catalogPlugin } from "../plugin.ts";
import { modelAsker } from "./model.ts";
import { due, isTimeZone, nextMoment } from "./schedule.ts";

const LOOK_EVERY_MS = 30_000;
const NAMES_SHOWN = 50;
/** Two starts at once are one run. */
const ONE_RUN = "run";

const KEPT = {
	settings: Settings,
	paused: bool(),
	/** Up to which moment the daily runs are dealt with; 0 before the plugin first ran. */
	handled: EpochMs,
	last: nullable(LastRun),
};
const Kept = catalogPlugin.document("kept", {
	schema: obj(KEPT),
	version: 1,
	persist: true,
	checkpointWhen: () => true,
	initial: () => ({
		settings: {
			repo: "",
			folder: join(homedir(), "pi-roam-catalog"),
			time: "04:00",
			timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
			model: null,
			publishing: false,
		},
		paused: false,
		handled: 0 as EpochMs,
		last: null,
	}),
});

const RunResult = obj({ outcome: Outcome, problem: nullable(Fact), report: nullable(Report) });
type RunResult = Static<typeof RunResult>;

/** A run that a restart cut off goes on at the next start. */
const RunJob = catalogPlugin.job("run", {
	version: 1,
	args: obj({ does: oneOf("update", "publish"), by: oneOf("schedule", "person"), startedAt: EpochMs }),
	result: RunResult,
	state: catalogPlugin.document("stage", {
		schema: obj({ stage: str(), count: int() }),
		version: 1,
		persist: true,
		checkpointWhen: () => true,
		initial: () => ({ stage: "", count: 0 }),
	}),
	concurrency: 1,
	persist: { resume: "rerun" },
});

export const CatalogKeeper = catalogPlugin.local("keeper", {
	version: 1,
	params: {},
	members: {
		...KEPT,
		running: nullable(Running),
		next: nullable(EpochMs),
		tools: nullable(ToolsFound),
		/** Starts the daily run if it is due. */
		tick: method(),
		runNow: method(),
		publishNow: method(),
		setPaused: method(obj({ paused: bool() })),
		change: method(SettingsChange),
		lookAtTools: method(),
	},
});

export function serveKeeper(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(CatalogKeeper, (_params, self) => {
		const kept = self.document(Kept);
		const tools = self.writable<Static<typeof ToolsFound> | null>(null);
		const askerFor = modelAsker(self);

		const runs = self.job(RunJob, {
			run: async ({ does }, ctx): Promise<RunResult> => {
				const { settings, last } = kept.value;
				const signal = ctx.abortSignal;
				const { model, repo, folder } = settings;
				const collected = toolsFor(folderAt(folder), runProgram, model && askerFor(model, ctx), signal);
				const updater = updaterAt(folder, collected);
				let report = does === "publish" ? (last?.report ?? null) : null;
				try {
					if (does === "update") {
						tools.set(await lookAtTools(runProgram, signal));
						const progress = (stage: string, count: number) =>
							void ctx.state
								.change((draft) => Object.assign(draft, { stage, count }), ctx, {
									persistence: { kind: "deferred" },
								})
								.catch(() => {});
						const result = await updater.update(repo, progress);
						report = reportOf(result);
						if (result.failures.length > 0) return { outcome: "refused", problem: null, report };
						const now = kept.value.settings;
						if (!now.publishing || now.repo !== repo || now.folder !== folder)
							return { outcome: "ready", problem: null, report };
					}
					return { outcome: (await updater.publish(repo)) ? "published" : "same", problem: null, report };
				} catch (error) {
					signal?.throwIfAborted();
					if (!(error instanceof Problem)) reportError("catalog: a run", error, ctx);
					const about = error instanceof Error ? error.message.slice(0, 300) : "";
					const problem =
						error instanceof Problem ? { kind: error.kind, about: error.about } : { kind: "unexpected", about };
					return { outcome: "failed", problem, report };
				}
			},
			finish: async (outcome, tx) => {
				const { by, startedAt } = outcome.args;
				const ended =
					outcome.kind === "done"
						? outcome.result
						: { outcome: "failed" as const, problem: { kind: "cut-off", about: "" }, report: null };
				(await tx.draft(kept)).last = { by, startedAt, endedAt: Date.now() as EpochMs, ...ended };
			},
		});
		const start = async (does: "update" | "publish", ctx: Parameters<typeof runs.start>[1]) => {
			if (kept.value.settings.repo === "")
				throw invalid("args", "catalog: no repository chosen", { message: messages.message("noRepo") });
			await runs.start({ does, by: "person", startedAt: Date.now() as EpochMs }, ctx, { key: ONE_RUN });
			return null;
		};

		return {
			settings: self.derive([kept], ([{ settings }]) => settings),
			paused: self.derive([kept], ([{ paused }]) => paused),
			handled: self.derive([kept], ([{ handled }]) => handled),
			last: self.derive([kept], ([{ last }]) => last),
			next: self.derive([kept], ([{ settings, paused }]) =>
				paused || settings.repo === "" ? null : (nextMoment(settings, Date.now()) as EpochMs),
			),
			running: self.derive([runs.running], ([[run]]) =>
				run === undefined || run.phase === "blocked" ? null : { startedAt: run.args.startedAt, ...run.state },
			),
			tools: self.derive([tools], ([found]) => found),
			tick: async (ctx) => {
				const now = Date.now();
				const { settings, paused, handled } = kept.value;
				const [run] = runs.running.value;
				const running = run === undefined ? null : run.phase === "blocked" ? "update" : run.args.does;
				const plan = due({ ...settings, paused, handled: handled === 0 ? now : handled }, now, running);
				if (plan.handled === handled) return null;
				await self.tx(async (tx) => {
					(await tx.draft(kept)).handled = plan.handled as EpochMs;
					if (!plan.start) return;
					await tx.start(runs, { does: "update", by: "schedule", startedAt: now as EpochMs }, { key: ONE_RUN });
				}, ctx);
				return null;
			},
			runNow: (ctx) => start("update", ctx),
			publishNow: (ctx) => start("publish", ctx),
			setPaused: async ({ paused }, ctx) => {
				await kept.change((draft) => {
					draft.paused = paused;
					// What came due during a pause isn't made up for.
					draft.handled = Date.now() as EpochMs;
				}, ctx);
				return null;
			},
			change: async (change, ctx) => {
				if (change.timeZone !== undefined && !isTimeZone(change.timeZone))
					throw invalid("args", "catalog: no such time zone", { message: messages.message("noTimeZone") });
				const folder = change.folder?.replace(/^~(?=\/|$)/, homedir());
				if (folder !== undefined && !isAbsolute(folder))
					throw invalid("args", "catalog: the folder is no full path", {
						message: messages.message("noFullPath"),
					});
				await kept.change((draft) => {
					Object.assign(draft.settings, change, folder === undefined ? {} : { folder: normalize(folder) });
					if (change.time !== undefined || change.timeZone !== undefined) draft.handled = Date.now() as EpochMs;
				}, ctx);
				return null;
			},
			lookAtTools: async (ctx) => {
				tools.set(await lookAtTools(runProgram, ctx.abortSignal));
				return null;
			},
		};
	});
	// Lives as long as the server, with no page open and no session.
	contribute(host, catalogPlugin.id("clock"), (self) => {
		const keeper = self.get(CatalogKeeper, {});
		self.onLive(async (life) => {
			for (;;) {
				await keeper.tick(life);
				await sleep(LOOK_EVERY_MS, life);
			}
		});
	});
}

const named = (changes: readonly Change[]): Names => ({
	count: changes.length,
	first: changes.slice(0, NAMES_SHOWN).map(({ title, id }) => `${title} (${id.replace(/#(project)?$/, "")})`),
});

const reportOf = ({ added, changed, dropped, waiting, failures, notes, ...counts }: Result): Report => ({
	...counts,
	added: named(added),
	changed: named(changed),
	dropped: named(dropped),
	waiting: { count: waiting.length, first: waiting.slice(0, NAMES_SHOWN) },
	failures: failures.slice(0, NAMES_SHOWN),
	notes:
		notes.length > NAMES_SHOWN
			? [...notes.slice(0, NAMES_SHOWN), { kind: "and more like these", about: String(notes.length - NAMES_SHOWN) }]
			: [...notes],
});
