import { RowList, ValueRow } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import { MODEL_REQUESTS_MAX, STAGES } from "../collect/stages.ts";
import type { Running } from "../own.ts";
import styles from "./catalog.module.css";
import { Facts } from "./last-run.tsx";
import { useWords } from "./words.ts";

function useNow(): number {
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, []);
	return now;
}

/** What the run at work is doing, and whether it still does anything. */
export function RunningPart({ running }: { readonly running: Running }) {
	const { t, passed } = useWords();
	const now = useNow();
	const { startedAt, activeAt, model, asked, notes } = running;
	return (
		<>
			<Stages running={running} />
			<RowList>
				<ValueRow data={{ "data-catalog-elapsed": "" }} label={t("elapsed")} value={passed(now - startedAt)} />
				<ValueRow label={t("active")} value={t("ago", passed(now - activeAt))} />
				<ValueRow
					data={{ "data-catalog-model": "" }}
					label={t("runModel")}
					value={model === null ? t("noModel") : t("thinking", model.model, model.thinking)}
				/>
				<ValueRow label={t("asked")} value={t("doneOf", asked, MODEL_REQUESTS_MAX)} />
			</RowList>
			<Facts facts={notes} title={t("notesSoFar")} tone="warning" />
		</>
	);
}

function Stages({ running: { stage: current, count, total } }: { readonly running: Running }) {
	const { t, stage } = useWords();
	const at = (STAGES as readonly string[]).indexOf(current);
	if (at === -1) return null;
	const counted = total === null ? t("done", count) : t("doneOf", count, total);
	return (
		<ol className={styles.stages}>
			{STAGES.map((name, index) => {
				const state = index < at ? "done" : index === at ? "current" : "open";
				return (
					<li
						aria-current={state === "current" ? "step" : undefined}
						data-stage={name}
						data-state={state}
						key={name}
					>
						<span>{stage(name)}</span>
						{state === "current" && (count > 0 || total !== null) ? (
							<span className={styles.count}>{counted}</span>
						) : null}
						{state === "done" ? <span className={styles.count}>{t("stageDone")}</span> : null}
					</li>
				);
			})}
		</ol>
	);
}
