import { Button } from "@earendil-works/elanor-react";
import { ErrorLine, RowList, RowNote, useAction, ValueRow } from "@earendil-works/pi-roam/v1/web";
import type { Fact, LastRun, Names, Report } from "../own.ts";
import styles from "./catalog.module.css";
import type { HeldCatalog } from "./held.ts";
import { ProblemNotice } from "./notice.tsx";
import { useWords } from "./words.ts";

const MINUTE = 60_000;

export function LastRunPart({ held, last }: { readonly held: HeldCatalog; readonly last: LastRun | null }) {
	const { t, moment } = useWords();
	const publish = useAction(held);
	if (last === null) return <RowNote>{t("never")}</RowNote>;
	const { outcome, problem, report, by, startedAt, endedAt } = last;
	return (
		<>
			{problem === null ? null : <ProblemNotice problem={problem} />}
			<RowList>
				<ValueRow data={{ "data-catalog-outcome": outcome }} label={t("result")} value={t(`outcome_${outcome}`)} />
				<ValueRow label={t("started")} value={t(`startedBy_${by}`, moment(startedAt))} />
				<ValueRow label={t("took")} value={t("minutes", Math.floor((endedAt - startedAt) / MINUTE))} />
				{report === null ? null : (
					<ValueRow label={t("entries")} value={t("entriesOf", report.entries, report.published)} />
				)}
			</RowList>
			{report === null ? null : <ReportPart report={report} />}
			{outcome === "ready" ? (
				<div className={styles.acts}>
					<Button
						hierarchy="primary"
						onClick={() => void publish.run((ctx) => held.plain.publishNow(ctx))}
						pending={publish.pending || held.data.running !== null}
					>
						{t("publish")}
					</Button>
				</div>
			) : null}
			<ErrorLine text={publish.error} />
		</>
	);
}

function ReportPart({ report }: { readonly report: Report }) {
	const { t } = useWords();
	return (
		<>
			{(["added", "changed", "dropped", "waiting"] as const).map((kind) => (
				<NamesPart key={kind} names={report[kind]} title={t(kind)} />
			))}
			<Facts facts={report.failures} title={t("failures")} tone="negative" />
			<Facts facts={report.notes} title={t("notes")} tone="warning" />
		</>
	);
}

function NamesPart({ names, title }: { readonly names: Names; readonly title: string }) {
	const { t } = useWords();
	if (names.count === 0)
		return (
			<p className={styles.none}>
				{title} <span className={styles.count}>0</span>
			</p>
		);
	return (
		<details className={styles.names}>
			<summary>
				{title} <span className={styles.count}>{names.count.toLocaleString("en")}</span>
			</summary>
			<ul>
				{names.first.map((name) => (
					<li key={name}>{name}</li>
				))}
				{names.count > names.first.length ? <li>{t("andMore", names.count - names.first.length)}</li> : null}
			</ul>
		</details>
	);
}

type FactsProps = { readonly facts: readonly Fact[]; readonly title: string; readonly tone: "negative" | "warning" };

export function Facts({ facts, title, tone }: FactsProps) {
	if (facts.length === 0) return null;
	return (
		<div className={styles.notice} data-tone={tone}>
			<strong>{title}</strong>
			<ul>
				{facts.map(({ kind, about }) => (
					<li key={`${kind}:${about}`}>{about === "" ? kind : `${kind}: ${about}`}</li>
				))}
			</ul>
		</div>
	);
}
