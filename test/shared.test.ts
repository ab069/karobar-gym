import { describe, expect, it } from "vitest";
import { addDays, daysBetween, freeFrom, lastDay, type Membership, standing, weekdayOf, withinHours } from "../src/shared.ts";

const months = (n: number) => ({ months: n, days: null });
const days = (n: number) => ({ months: null, days: n });

describe("days", () => {
  it.each([
    ["2027-01-15", months(1), "2027-02-14"], ["2027-01-01", months(1), "2027-01-31"], ["2027-02-01", months(1), "2027-02-28"],
    // A month too short for the date ends on its last day, and the renewal carries on from the 1st.
    ["2027-01-31", months(1), "2027-02-28"], ["2027-01-30", months(1), "2027-02-28"], ["2027-01-29", months(1), "2027-02-28"], ["2027-01-28", months(1), "2027-02-27"],
    ["2028-01-31", months(1), "2028-02-29"], ["2028-01-29", months(1), "2028-02-28"], ["2027-03-31", months(1), "2027-04-30"],
    ["2027-12-31", months(2), "2028-02-29"], ["2028-02-29", months(12), "2029-02-28"], ["2027-03-01", months(12), "2028-02-29"], ["2027-11-10", months(3), "2028-02-09"],
    ["2027-01-31", days(1), "2027-01-31"], ["2027-01-31", days(30), "2027-03-01"], ["2028-02-01", days(30), "2028-03-01"],
  ])("a plan from %s for %o ends on %s", (start, length, end) => expect(lastDay(start, length)).toBe(end));

  it("counts across months, years and leap days", () => {
    expect(addDays("2027-12-31", 1)).toBe("2028-01-01");
    expect(addDays("2028-03-01", -1)).toBe("2028-02-29");
    expect(daysBetween("2028-02-28", "2028-03-01")).toBe(2);
    expect([weekdayOf("2027-01-04"), weekdayOf("2027-01-10")]).toEqual([1, 7]);
  });

  it("reads the hours of a plan, past midnight too", () => {
    expect(["05:59", "06:00", "11:59", "12:00"].map((t) => withinHours(t, "06:00", "12:00"))).toEqual([false, true, true, false]);
    expect(["21:59", "22:00", "01:59", "02:00"].map((t) => withinHours(t, "22:00", "02:00"))).toEqual([false, true, true, false]);
    expect(withinHours("03:00", null, null)).toBe(true);
  });
});

const membership = (over: Partial<Membership>): Membership => ({
  id: "a", planId: "p", planName: "Monthly", startsOn: "2027-01-01", endsOn: "2027-01-31", fromTime: null, toTime: null, visitLimit: null, freezeDays: 0,
  everyBranch: false, cancelledAt: null, cancelReason: "", visits: 0, lastVisitOn: null, freezes: [], ...over });

describe("the first free day", () => {
  it("is the day after the last membership, however they were bought", () => {
    expect(freeFrom([])).toBeNull();
    expect(freeFrom([membership({ startsOn: "2027-02-01", endsOn: "2027-02-28" }), membership({})])).toBe("2027-03-01");
    expect(freeFrom([membership({ cancelledAt: "2027-01-05T00:00:00Z" })])).toBeNull();
  });
  it("is the day after the last visit once every visit is used", () => {
    expect(freeFrom([membership({ visitLimit: 12, visits: 12, lastVisitOn: "2027-01-14" })])).toBe("2027-01-15");
    expect(freeFrom([membership({ visitLimit: 12, visits: 11, lastVisitOn: "2027-01-14" })])).toBe("2027-02-01");
    expect(freeFrom([membership({ startsOn: "2027-01-01", endsOn: "2027-01-01", visitLimit: 1, visits: 1, lastVisitOn: "2027-01-01" })])).toBe("2027-01-02");
  });
});

describe("whether someone may come in", () => {
  const at = (day: string, time: string | null = "10:00", branchId = "main") => ({ day, time, branchId });
  it("counts the days left up to the end of a renewal already bought", () => {
    const now = membership({});
    const next = membership({ id: "b", startsOn: "2027-02-01", endsOn: "2027-02-28" });
    expect(standing([now], "main", at("2027-01-31"))).toMatchObject({ status: "ok", daysLeft: 0 });
    expect(standing([next, now], "main", at("2027-01-31"))).toMatchObject({ status: "ok", daysLeft: 28, membership: { id: "a" } });
    expect(standing([now, { ...next, startsOn: "2027-02-02" }], "main", at("2027-01-31"))).toMatchObject({ daysLeft: 0 });
  });
  it.each([
    ["none", [], at("2027-01-10"), null],
    ["none", [membership({ cancelledAt: "2027-01-05T00:00:00Z" })], at("2027-01-10"), null],
    ["expired", [membership({})], at("2027-02-01"), "2027-01-31"],
    ["upcoming", [membership({}), membership({ startsOn: "2027-03-01", endsOn: "2027-03-31" })], at("2027-02-10"), "2027-03-01"],
    ["paused", [membership({ freezes: [{ id: "f", startsOn: "2027-01-08", endsOn: "2027-01-12", reason: "" }] })], at("2027-01-12"), "2027-01-12"],
    ["other_branch", [membership({})], at("2027-01-10", "10:00", "city"), null],
    ["used_up", [membership({ visitLimit: 2, visits: 2 })], at("2027-01-10"), null],
    ["hours", [membership({ fromTime: "06:00", toTime: "10:00" })], at("2027-01-10"), null],
    ["ok", [membership({ fromTime: "06:00", toTime: "10:00" })], at("2027-01-10", null), null],
    ["ok", [membership({ everyBranch: true })], at("2027-01-10", "10:00", "city"), null],
  ] as const)("says %s", (status, all, when, on) => expect(standing([...all], "main", when)).toMatchObject({ status, on }));
});
