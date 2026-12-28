import type { Fact } from "../own.ts";
import styles from "./catalog.module.css";
import { useWords } from "./words.ts";

export function ProblemNotice({ problem }: { readonly problem: Fact }) {
	const { problem: words } = useWords();
	const { title, help } = words(problem);
	return (
		<div className={styles.notice} data-catalog-problem={problem.kind} data-tone="negative" role="alert">
			<strong>{title}</strong>
			{help === "" ? null : <p>{help}</p>}
		</div>
	);
}
