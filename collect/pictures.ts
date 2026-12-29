import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { posix } from "node:path";
import type { Curation } from "./curation.ts";
import type { RepoFiles } from "./fetch.ts";
import { type Folder, hash, pooled, readJson, write, writeRecords } from "./folder.ts";
import type { GitHub } from "./github.ts";
import { type Note, reasonOf } from "./problem.ts";
import type { Candidate, CatalogEntry, FoundEntry, Picture, PicturedEntry, RepoFacts } from "./types.ts";
import { type Measure, type Pictures, type PictureType, typeOf } from "./webp.ts";

/** Fetches a picture, or answers why there is none. Throws when it can't be known now, as when a server fails. */
export type FetchPicture = (address: string) => Promise<Uint8Array | string>;

/** What is known of a picture without fetching it again. `from`: the content it was measured from. */
type Known = { readonly from: string } & (
	| (Measure & { readonly file: string; readonly large: boolean })
	| { readonly error: string }
);

const FETCHED_MAX = 6;
const SHOWN_MAX = 4;
export const PICTURE_MAX_BYTES = 10 * 1024 * 1024;
const LFS_POINTER = "version https://git-lfs";
const HOSTS = /^(github\.com|[\w.-]+\.githubusercontent\.com|[\w-]+\.github\.io)$/;

export function pictureFetcher(signal?: AbortSignal): FetchPicture {
	return async (address) => {
		let at = address;
		for (let hop = 0; hop < 5; hop++) {
			const { protocol, host } = new URL(at);
			const isAsset = /^github-production-user-asset-\w+\.s3\.amazonaws\.com$/.test(host);
			if (protocol !== "https:" || !(HOSTS.test(host) || isAsset)) return "another host";
			const limit = AbortSignal.timeout(60_000);
			const answer = await fetch(at, {
				redirect: "manual",
				signal: signal === undefined ? limit : AbortSignal.any([signal, limit]),
			});
			const next = answer.headers.get("location");
			if (answer.status >= 300 && answer.status < 400 && next !== null) {
				await answer.body?.cancel();
				at = new URL(next, at).href;
				continue;
			}
			if (answer.status === 404 || answer.status === 410) return `HTTP ${answer.status}`;
			if (answer.status !== 200 || answer.body === null) throw new Error(`HTTP ${answer.status}`);
			const parts: Uint8Array[] = [];
			let size = 0;
			for await (const part of answer.body) {
				size += part.length;
				if (size > PICTURE_MAX_BYTES) return "over 10 MB";
				parts.push(part);
			}
			return Buffer.concat(parts);
		}
		return "too many redirects";
	};
}

export type PicturesDeps = {
	readonly gitHub: GitHub;
	readonly fetchPicture: FetchPicture;
	readonly pictures: Pictures;
	readonly curation: Curation;
	/** Entries that stay as the page has them, with their pictures. */
	readonly kept: readonly CatalogEntry[];
	readonly note: Note;
	readonly say: (text: string) => void;
	readonly signal: AbortSignal | undefined;
};

/**
 * Chooses the pictures of each entry. Where every licence allows it a picture is copied into the page; otherwise the
 * page shows it from its own address and nothing of it is kept.
 */
export async function choosePictures(
	folder: Folder,
	entries: readonly FoundEntry[],
	repos: ReadonlyMap<string, { readonly facts: RepoFacts; readonly files: RepoFiles }>,
	{ gitHub, fetchPicture, pictures, curation, kept, note, say, signal }: PicturesDeps,
): Promise<PicturedEntry[]> {
	const ledger = folder.site("data", "pictures.json");
	const before = readJson<Record<string, Known>>(ledger, {});
	const now: Record<string, Known> = {};
	const attached = new Map<string, Promise<Map<string, string>>>();
	const raw = (file: string) => folder.work("raw", file);

	const leftOut = (repo: string, { ref }: Candidate, why: string) =>
		note("picture left out", `${repo}: ${ref.slice(0, 200)}: ${why}`);
	const keyOf = (repo: string, { kind, ref }: Candidate) => `${repo}|${kind}|${ref}`;
	const rawAddress = (repo: string, ref: string, path: string) =>
		`https://raw.githubusercontent.com/${repo}/${ref}/${path.split("/").map(encodeURIComponent).join("/")}`;

	async function bytesOf(
		facts: RepoFacts,
		picture: Candidate,
	): Promise<{ bytes: Uint8Array; large: boolean } | string> {
		let address = picture.ref;
		if (picture.kind === "repo") address = rawAddress(facts.repo, facts.head!, picture.ref);
		if (picture.kind === "attachment") {
			const known = attached.get(facts.repo) ?? gitHub.attachments(facts.repo);
			attached.set(facts.repo, known);
			const id = /[0-9a-f-]{36}/.exec(picture.ref)?.[0];
			address = (id && (await known).get(id)) || picture.ref;
		}
		const got = await fetchPicture(address);
		if (typeof got === "string") return got;
		if (!Buffer.from(got.subarray(0, LFS_POINTER.length)).equals(Buffer.from(LFS_POINTER)))
			return { bytes: got, large: false };
		const media = await fetchPicture(largeFile(address));
		return typeof media === "string" ? media : { bytes: media, large: true };
	}

	async function look(facts: RepoFacts, files: RepoFiles, picture: Candidate): Promise<Known> {
		const from = picture.kind === "repo" ? files.blobs[picture.ref]![0] : picture.ref;
		const known = before[keyOf(facts.repo, picture)];
		// Something that failed is tried again once its repository changes.
		if (known?.from === from || known?.from === facts.head) return known;
		if (picture.kind === "repo" && files.blobs[picture.ref]![1] > PICTURE_MAX_BYTES)
			return { from, error: "over 10 MB" };
		const got = await bytesOf(facts, picture);
		say(`looked at a picture of ${facts.repo}`);
		if (typeof got === "string") return { from: facts.head!, error: got };
		const type = typeOf(got.bytes);
		const measured = type === null ? "no picture" : await pictures.measure(got.bytes, type);
		if (type === null || typeof measured === "string") return { from: facts.head!, error: String(measured) };
		const file = `${createHash("sha1").update(got.bytes).digest("hex")}.${type}`;
		write(raw(file), got.bytes);
		return { from, file, large: got.large, ...measured };
	}

	/** Answers why the picture can't be copied into the page. */
	async function copy(facts: RepoFacts, picture: Candidate, file: string, name: string): Promise<string | null> {
		if (!existsSync(raw(file))) {
			const again = await bytesOf(facts, picture);
			if (typeof again === "string") return again;
			write(raw(file), again.bytes);
		}
		const { frames } = curation.pictures;
		const base = posix.basename(picture.ref);
		const at = Object.hasOwn(frames, base) ? frames[base] : undefined;
		const still = await pictures.still(readFileSync(raw(file)), file.split(".")[1] as PictureType, at);
		if (still === null) return "can't be converted";
		write(folder.site("images", name), still);
		return null;
	}

	const jobs = entries.flatMap((entry) =>
		entry.candidates.slice(0, FETCHED_MAX).map((picture) => ({ ...repos.get(entry.repo)!, picture })),
	);
	const unique = [...new Map(jobs.map((job) => [keyOf(job.facts.repo, job.picture), job])).values()];
	await pooled(unique, 6, async ({ facts, files, picture }) => {
		const key = keyOf(facts.repo, picture);
		const known = before[key];
		try {
			const found = await look(facts, files, picture);
			now[key] = found;
			if ("error" in found && found !== known) leftOut(facts.repo, picture, found.error);
		} catch (error) {
			// What is known of its older content stays, and it is asked for again the next time.
			if (known !== undefined && !("error" in known)) now[key] = known;
			leftOut(facts.repo, picture, reasonOf(error, signal));
		}
	});

	const shownBy = new Map<string, Set<string>>();
	for (const entry of entries)
		for (const picture of entry.type === "plugin" ? entry.candidates : []) {
			const known = now[keyOf(entry.repo, picture)];
			if (known === undefined || "error" in known) continue;
			const key = `${entry.repo}|${known.file}`;
			shownBy.set(key, (shownBy.get(key) ?? new Set()).add(entry.id));
		}

	const wanted = new Set(
		kept.flatMap(({ images }) => images.flatMap((image) => ("file" in image ? [posix.basename(image.file)] : []))),
	);
	const chosen = await pooled(entries, 6, async (entry): Promise<PicturedEntry> => {
		const { facts } = repos.get(entry.repo)!;
		const usable = entry.candidates.flatMap((picture) => {
			const known = now[keyOf(entry.repo, picture)];
			if (known === undefined || "error" in known || (shownBy.get(`${entry.repo}|${known.file}`)?.size ?? 0) > 1)
				return [];
			return [{ picture, known, score: picture.score }];
		});
		const images: Picture[] = [];
		for (const { picture, known } of best(usable)) {
			const about = { source: sourceOf(facts, picture), alt: picture.alt };
			const width = Math.min(known.width, 1200);
			const size = { width, height: Math.round((known.height * width) / known.width) };
			if (!entry.mayCopyPictures) {
				const address = picture.kind === "repo" ? rawAddress(facts.repo, "HEAD", picture.ref) : picture.ref;
				images.push({ ...about, ...size, url: known.large ? largeFile(address) : address });
				continue;
			}
			const name = nameOf(entry, known.file);
			try {
				const missing = existsSync(folder.site("images", name))
					? null
					: await copy(facts, picture, known.file, name);
				if (missing !== null) {
					leftOut(facts.repo, picture, missing);
					continue;
				}
			} catch (error) {
				leftOut(facts.repo, picture, reasonOf(error, signal));
				continue;
			}
			wanted.add(name);
			images.push({ ...about, ...size, file: `images/${name}` });
		}
		return { ...entry, images };
	});

	if (existsSync(folder.site("images")))
		for (const name of readdirSync(folder.site("images"))) if (!wanted.has(name)) rmSync(folder.site("images", name));
	rmSync(folder.work("raw"), { recursive: true, force: true });
	writeRecords(ledger, now);
	return chosen;
}

const largeFile = (address: string): string =>
	address.replace("https://raw.githubusercontent.com/", "https://media.githubusercontent.com/media/");

const sourceOf = ({ repo, branch }: RepoFacts, { kind, ref }: Candidate): string =>
	kind === "repo"
		? `https://github.com/${repo}/blob/${branch}/${ref.split("/").map(encodeURIComponent).join("/")}`
		: ref;

/** File systems take names of up to 255 bytes; `write` adds some for a moment. */
const NAME_MAX_BYTES = 200;

function nameOf({ repo, path, id }: FoundEntry, file: string): string {
	const about = repo.replace("/", "__");
	const where = path === "" ? "" : `__${path.replaceAll("/", "__")}`;
	const end = `${id.endsWith("#project") ? ".project" : ""}-${file.slice(0, 8)}.webp`;
	const name = `${about}${where}${end}`.replace(/[^\p{L}\p{N}_.-]+/gu, "-");
	return Buffer.byteLength(name) > NAME_MAX_BYTES ? `${about}__${hash(id)}${end}` : name;
}

type Usable = {
	readonly picture: Candidate;
	readonly known: Extract<Known, { file: string }>;
	readonly score: number;
};

function best(found: readonly Usable[]): Usable[] {
	const seen = new Set<string>();
	let usable = found.filter(({ known: { width, height, file } }) => {
		const isIcon = width === height && width <= 512;
		if (seen.has(file) || width < 300 || height < 100 || width / height > 9 || height / width > 4 || isIcon)
			return false;
		return seen.add(file);
	});
	const moves = ({ known }: Usable) => known.frames > 1;
	if (usable.some((each) => !moves(each))) usable = usable.filter(({ known }) => !known.pieces);
	const stem = ({ picture }: Usable) => posix.basename(picture.ref).replace(/\.[^.]*$/, "");
	const stills = new Set(usable.filter((each) => !moves(each)).map(stem));
	const scored = usable.map((each) => {
		const { width, height } = each.known;
		const score =
			each.score -
			(width < 500 || height < 220 ? 8 : 0) -
			(width / height > 4 ? 8 : 0) -
			(height > width * 1.4 ? 6 : 0) -
			(moves(each) && stills.has(stem(each)) ? 14 : 0);
		return { ...each, score };
	});
	return scored.sort((a, b) => b.score - a.score).slice(0, SHOWN_MAX);
}
