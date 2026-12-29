import { CATEGORIES } from "./categories.ts";
import { type Curation, isEntryRemoved } from "./curation.ts";
import { FIRST_DAY } from "./discover.ts";
import { isPlainInstall } from "./install.ts";
import type { CatalogEntry } from "./types.ts";

/** The only hosts the page's policy lets a picture come from. */
const PICTURE_HOSTS = /^https:\/\/(github\.com|(raw|media|user-images)\.githubusercontent\.com|[\w-]+\.github\.io)\//;
export const isPictureAddress = (address: string): boolean => PICTURE_HOSTS.test(address);
export const isPictureFile = (path: string): boolean => /^(images|thumbs)\/[^/\\]+$/.test(path);

/** Why the page can't have this entry. */
export function entryProblems(entry: Partial<CatalogEntry>, curation: Curation): string[] {
	const problems: string[] = [];
	const { id, type, repo, url, title, createdAt, pushedAt, stars, category, summary, tags, images, thumb } = entry;
	const isDate = (value: unknown) => typeof value === "string" && !Number.isNaN(Date.parse(value));
	const valid =
		typeof id === "string" &&
		(type === "plugin" || type === "project") &&
		/^[\w.-]+\/[\w.-]+$/.test(repo ?? "") &&
		(url === `https://github.com/${repo}` || url?.startsWith(`https://github.com/${repo}/tree/`)) &&
		typeof title === "string" &&
		title.trim() !== "" &&
		isDate(createdAt) &&
		isDate(pushedAt) &&
		Number.isInteger(stars) &&
		Array.isArray(tags) &&
		Array.isArray(images);
	if (!valid) problems.push("entry not valid");
	if (type === "project" && (createdAt ?? "") < FIRST_DAY) problems.push("project older than Pi Roam");
	if (!(CATEGORIES as readonly (string | undefined)[]).includes(category)) problems.push("no category");
	if (typeof summary !== "string" || summary.trim() === "") problems.push("no summary");
	const { path = "", install = null } = entry;
	if (valid && isEntryRemoved(curation, { repo: repo!, path, type })) problems.push("removed entry is back");
	if (install !== null && !isPlainInstall(install, repo ?? "")) problems.push("install command not plain");
	const shown = [
		...(Array.isArray(images) ? images : []).map((each) => ("file" in each ? each.file : each.url)),
		thumb,
	];
	if (shown.some((each) => typeof each === "string" && !isPictureFile(each) && !isPictureAddress(each)))
		problems.push("picture from another host");
	return problems;
}
