import { type Hold, useHeld } from "@earendil-works/pi-roam/v1/web";
import { Catalog } from "../own.ts";

const READ = ["settings", "paused", "running", "last", "next", "tools", "log"] as const;

export function useCatalog(): Hold<typeof Catalog, typeof READ> {
	return useHeld(Catalog, {}, READ);
}

export type HeldCatalog = Extract<ReturnType<typeof useCatalog>, { kind: "ready" }>["held"];
