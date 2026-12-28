#!/usr/bin/env node
// Stands in for `gh`: answers from the JSON file FAKE_GITHUB names, `{ repos: { name: { files, ...facts } }, hang }`.
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";

const { repos, hang = false, signedOut = false } = JSON.parse(readFileSync(process.env.FAKE_GITHUB, "utf8"));
const id = (text) => createHash("sha1").update(text).digest("hex");
const headOf = ({ files }) => id(JSON.stringify(files));
const say = (value) => process.stdout.write(typeof value === "string" ? value : JSON.stringify(value));
const args = process.argv.slice(2);
appendFileSync(process.env.FAKE_GITHUB_CALLS, `${args.join(" ").replaceAll("\n", " ")}\n`);

if (args[0] === "auth") process.exit(signedOut ? 1 : 0);
if (args[0] === "--version") process.exit(0);
if (hang) await new Promise((resolve) => setTimeout(resolve, 600_000));

const factsOf = (name) => {
	const repo = repos[name];
	return {
		nameWithOwner: name,
		isPrivate: false,
		description: "",
		isFork: false,
		isArchived: false,
		createdAt: "2026-12-20T10:00:00Z",
		pushedAt: "2026-12-21T10:00:00Z",
		stargazerCount: 3,
		licenseInfo: { spdxId: "MIT" },
		defaultBranchRef: { name: "main", target: { oid: headOf(repo) } },
		owner: { login: name.split("/")[0] },
		parent: null,
		repositoryTopics: { nodes: [] },
	};
};
const text = (content) => (content === undefined ? null : { text: content });

const query = args.find((arg) => arg.startsWith("query="));
const tree = args.map((arg) => /^repos\/(.+)\/git\/trees\//.exec(arg)).find(Boolean);
if (tree) {
	const { files } = repos[tree[1]];
	const blobs = Object.entries(files).map(([path, content]) => ({
		type: "blob",
		path,
		sha: id(content),
		size: content.length,
	}));
	say({ sha: headOf(repos[tree[1]]), tree: blobs });
} else if (query) {
	const data = {};
	const errors = [];
	for (const [, alias, owner, repo] of query.matchAll(/(\w+):repository\(owner:"([^"]+)",name:"([^"]+)"\)/g)) {
		const name = `${owner}/${repo}`;
		const found = repos[name];
		if (found === undefined) {
			data[alias] = null;
			errors.push({ type: "NOT_FOUND", path: [alias], message: "Could not resolve to a Repository" });
		} else if (query.includes("nameWithOwner isPrivate")) data[alias] = factsOf(name);
		else if (query.includes("HEAD:plugin.json")) {
			const { files } = found;
			const entries = Object.keys(files).map((path) => ({ name: path }));
			data[alias] = { tree: { entries }, plugin: text(files["plugin.json"]), pkg: text(files["package.json"]) };
		} else {
			const byId = new Map(Object.values(found.files).map((content) => [id(content), content]));
			const asked = [...query.matchAll(/(f\d+):object\(oid:"(\w+)"\)/g)];
			data[alias] = Object.fromEntries(asked.map(([, field, oid]) => [field, text(byId.get(oid))]));
		}
	}
	say(errors.length > 0 ? { data, errors } : { data });
	if (errors.length > 0) {
		process.stderr.write("gh: Could not resolve to a Repository");
		process.exitCode = 1;
	}
} else {
	process.stderr.write(`gh: HTTP 404 ${args.join(" ")}`);
	process.exitCode = 1;
}
