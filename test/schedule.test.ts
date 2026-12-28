import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { due, lastMoment, nextMoment } from "../server/schedule.ts";

const at = (iso: string) => Date.parse(iso);
const iso = (time: number) => new Date(time).toISOString();
const LISBON = { time: "04:00", timeZone: "Europe/Lisbon" };

describe("the daily moment", () => {
	it("is the wall clock's in its time zone, in winter and in summer", () => {
		assert.equal(iso(nextMoment(LISBON, at("2026-12-28T04:00:00Z"))), "2026-12-29T04:00:00.000Z");
		assert.equal(iso(lastMoment(LISBON, at("2026-12-28T04:00:00Z"))), "2026-12-28T04:00:00.000Z");
		assert.equal(iso(nextMoment(LISBON, at("2027-07-01T12:00:00Z"))), "2027-07-02T03:00:00.000Z");
		assert.equal(iso(nextMoment(LISBON, at("2027-03-27T12:00:00Z"))), "2027-03-28T03:00:00.000Z");
		const tokyo = { time: "00:30", timeZone: "Asia/Tokyo" };
		assert.equal(iso(nextMoment(tokyo, at("2026-12-28T15:00:00Z"))), "2026-12-28T15:30:00.000Z");
	});
	it("comes once on the day the clock skips it", () => {
		const skipped = { time: "01:30", timeZone: "Europe/Lisbon" };
		const day = nextMoment(skipped, at("2027-03-27T12:00:00Z"));
		assert.equal(iso(day).slice(0, 10), "2027-03-28");
		assert.equal(iso(nextMoment(skipped, day)).slice(0, 10), "2027-03-29");
	});
});

describe("a run is due", () => {
	const plan = { ...LISBON, paused: false, repo: "someone/catalogue", handled: at("2026-12-24T04:00:00Z") };
	const now = at("2026-12-28T09:00:00Z");
	const today = at("2026-12-28T04:00:00Z");

	it("once, however many were missed while Pi was down", () => {
		const first = due(plan, now, null);
		assert.deepEqual(first, { start: true, handled: today });
		assert.deepEqual(due({ ...plan, handled: first.handled }, now, null), { start: false, handled: today });
	});
	it("after the page is published, when it comes during that", () => {
		assert.deepEqual(due(plan, now, "publish"), { start: false, handled: plan.handled });
		assert.deepEqual(due(plan, now, null), { start: true, handled: today });
	});
	it("never while one is on, while paused, or without a repository", () => {
		assert.deepEqual(due(plan, now, "update"), { start: false, handled: today });
		assert.deepEqual(due({ ...plan, paused: true }, now, null), { start: false, handled: today });
		assert.deepEqual(due({ ...plan, repo: "" }, now, null), { start: false, handled: today });
	});
});
