import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { Folder } from "./folder.ts";
import { secretsIn } from "./secrets.ts";

export type LogLine = { readonly at: number; readonly text: string };

/** What one run says about its work, for a person who follows it. */
export type Log = {
	say(text: string): void;
	/** From here on the lines go to the file too, with those said before. `isNew`: the file is begun anew. */
	begin(isNew: boolean): void;
};

export const LOG_FILE = "run.log";
const TEXT_MAX = 300;
const LINE = /^(\d{4}-\d\d-\d\dT[\d:.]+Z) (.+)$/;

/** Names and errors come from strangers: one line each, without what turns its text around, and no credentials. */
function shown(text: string): string {
	const secrets = secretsIn(text);
	if (secrets.length > 0) return `a line is left out: possible secret (${secrets.join(", ")})`;
	return text
		.replace(/[\s\p{Cc}]+/gu, " ")
		.replace(/\p{Cf}/gu, "")
		.trim()
		.slice(0, TEXT_MAX);
}

export function runLog(folder: Folder, heard: (line: LogLine) => void = () => {}): Log {
	const file = folder.work(LOG_FILE);
	let hasBegun = false;
	let pending = "";
	/** A full disk stops the run where it writes its own files, not here. */
	const keep = (how: typeof writeFileSync | typeof appendFileSync) => {
		try {
			mkdirSync(folder.work(), { recursive: true });
			how(file, pending);
			pending = "";
		} catch {}
	};
	return {
		say(text) {
			const line = { at: Date.now(), text: shown(text) };
			pending += `${new Date(line.at).toISOString()} ${line.text}\n`;
			if (hasBegun) keep(appendFileSync);
			heard(line);
		},
		begin(isNew) {
			hasBegun = true;
			keep(isNew ? writeFileSync : appendFileSync);
		},
	};
}

/** The last `max` lines in the folder's log. */
export function readLog(folder: Folder, max: number): LogLine[] {
	const file = folder.work(LOG_FILE);
	if (!existsSync(file)) return [];
	return readFileSync(file, "utf8")
		.split("\n")
		.slice(-max - 1)
		.flatMap((line) => {
			const [, at, text] = LINE.exec(line) ?? [];
			return at === undefined || text === undefined ? [] : [{ at: Date.parse(at), text }];
		});
}
