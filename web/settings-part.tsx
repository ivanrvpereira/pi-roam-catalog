import { Button } from "@earendil-works/elanor-react";
import { PI_WORKSPACE } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	InputRow,
	RowList,
	RowNote,
	SwitchRow,
	useAction,
	useComponent,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { ModelPicker, useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import { type FormEvent, useState } from "react";
import { DECIDERS } from "../collect/decider.ts";
import { REPO, type Settings, TIME } from "../own.ts";
import styles from "./catalog.module.css";
import type { HeldCatalog } from "./held.ts";
import { useWords } from "./words.ts";

const TYPED = ["repo", "folder", "time", "timeZone"] as const;
type Typed = Pick<Settings, (typeof TYPED)[number]>;

export function SettingsPart({ held }: { readonly held: HeldCatalog }) {
	const { t } = useWords();
	const { settings } = held.data;
	const publishing = useAction(held);
	const deciding = useAction(held);
	return (
		<>
			<TypedSettings held={held} />
			<ModelRows held={held} />
			<RowList>
				<SwitchRow
					checked={settings.deciders !== null}
					data={{ "data-catalog-deciding": "" }}
					description={t("decidingHelp", DECIDERS.judging, DECIDERS.describing)}
					disabled={deciding.pending}
					label={t("deciding")}
					onChange={(on) =>
						void deciding.run((ctx) => held.plain.change({ deciders: on ? { ...DECIDERS } : null }, ctx))
					}
				/>
				<SwitchRow
					checked={settings.publishing}
					data={{ "data-catalog-publishing": "" }}
					description={t("publishingHelp")}
					disabled={publishing.pending}
					label={t("publishing")}
					onChange={(on) => void publishing.run((ctx) => held.plain.change({ publishing: on }, ctx))}
				/>
			</RowList>
			<ErrorLine text={deciding.error ?? publishing.error} />
		</>
	);
}

/** Saved together. A field nobody typed in follows what is saved. */
function TypedSettings({ held }: { readonly held: HeldCatalog }) {
	const { t } = useWords();
	const { settings } = held.data;
	const action = useAction(held);
	const [draft, setDraft] = useState<Partial<Typed>>({});
	const [wrong, setWrong] = useState<string>();
	const changed = Object.fromEntries(
		TYPED.flatMap((name) => {
			const value = draft[name]?.trim();
			return value === undefined || value === settings[name] ? [] : [[name, value]];
		}),
	) as Partial<Typed>;
	const isChanged = Object.keys(changed).length > 0;
	const save = async (event: FormEvent) => {
		event.preventDefault();
		if (!isChanged) return;
		const problem =
			changed.repo !== undefined && !REPO.test(changed.repo)
				? t("wrongRepo")
				: changed.time !== undefined && !TIME.test(changed.time)
					? t("wrongTime")
					: undefined;
		setWrong(problem);
		if (problem !== undefined) return;
		const saved = await action.run((ctx) => held.plain.change(changed, ctx));
		if (saved.kind === "done") setDraft({});
	};
	return (
		<form className={styles.form} onSubmit={(event) => void save(event)}>
			<RowList>
				{TYPED.map((name) => (
					<InputRow
						data={{ "data-catalog-setting": name }}
						description={t(`${name}Help`)}
						key={name}
						label={t(name)}
						onChange={(value) => setDraft({ ...draft, [name]: value })}
						value={draft[name] ?? settings[name]}
					/>
				))}
			</RowList>
			<ErrorLine text={wrong ?? action.error} />
			<div className={styles.acts}>
				<Button disabled={!isChanged} hierarchy="secondary" pending={action.pending} type="submit">
					{t("save")}
				</Button>
			</div>
		</form>
	);
}

const INFO = ["info"] as const;

function ModelRows({ held }: { readonly held: HeldCatalog }) {
	const { t } = useWords();
	const pi = useWorkspace(PI_WORKSPACE, INFO);
	const workspace = pi.kind === "ready" ? pi.held.data.info.workspace : undefined;
	const offered = useSessionModels(workspace, "new");
	const Picker = useComponent(ModelPicker);
	const action = useAction(held);
	const choose = (model: Settings["model"]) => void action.run((ctx) => held.plain.change({ model }, ctx));
	return (
		<>
			<RowList>
				{Picker === undefined ? null : (
					<Picker
						models={offered.kind === "ready" ? offered.rows : undefined}
						onChange={choose}
						onNone={() => choose(null)}
						value={held.data.settings.model}
						variant="rows"
					/>
				)}
			</RowList>
			<RowNote>{t("modelHelp")}</RowNote>
			<ErrorLine text={offered.kind === "failed" ? offered.error : action.error} />
		</>
	);
}
