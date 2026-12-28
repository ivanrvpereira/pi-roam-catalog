#!/usr/bin/env node
import { parseArgs } from "node:util";
import { missingFrom, problemsIn } from "./check-submissions.ts";
import { readCuration } from "./curation.ts";
import { REPO_NAME } from "./discover.ts";
import { folderAt } from "./folder.ts";
import { Problem } from "./problem.ts";
import { PAGES_BRANCH } from "./publish.ts";
import { runProgram } from "./run.ts";
import { readSubmissions, SUBMISSIONS } from "./submissions.ts";
import type { CatalogEntry } from "./types.ts";
import { STAGES, type Stage, toolsFor, updaterAt } from "./update.ts";

const USAGE = `Usage: node collect/cli.ts <command> --repo <owner/name> [--folder <working copy>]

  update       every stage in order; goes on where a run was cut off
  publish      put the checked page online
  submissions  check the new lines of a proposed list (--proposed <file>) against this one's

  Stages: ${STAGES.join(", ")}

Without Pi there is no model: judge and describe leave what needs one for later.
check --allow-drop accepts that many entries are gone.`;

const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		folder: { type: "string", default: "." },
		repo: { type: "string", default: "" },
		"allow-drop": { type: "boolean", default: false },
		proposed: { type: "string", default: "" },
	},
});
const [command = ""] = positionals;
const folder = folderAt(values.folder);
const updater = updaterAt(folder.root, toolsFor(folder, runProgram, null));

try {
	if (!REPO_NAME.test(values.repo)) {
		console.error(USAGE);
		process.exitCode = 2;
	} else if (command === "publish") {
		console.log((await updater.publish(values.repo)) ? "published" : "nothing new to publish");
	} else if (command === "submissions" && values.proposed !== "") {
		const { gitHub } = toolsFor(folder, runProgram, null);
		const page = JSON.parse(
			await gitHub.file(values.repo, `data/catalog.json?ref=${PAGES_BRANCH}`),
		) as CatalogEntry[];
		const proposed = readSubmissions(values.proposed);
		const curation = readCuration(folder);
		const problems = await problemsIn(proposed, { gitHub, curation, listed: page.map(({ repo }) => repo) });
		const isInActions = process.env.GITHUB_ACTIONS === "true";
		for (const repo of missingFrom(proposed, curation.submitted))
			console.log(`${isInActions ? `::notice file=${SUBMISSIONS}::` : ""}no longer in the list: ${repo}`);
		for (const { line, problem } of problems)
			console.log(isInActions ? `::error file=${SUBMISSIONS},line=${line}::${problem}` : `line ${line}: ${problem}`);
		if (problems.length > 0) process.exitCode = 1;
		else console.log("fine, but nobody looked for copies of listed plugins");
	} else if (command === "update" || (STAGES as readonly string[]).includes(command)) {
		const result =
			command === "update"
				? await updater.update(values.repo, (stage, count) =>
						console.error(count === 0 ? stage : `${stage} ${count}`),
					)
				: await updater.stage(command as Stage, values.repo, { allowDrop: values["allow-drop"] });
		if (result !== null) {
			const { added, changed, dropped, waiting, ...rest } = result;
			const counts = {
				added: added.length,
				changed: changed.length,
				dropped: dropped.length,
				waiting: waiting.length,
			};
			console.log(JSON.stringify({ ...rest, ...counts }, null, 2));
			if (result.failures.length > 0) process.exitCode = 1;
		}
	} else {
		console.error(USAGE);
		process.exitCode = 2;
	}
} catch (error) {
	if (!(error instanceof Problem)) throw error;
	console.error(error.message);
	process.exitCode = 1;
}
