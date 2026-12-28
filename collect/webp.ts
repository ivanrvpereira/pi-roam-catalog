import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Run } from "./run.ts";

export type PictureType = "png" | "jpg" | "gif" | "webp";
export type Measure = {
	readonly width: number;
	readonly height: number;
	readonly frames: number;
	/** An animation whose single frames show a piece of the picture only. */
	readonly pieces: boolean;
};

/** Reads and converts pictures. Files are strangers': only `cwebp`, `gif2webp` and `webpmux` open them. */
export type Pictures = {
	measure(picture: Uint8Array, type: PictureType): Promise<Measure | null>;
	/** A still WebP at most `STILL_WIDTH` wide. `at`: which part of an animation to show, 0 to 1. */
	still(picture: Uint8Array, type: PictureType, at?: number): Promise<Uint8Array | null>;
	thumb(still: Uint8Array): Promise<Uint8Array | null>;
};

export function typeOf(bytes: Uint8Array): PictureType | null {
	const head = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, 12));
	if (head.toString("latin1", 0, 8) === "\x89PNG\r\n\x1a\n") return "png";
	if (head.toString("latin1", 0, 3) === "\xff\xd8\xff") return "jpg";
	if (/^GIF8[79]a/.test(head.toString("latin1"))) return "gif";
	return /^RIFF.{4}WEBP/s.test(head.toString("latin1")) ? "webp" : null;
}

const STILL_WIDTH = 1200;
const THUMB_WIDTH = 760;
const THUMB_MAX_RATIO = 1.1;
/** Animations often start, end or pause on an empty page: of these frames the one with the most in it is shown. */
const LOOKED_AT = [0.35, 0.55, 0.75, 0.92];

export function webpPictures(run: Run, signal?: AbortSignal): Pictures {
	const done = async (program: string, ...args: string[]) => (await run(program, args, { signal })).code === 0;

	async function inFolder<T>(work: (path: (name: string) => string) => Promise<T>): Promise<T> {
		const folder = mkdtempSync(join(tmpdir(), "catalog-picture-"));
		try {
			return await work((name) => join(folder, name));
		} finally {
			rmSync(folder, { recursive: true, force: true });
		}
	}

	/** A GIF or WebP as WebP, every frame of a GIF whole. */
	async function asWebp(path: (name: string) => string, given: string): Promise<string | null> {
		if (given.endsWith(".webp")) return given;
		const made = path("made.webp");
		const options = ["-quiet", "-lossy", "-q", "90", "-m", "2", "-kmin", "0", "-kmax", "1"];
		return (await done("gif2webp", ...options, given, "-o", made)) ? made : null;
	}

	async function info(file: string): Promise<Measure | null> {
		const { stdout } = await run("webpmux", ["-info", file], { signal });
		const text = stdout.toString("utf8");
		const canvas = /Canvas size:? (\d+) x (\d+)/.exec(text);
		if (canvas === null) return null;
		const [width, height] = [Number(canvas[1]), Number(canvas[2])];
		const frames = Number(/Number of frames: (\d+)/.exec(text)?.[1] ?? 1);
		const whole = [...text.matchAll(/^\s*\d+:\s+(\d+)\s+(\d+)/gm)]
			.slice(1)
			.filter(([, w, h]) => Number(w) === width && Number(h) === height).length;
		return { width, height, frames, pieces: frames > 1 && whole < Math.min(3, frames - 1) };
	}

	async function bestFrame(
		path: (name: string) => string,
		file: string,
		{ width, height, frames }: Measure,
		at?: number,
	) {
		let best = { size: 0, file: path("first.webp") };
		await done("webpmux", "-get", "frame", "1", file, "-o", best.file);
		for (const share of at === undefined ? LOOKED_AT : [at]) {
			const frame = path(`${share}.webp`);
			const number = Math.floor(frames * share) + 1;
			if (!(await done("webpmux", "-get", "frame", String(number), file, "-o", frame))) continue;
			const size = await info(frame);
			if (size?.width !== width || size.height !== height) continue;
			const small = path("small.webp");
			if (!(await done("cwebp", "-quiet", "-q", "60", "-resize", "600", "0", frame, "-o", small))) continue;
			if (statSync(small).size > best.size) best = { size: statSync(small).size, file: frame };
		}
		return best.file;
	}

	return {
		measure: (picture, type) =>
			inFolder(async (path) => {
				if (type === "png" || type === "jpg") {
					const size = sizeOf(Buffer.from(picture));
					return size.width === 0 ? null : { ...size, frames: 1, pieces: false };
				}
				const given = path(`given.${type}`);
				writeFileSync(given, picture);
				const file = await asWebp(path, given);
				return file === null ? null : info(file);
			}),
		still: (picture, type, at) =>
			inFolder(async (path) => {
				const given = path(`given.${type}`);
				writeFileSync(given, picture);
				let source = given;
				let { width } = sizeOf(Buffer.from(picture));
				if (type === "gif" || type === "webp") {
					const file = await asWebp(path, given);
					const measured = file === null ? null : await info(file);
					if (file === null || measured === null) return null;
					source = measured.frames > 1 ? await bestFrame(path, file, measured, at) : file;
					width = measured.width;
				}
				const resize = width > STILL_WIDTH ? ["-resize", String(STILL_WIDTH), "0"] : [];
				const out = path("still.webp");
				const made = await done("cwebp", "-quiet", "-q", "82", "-m", "5", ...resize, source, "-o", out);
				return made ? readFileSync(out) : null;
			}),
		thumb: (still) =>
			inFolder(async (path) => {
				const source = path("still.webp");
				writeFileSync(source, still);
				const measured = await info(source);
				if (measured === null) return null;
				const { width, height } = measured;
				const kept = Math.min(height, Math.round(width * THUMB_MAX_RATIO));
				const crop = kept < height ? ["-crop", "0", "0", String(width), String(kept)] : [];
				const resize = width > THUMB_WIDTH ? ["-resize", String(THUMB_WIDTH), "0"] : [];
				const out = path("thumb.webp");
				return (await done("cwebp", "-quiet", "-q", "80", ...crop, ...resize, source, "-o", out))
					? readFileSync(out)
					: null;
			}),
	};
}

/** The size a PNG or JPEG states. */
export function sizeOf(bytes: Buffer): { readonly width: number; readonly height: number } {
	if (typeOf(bytes) === "png") return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
	for (let at = 2; at + 9 < bytes.length; at += 2 + bytes.readUInt16BE(at + 2)) {
		const marker = bytes[at + 1]!;
		if (bytes[at] !== 0xff) break;
		const isFrame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
		if (isFrame) return { width: bytes.readUInt16BE(at + 7), height: bytes.readUInt16BE(at + 5) };
	}
	return { width: 0, height: 0 };
}
