import { useLayoutEffect, useRef } from "react";
import type { LogLine } from "../own.ts";
import styles from "./catalog.module.css";
import { useWords } from "./words.ts";

type LogPartProps = { readonly lines: readonly LogLine[]; readonly folder: string; readonly isRunning: boolean };

/** The end of the log. It follows new lines unless one has scrolled up to read. */
export function LogPart({ lines, folder, isRunning }: LogPartProps) {
	const { t, clock } = useWords();
	const box = useRef<HTMLPreElement>(null);
	const isFollowing = useRef(true);
	const follow = () => {
		if (box.current !== null && isFollowing.current) box.current.scrollTop = box.current.scrollHeight;
	};
	// biome-ignore lint/correctness/useExhaustiveDependencies: new lines are what it scrolls to.
	useLayoutEffect(follow, [lines]);
	if (lines.length === 0) return null;
	return (
		<details className={styles.log} data-catalog-log="" onToggle={follow} open={isRunning}>
			<summary>{t("log")}</summary>
			<pre
				onScroll={({ currentTarget: { scrollTop, scrollHeight, clientHeight } }) => {
					isFollowing.current = scrollHeight - scrollTop - clientHeight < 24;
				}}
				ref={box}
			>
				{lines.map(({ at, text }) => `${clock(at)}  ${text}`).join("\n")}
			</pre>
			<p>{t("logFile", `${folder}/work/run.log`)}</p>
		</details>
	);
}
