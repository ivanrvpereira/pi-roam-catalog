#!/usr/bin/env node
import { parseArgs } from "node:util";
import { folderAt } from "./folder.ts";
import { Problem } from "./problem.ts";
import { runProgram } from "./run.ts";
import { STAGES, type Stage, toolsFor, updaterAt } from "./update.ts";

const USAGE = `Usage: node collect/cli.ts <command> --folder <working copy> [--repo <owner/name>]

  update       every stage in order; goes on where a run was cut off
  publish      put the checked page online (--local: only make the gh-pages commit)

  Stages: ${STAGES.join(", ")}

Without Pi there is no model: judge and describe leave what needs one for later.
check --allow-drop accepts that more than 10% of the entries are gone.`;

const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		folder: { type: "string", default: "." },
		repo: { type: "string", default: "" },
		local: { type: "boolean", default: false },
		"allow-drop": { type: "boolean", default: false },
	},
});
const [command = ""] = positionals;
const folder = folderAt(values.folder);
const updater = updaterAt(folder.root, toolsFor(folder, runProgram, null));

try {
	if (command === "publish") {
		console.log((await updater.publish(!values.local)) ? "published" : "nothing new to publish");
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
