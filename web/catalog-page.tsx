import { Button } from "@earendil-works/elanor-react";
import { ErrorLine, RowHeading, RowList, useAction, ValueRow } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useEffectEvent } from "react";
import styles from "./catalog.module.css";
import { type HeldCatalog, useCatalog } from "./held.ts";
import { LastRunPart } from "./last-run.tsx";
import { LogPart } from "./log-part.tsx";
import { ProblemNotice } from "./notice.tsx";
import { RunningPart } from "./running-part.tsx";
import { SettingsPart } from "./settings-part.tsx";
import { useWords } from "./words.ts";

export function CatalogPage() {
	const { t } = useWords();
	const hold = useCatalog();
	switch (hold.kind) {
		case "loading":
			return null;
		case "unavailable":
			return <p className={styles.denied}>{t("notOwner")}</p>;
		case "failed":
			return <ErrorLine text={hold.error} />;
		case "ready":
			return <Loaded held={hold.held} />;
	}
}

function Loaded({ held }: { readonly held: HeldCatalog }) {
	const { t, moment, stage } = useWords();
	const { settings, paused, running, last, next, tools } = held.data;
	const run = useAction(held);
	const stop = useAction(held);
	const pause = useAction(held);
	const look = useAction(held);
	const lookOnce = useEffectEvent(
		() =>
			void look.run(async (ctx) => {
				await held.plain.lookAtLog(ctx);
				return held.plain.lookAtTools(ctx);
			}),
	);
	useEffect(() => lookOnce(), []);
	const nextWords = next !== null ? moment(next) : settings.repo === "" ? t("nextNoRepo") : t("nextPaused");
	const nowWords =
		running === null
			? t("idle")
			: running.count === 0
				? stage(running.stage)
				: `${stage(running.stage)} (${running.total === null ? t("done", running.count) : t("doneOf", running.count, running.total)})`;
	return (
		<main className={styles.page} data-catalog="">
			<header className={styles.head}>
				<h1>{t("app")}</h1>
				<Button
					hierarchy="secondary"
					onClick={() => void pause.run((ctx) => held.plain.setPaused({ paused: !paused }, ctx))}
					pending={pause.pending}
				>
					{paused ? t("resume") : t("pause")}
				</Button>
				{running === null ? (
					<Button
						disabled={settings.repo === ""}
						hierarchy="primary"
						onClick={() => void run.run((ctx) => held.plain.runNow(ctx))}
						pending={run.pending}
					>
						{t("runNow")}
					</Button>
				) : (
					<Button
						hierarchy="primary"
						onClick={() => void stop.run((ctx) => held.plain.stop(ctx))}
						pending={stop.pending}
					>
						{t("stop")}
					</Button>
				)}
			</header>
			<ErrorLine text={run.error ?? stop.error ?? pause.error ?? look.error} />
			{tools !== null && tools.missing.length > 0 ? (
				<ProblemNotice problem={{ kind: "program-missing", about: tools.missing.join(", ") }} />
			) : null}
			{tools !== null && !tools.missing.includes("gh") && !tools.signedIn ? (
				<ProblemNotice problem={{ kind: "signed-out", about: "" }} />
			) : null}
			<RowList>
				<ValueRow data={{ "data-catalog-now": running?.stage ?? "" }} label={t("state")} value={nowWords} />
				<ValueRow data={{ "data-catalog-next": "" }} label={t("next")} value={nextWords} />
			</RowList>
			{running === null ? null : (
				<section className={styles.part}>
					<RowHeading>{t("progress")}</RowHeading>
					<RunningPart running={running} />
				</section>
			)}
			<LogPart folder={settings.folder} isRunning={running !== null} lines={held.data.log} />
			<section className={styles.part}>
				<RowHeading>{t("last")}</RowHeading>
				<LastRunPart held={held} last={last} />
			</section>
			<section className={styles.part}>
				<RowHeading>{t("settings")}</RowHeading>
				<SettingsPart held={held} />
			</section>
		</main>
	);
}
