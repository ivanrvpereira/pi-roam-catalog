import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { Problem } from "./problem.ts";

export type Ran = { readonly code: number; readonly stdout: Buffer; readonly stderr: string };
export type RunOptions = {
	readonly env?: Readonly<Record<string, string>>;
	readonly signal?: AbortSignal | undefined;
	/** Ends the program after this time, with the exit code `TIMED_OUT`. */
	readonly timeoutMs?: number;
};
export type Run = (program: string, args: readonly string[], options?: RunOptions) => Promise<Ran>;

/** What `timeout` of the coreutils answers too. */
export const TIMED_OUT = 124;
const TIMEOUT_MS = 10 * 60_000;
const MAX_BYTES = 256 * 1024 * 1024;

/** A server started by the system has a short PATH; these are where installers put programs. */
const USUAL_FOLDERS = ["/opt/homebrew/bin", "/usr/local/bin", join(homedir(), ".local/bin")];

export function programEnv(extra: Readonly<Record<string, string>> = {}): NodeJS.ProcessEnv {
	const { GH_DEBUG: _debug, GH_HOST: _host, ...env } = process.env;
	return {
		...env,
		PATH: [env.PATH ?? "", ...USUAL_FOLDERS].join(delimiter),
		GH_PROMPT_DISABLED: "1",
		GH_NO_UPDATE_NOTIFIER: "1",
		GIT_TERMINAL_PROMPT: "0",
		NO_COLOR: "1",
		LC_ALL: "C",
		...extra,
	};
}

export const runProgram: Run = (program, args, { env, signal, timeoutMs = TIMEOUT_MS } = {}) =>
	new Promise((resolve, reject) => {
		const child = spawn(program, args, { env: programEnv(env), stdio: ["ignore", "pipe", "pipe"], signal });
		let isTimedOut = false;
		const limit = setTimeout(() => {
			isTimedOut = true;
			child.kill("SIGKILL");
		}, timeoutMs);
		const out: Buffer[] = [];
		const err: Buffer[] = [];
		let size = 0;
		child.stdout.on("data", (chunk: Buffer) => {
			size += chunk.length;
			if (size > MAX_BYTES) child.kill();
			else out.push(chunk);
		});
		child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
		child.on("error", (error: NodeJS.ErrnoException) => {
			clearTimeout(limit);
			reject(error.code === "ENOENT" ? new Problem("program-missing", program) : error);
		});
		child.on("close", (code) => {
			clearTimeout(limit);
			const stderr = Buffer.concat(err).toString("utf8");
			if (isTimedOut)
				resolve({ code: TIMED_OUT, stdout: Buffer.alloc(0), stderr: `${stderr}\n${program} timed out` });
			else resolve({ code: code ?? 1, stdout: Buffer.concat(out), stderr });
		});
	});

export type Program = "git" | "gh" | "cwebp" | "gif2webp" | "webpmux";
const PROGRAMS: readonly (readonly [Program, string])[] = [
	["git", "--version"],
	["gh", "--version"],
	["cwebp", "-version"],
	["gif2webp", "-version"],
	["webpmux", "-version"],
];

export type Tools = { readonly missing: Program[]; readonly signedIn: boolean };

export async function lookAtTools(run: Run, signal?: AbortSignal): Promise<Tools> {
	const missing: Program[] = [];
	for (const [program, version] of PROGRAMS) {
		try {
			await run(program, [version], { signal });
		} catch (error) {
			if (!(error instanceof Problem)) throw error;
			missing.push(program);
		}
	}
	const signedIn =
		!missing.includes("gh") &&
		(await run("gh", ["auth", "token", "--hostname", "github.com"], { signal })).code === 0;
	return { missing, signedIn };
}

/** Throws the first thing a person has to put right before a run can work. */
export function requireTools({ missing, signedIn }: Tools): void {
	if (missing[0] !== undefined) throw new Problem("program-missing", missing.join(", "));
	if (!signedIn) throw new Problem("signed-out");
}
