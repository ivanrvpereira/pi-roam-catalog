import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Run, TIMED_OUT } from "./run.ts";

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
	/** Answers why where it can't be used. */
	measure(picture: Uint8Array, type: PictureType): Promise<Measure | string>;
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

/** No program opens a picture that says it is larger: a few bytes can ask for hours of work and all memory. */
const SIDE_MAX = 16_383;
const PIXELS_MAX = 40_000_000;
const FRAMES_MAX = 1000;
const PIXELS_OF_ALL_FRAMES_MAX = 1_500_000_000;
const PROGRAM_TIMEOUT_MS = 120_000;
const TOO_LARGE = "too large";
const NO_PICTURE = "not a whole picture";
const STILL_WIDTH = 1200;
const THUMB_WIDTH = 760;
const THUMB_MAX_RATIO = 1.1;
/** Animations often start, end or pause on an empty page: of these frames the one with the most in it is shown. */
const LOOKED_AT = [0.35, 0.55, 0.75, 0.92];

export function webpPictures(run: Run, signal?: AbortSignal): Pictures {
	const limits = { signal, timeoutMs: PROGRAM_TIMEOUT_MS };
	const done = async (program: string, ...args: string[]) => (await run(program, args, limits)).code === 0;

	async function inFolder<T>(work: (path: (name: string) => string) => Promise<T>): Promise<T> {
		const folder = mkdtempSync(join(tmpdir(), "catalog-picture-"));
		try {
			return await work((name) => join(folder, name));
		} finally {
			rmSync(folder, { recursive: true, force: true });
		}
	}

	/** A GIF or WebP as WebP, every frame of a GIF whole. */
	async function asWebp(path: (name: string) => string, given: string): Promise<{ file: string } | string> {
		if (given.endsWith(".webp")) return { file: given };
		const made = path("made.webp");
		const options = ["-quiet", "-lossy", "-q", "90", "-m", "2", "-kmin", "0", "-kmax", "1"];
		const { code } = await run("gif2webp", [...options, given, "-o", made], limits);
		return code === 0 ? { file: made } : code === TIMED_OUT ? "takes too long to convert" : NO_PICTURE;
	}

	async function info(file: string): Promise<Measure | null> {
		const { stdout } = await run("webpmux", ["-info", file], limits);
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
				if (type !== "webp") {
					const said = saysOf(Buffer.from(picture), type);
					if (said.width === 0 || said.height === 0 || said.frames === 0) return NO_PICTURE;
					if (isTooLarge(said)) return TOO_LARGE;
					if (type !== "gif") return { ...said, pieces: false };
				}
				const given = path(`given.${type}`);
				writeFileSync(given, picture);
				const made = await asWebp(path, given);
				if (typeof made === "string") return made;
				const measured = await info(made.file);
				return measured === null ? NO_PICTURE : isTooLarge(measured) ? TOO_LARGE : measured;
			}),
		still: (picture, type, at) =>
			inFolder(async (path) => {
				const given = path(`given.${type}`);
				writeFileSync(given, picture);
				let source = given;
				let width: number;
				if (type === "png" || type === "jpg") width = saysOf(Buffer.from(picture), type).width;
				else {
					const made = await asWebp(path, given);
					const measured = typeof made === "string" ? null : await info(made.file);
					if (typeof made === "string" || measured === null) return null;
					source = measured.frames > 1 ? await bestFrame(path, made.file, measured, at) : made.file;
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

type Said = { readonly width: number; readonly height: number; readonly frames: number };

const isTooLarge = ({ width, height, frames }: Said): boolean =>
	Math.max(width, height) > SIDE_MAX ||
	width * height > PIXELS_MAX ||
	frames > FRAMES_MAX ||
	width * height * frames > PIXELS_OF_ALL_FRAMES_MAX;

/** What a PNG, JPEG or GIF says about itself, read from its headers alone. All 0 where it says nothing. */
function saysOf(bytes: Buffer, type: PictureType): Said {
	if (type === "gif") return gifSays(bytes);
	if (type === "png")
		return bytes.length < 24 ? NOTHING : { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), frames: 1 };
	for (let at = 2; at + 9 < bytes.length; at += 2 + bytes.readUInt16BE(at + 2)) {
		const marker = bytes[at + 1]!;
		if (bytes[at] !== 0xff) break;
		const isFrame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
		if (isFrame) return { width: bytes.readUInt16BE(at + 7), height: bytes.readUInt16BE(at + 5), frames: 1 };
	}
	return NOTHING;
}
const NOTHING: Said = { width: 0, height: 0, frames: 0 };

/** The size is the canvas's, or a frame's that is larger than it. */
function gifSays(bytes: Buffer): Said {
	if (bytes.length < 13) return NOTHING;
	const colours = (flags: number) => (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0);
	let [width, height, frames] = [bytes.readUInt16LE(6), bytes.readUInt16LE(8), 0];
	let at = 13 + colours(bytes[10]!);
	const skipBlocks = () => {
		while (at < bytes.length && bytes[at] !== 0) at += bytes[at]! + 1;
		at += 1;
	};
	while (at + 9 < bytes.length) {
		if (bytes[at] === 0x21) at += 2;
		else if (bytes[at] === 0x2c) {
			frames += 1;
			width = Math.max(width, bytes.readUInt16LE(at + 1) + bytes.readUInt16LE(at + 5));
			height = Math.max(height, bytes.readUInt16LE(at + 3) + bytes.readUInt16LE(at + 7));
			at += 11 + colours(bytes[at + 9]!);
		} else break;
		skipBlocks();
	}
	return { width, height, frames };
}
