/** Licences that let anyone copy a repository's pictures into this page, with the author named beside them. */
const OPEN = new Set(
	[
		"0BSD",
		"AGPL-3.0",
		"Apache-2.0",
		"Artistic-2.0",
		"BlueOak-1.0.0",
		"BSD-2-Clause",
		"BSD-3-Clause",
		"BSL-1.0",
		"CC-BY-4.0",
		"CC-BY-SA-4.0",
		"CC0-1.0",
		"EPL-2.0",
		"EUPL-1.2",
		"GPL-2.0",
		"GPL-3.0",
		"ISC",
		"LGPL-2.1",
		"LGPL-3.0",
		"MIT",
		"MIT-0",
		"MPL-2.0",
		"Unlicense",
		"WTFPL",
		"Zlib",
	].map((id) => id.toLowerCase()),
);

function isOpen(licence: string): boolean {
	const ids = licence.replace(/[()]/g, " ").split(/\s+(?:AND|OR)\s+/i);
	return ids.every((id) =>
		OPEN.has(
			id
				.trim()
				.toLowerCase()
				.replace(/-(only|or-later)$|\+$/, ""),
		),
	);
}

/** What GitHub too calls a licence it can't name. */
export const UNCLEAR = "NOASSERTION";
const STATED_MAX = 100;

/** The licence a package states: `null` where it states none, unclear where it isn't one name. */
export function statedLicence(manifest: Readonly<Record<string, unknown>>): string | null {
	const stated = manifest.license ?? manifest.licenses;
	if (stated === undefined) return "license" in manifest ? UNCLEAR : null;
	return typeof stated === "string" && stated.length <= STATED_MAX && stated.trim() !== "" ? stated : UNCLEAR;
}

/**
 * `stated`: what the repository and its packages each say, `null` where one says nothing. Every statement has to allow
 * copying: a licence file GitHub can't name (`NOASSERTION`) beside a package that says MIT is not clear.
 */
export function mayCopyPictures(stated: readonly (string | null)[]): boolean {
	const said = stated.filter((licence) => licence !== null);
	return said.length > 0 && said.every(isOpen);
}
