/** In order. Each reads what the ones before it wrote, so each can be run alone and again. */
export const STAGES = ["prepare", "discover", "gate", "judge", "fetch", "describe", "build", "check"] as const;
export type Stage = (typeof STAGES)[number];

/** One entry takes one request, or two. What is over this waits for the next run. */
export const MODEL_REQUESTS_MAX = 300;
