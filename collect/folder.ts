import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** The working copy: a clone of the catalogue's repository, with the page (`site`) and the cache (`work`) beside it. */
export type Folder = {
	readonly root: string;
	readonly site: (...path: string[]) => string;
	readonly work: (...path: string[]) => string;
};

export function folderAt(path: string): Folder {
	const root = resolve(path);
	return {
		root,
		site: (...inside) => join(root, "site", ...inside),
		work: (...inside) => join(root, "work", ...inside),
	};
}

export function write(file: string, content: string | Uint8Array): void {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(`${file}.new`, content);
	renameSync(`${file}.new`, file);
}

export const readJson = <T>(file: string, otherwise: T): T =>
	existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as T) : otherwise;

/** Keys in order and one record a line: small differences between two nights. */
export function writeRecords(file: string, records: Readonly<Record<string, unknown>>): void {
	const lines = Object.keys(records)
		.sort()
		.map((key) => `${JSON.stringify(key)}: ${JSON.stringify(records[key])}`);
	write(file, lines.length === 0 ? "{}\n" : `{\n${lines.join(",\n")}\n}\n`);
}

export function writeList(file: string, list: readonly unknown[]): void {
	write(file, list.length === 0 ? "[]\n" : `[\n${list.map((each) => JSON.stringify(each)).join(",\n")}\n]\n`);
}

export const hash = (value: unknown): string =>
	createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);

export const chunks = <T>(list: readonly T[], size: number): T[][] =>
	Array.from({ length: Math.ceil(list.length / size) }, (_, at) => list.slice(at * size, (at + 1) * size));

/** One of each owner, then a second of each, and so on, else in the list's order: none with many uses up what there is. */
export function inTurns<T>(list: readonly T[], ownerOf: (each: T) => string): T[] {
	const turns = new Map<string, number>();
	return list
		.map((each) => {
			const owner = ownerOf(each);
			const turn = turns.get(owner) ?? 0;
			turns.set(owner, turn + 1);
			return { each, turn };
		})
		.sort((a, b) => a.turn - b.turn)
		.map(({ each }) => each);
}

/**
 * Runs `work` over `list`, at most `limit` at once, the results in the list's order. Where one throws, no more are
 * started, and its error comes once those that run have ended.
 */
export async function pooled<T, R>(list: readonly T[], limit: number, work: (each: T) => Promise<R>): Promise<R[]> {
	const results: R[] = new Array(list.length);
	let next = 0;
	const errors: unknown[] = [];
	const worker = async () => {
		for (let at = next++; at < list.length && errors.length === 0; at = next++)
			try {
				results[at] = await work(list[at]!);
			} catch (error) {
				errors.push(error);
			}
	};
	await Promise.all(Array.from({ length: Math.min(limit, list.length) }, worker));
	if (errors.length > 0) throw errors[0];
	return results;
}
