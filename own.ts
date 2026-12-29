import {
	arr,
	bool,
	EpochMs,
	int,
	method,
	nullable,
	obj,
	oneOf,
	opt,
	Server,
	type Static,
	str,
} from "@earendil-works/pi-roam/v1";
import { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { catalogPlugin } from "./plugin.ts";

export const CatalogApp = catalogPlugin.app("app");

export const REPO = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/;
export const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

const ModelName = str({ min: 1, max: 200 });
export const DeciderModels = obj({ judging: ModelName, describing: ModelName });

const SETTINGS = {
	/** `owner/name` on GitHub; empty until the owner says which. Nothing runs without it. */
	repo: str(),
	/** Full path of the working copy. */
	folder: str(),
	/** `HH:MM` in `timeZone`. */
	time: str(),
	timeZone: str(),
	/** Describes new plugins; without one they wait. */
	model: nullable(ModelChoice),
	/** Whether a run that passed its checks puts the page online by itself. */
	publishing: bool(),
};
/** What is stored together: a field more would need a new version of it, which older code couldn't read. */
export const StoredSettings = obj(SETTINGS);
export const Settings = obj({
	...SETTINGS,
	/** The decision models that settle what they can before `model` is asked. */
	deciders: nullable(DeciderModels),
});
export type Settings = Static<typeof Settings>;

export const SettingsChange = obj({
	repo: opt(str({ pattern: REPO.source })),
	folder: opt(str({ min: 1, max: 1000 })),
	time: opt(str({ pattern: TIME.source })),
	timeZone: opt(str({ min: 1, max: 100 })),
	model: opt(nullable(ModelChoice)),
	deciders: opt(nullable(DeciderModels)),
	publishing: opt(bool()),
});
export type SettingsChange = Static<typeof SettingsChange>;

export const Fact = obj({ kind: str(), about: str() });
export type Fact = Static<typeof Fact>;

/** `first`: the first of them, for reading; `count`: how many there are. */
const Names = obj({ count: int({ min: 0 }), first: arr(str()) });
export type Names = Static<typeof Names>;

export const Report = obj({
	entries: int({ min: 0 }),
	published: int({ min: 0 }),
	added: Names,
	changed: Names,
	dropped: Names,
	waiting: Names,
	failures: arr(Fact),
	notes: arr(Fact),
});
export type Report = Static<typeof Report>;

/**
 * How a run ended: the page is online (`published`) or was already (`same`), it passed its checks and waits for the
 * owner (`ready`), the checks refused it (`refused`), or it didn't get that far (`failed`).
 */
export const Outcome = oneOf("published", "same", "ready", "refused", "failed");
export const LastRun = obj({
	startedAt: EpochMs,
	endedAt: EpochMs,
	by: oneOf("schedule", "person"),
	outcome: Outcome,
	problem: nullable(Fact),
	report: nullable(Report),
});
export type LastRun = Static<typeof LastRun>;

export const Running = obj({
	startedAt: EpochMs,
	/** When it last said anything: one that hangs says nothing. */
	activeAt: EpochMs,
	stage: str(),
	count: int({ min: 0 }),
	/** Of how many, where that is known. */
	total: nullable(int({ min: 0 })),
	/** Requests to the model so far. */
	asked: int({ min: 0 }),
	/** The model this run began with, whatever the settings say now. */
	model: nullable(ModelChoice),
	notes: arr(Fact),
});
export type Running = Static<typeof Running>;

export const LogLine = obj({ at: EpochMs, text: str() });
export type LogLine = Static<typeof LogLine>;

export const ToolsFound = obj({ missing: arr(str()), signedIn: bool() });

/** The catalogue as the Pi's owner sees and steers it. */
export const Catalog = catalogPlugin.remote("catalog", {
	version: 3,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {
		settings: Settings,
		paused: bool(),
		running: nullable(Running),
		last: nullable(LastRun),
		next: nullable(EpochMs),
		tools: nullable(ToolsFound),
		/** The end of the log of the run there is, or of the last one. */
		log: arr(LogLine),
	},
	methods: {
		runNow: method(),
		/** Puts the page of the last run online, if it passed its checks and hasn't changed since. */
		publishNow: method(),
		setPaused: method(obj({ paused: bool() })),
		change: method(SettingsChange),
		lookAtTools: method(),
		/** Reads the last run's log from the working copy, where this server hasn't run one yet. */
		lookAtLog: method(),
	},
});
