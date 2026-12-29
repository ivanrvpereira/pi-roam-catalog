import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { messages } from "../messages.ts";
import type { Fact } from "../own.ts";

const HELPED = [
	"signed-out",
	"program-missing",
	"rate-limit",
	"offline",
	"folder",
	"busy",
	"not-checked",
	"submissions",
	"cut-off",
] as const;

export function useWords() {
	const { t, locale } = useMessages(messages);
	return {
		t,
		moment: (at: number): string =>
			new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(at),
		clock: (at: number): string => new Intl.DateTimeFormat(locale, { timeStyle: "medium" }).format(at),
		passed: (ms: number): string => t("duration", Math.max(0, Math.floor(ms / 1000))),
		problem: ({ kind, about }: Fact): { readonly title: string; readonly help: string } => {
			if (kind === "program-missing")
				return { title: t("problem_program-missing", about), help: t("problem_program-missingHelp") };
			const title = t(`problem_${kind}` as "problem_git");
			const helped = (HELPED as readonly string[]).includes(kind);
			return {
				title,
				help: [helped ? t(`problem_${kind}Help` as "problem_folderHelp") : "", about].filter(Boolean).join(" "),
			};
		},
		stage: (stage: string): string => t(`stage_${stage}` as "stage_build"),
	};
}
