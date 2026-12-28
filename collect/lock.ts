import { mkdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { Folder } from "./folder.ts";
import { Problem } from "./problem.ts";

const SQLITE_BUSY = 5;

/**
 * Runs `work` while no other run, of this process or another, works in the folder. The system holds the lock for the
 * open database file, so it goes with the process that holds it, however that ends.
 */
export async function locked<T>(folder: Folder, work: () => Promise<T>): Promise<T> {
	mkdirSync(folder.work(), { recursive: true });
	const lock = new DatabaseSync(folder.work("lock.sqlite"));
	try {
		try {
			lock.exec("BEGIN EXCLUSIVE");
		} catch (error) {
			throw (error as { errcode?: number }).errcode === SQLITE_BUSY ? new Problem("busy", folder.root) : error;
		}
		return await work();
	} finally {
		lock.close();
	}
}
