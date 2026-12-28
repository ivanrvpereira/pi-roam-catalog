export type Daily = { readonly time: string; readonly timeZone: string };

const DAY_MS = 86_400_000;

export const isTimeZone = (name: string): boolean => {
	try {
		new Intl.DateTimeFormat("en", { timeZone: name });
		return true;
	} catch {
		return false;
	}
};

/** The wall clock of `timeZone` at `at`, written as if it were UTC. */
function wallClock(at: number, timeZone: string): number {
	const format = new Intl.DateTimeFormat("en-CA", {
		timeZone,
		hourCycle: "h23",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit",
	});
	const part = Object.fromEntries(format.formatToParts(at).map(({ type, value }) => [type, Number(value)]));
	return Date.UTC(part.year!, part.month! - 1, part.day!, part.hour!, part.minute!, part.second!);
}

/** The run's moment on the day of `timeZone` that is `days` after the one at `at`. */
function moment({ time, timeZone }: Daily, at: number, days: number): number {
	const [hours, minutes] = time.split(":").map(Number);
	const day = Math.floor(wallClock(at, timeZone) / DAY_MS) + days;
	const wanted = day * DAY_MS + (hours! * 60 + minutes!) * 60_000;
	const guess = wanted - (wallClock(wanted, timeZone) - wanted);
	return guess + (wanted - wallClock(guess, timeZone));
}

export const lastMoment = (daily: Daily, now: number): number =>
	[0, -1].map((days) => moment(daily, now, days)).find((at) => at <= now) ?? moment(daily, now, -2);

export const nextMoment = (daily: Daily, now: number): number =>
	[0, 1].map((days) => moment(daily, now, days)).find((at) => at > now) ?? moment(daily, now, 2);

export type Plan = Daily & { readonly paused: boolean; readonly repo: string; readonly handled: number };

/**
 * What the clock asks for: whether to start a run, and up to which moment runs are dealt with now. However many
 * moments passed while Pi was down, they ask for one run. One that comes during an update is dealt with by it, one
 * that comes while the page is being published waits until that is over.
 */
export function due(
	plan: Plan,
	now: number,
	running: "update" | "publish" | null,
): { readonly start: boolean; readonly handled: number } {
	const last = lastMoment(plan, now);
	if (last <= plan.handled || running === "publish") return { start: false, handled: plan.handled };
	return { start: !plan.paused && plan.repo !== "" && running === null, handled: last };
}
