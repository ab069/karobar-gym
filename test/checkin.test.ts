import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addDays, SAME_VISIT_MINUTES } from "../src/shared.ts";
import { type Gym, openGym } from "./gym.ts";

let gym: Gym;
let today: string;
beforeAll(async () => { gym = await openGym(); today = await gym.today(); });
afterAll(() => gym.close());

const scan = async (number: number, who = gym.desk) => (await who("POST", "/api/checkins", { number })).body;
const visits = async (memberId: string) => (await gym.sql<{ n: number }[]>`select count(*)::int as n from visits where member_id = ${memberId}`)[0]!.n;
/** Visits can't be edited, so a test that needs an older one writes it that way. */
const cameBefore = async (memberId: string, membershipId: string, minutes: number) => gym.sql`
  insert into visits (member_id, branch_id, membership_id, staff_id, at, same_until)
  select ${memberId}, m.branch_id, ${membershipId}, (select id from staff where code = 'cashier'), t, t + interval '10 minutes'
  from members m, lateral (select now() - ${minutes}::int * interval '1 minute' as t) x where m.id = ${memberId}`;

describe("checking in", () => {
  it("welcomes a member by their number, and lists who came today", async () => {
    const member = await gym.member({ name: "Zainab Noor" });
    const { id } = await gym.sell(member, await gym.plan());
    expect(member.number).toBeGreaterThan(1000);
    expect(await scan(member.number)).toMatchObject({ in: true, again: false, status: "ok", daysLeft: 29, member: { name: "Zainab Noor", balance: 0 }, membership: { id, visits: 1 } });
    expect((await gym.desk("GET", "/api/visits")).body[0]).toMatchObject({ memberId: member.id, number: member.number, name: "Zainab Noor", letIn: false, staffName: "cashier" });
    expect((await gym.read(member.id)).recentVisits).toHaveLength(1);
  });

  it("records one visit when a card is scanned twice, or at two desks at once", async () => {
    const member = await gym.member();
    await gym.sell(member, await gym.plan({ visitLimit: 1 }));
    const tries = await Promise.all([scan(member.number), scan(member.number, gym.manager), scan(member.number)]);
    expect(tries.every((t) => t.in)).toBe(true);
    expect(tries.filter((t) => !t.again)).toHaveLength(1);
    // The only visit is used, but this is still the same arrival.
    expect(await scan(member.number)).toMatchObject({ in: true, again: true });
    expect(await visits(member.id)).toBe(1);
    await expect(gym.sql`insert into visits (member_id, branch_id, staff_id, same_until) select member_id, branch_id, staff_id, now() + interval '1 minute' from visits where member_id = ${member.id}`)
      .rejects.toMatchObject({ code: "23P01" });
    await expect(gym.sql`delete from visits`).rejects.toThrow("append-only");
  });

  it("counts a second visit later the same day", async () => {
    const member = await gym.member();
    const { id } = await gym.sell(member, await gym.plan({ visitLimit: 12 }));
    await cameBefore(member.id, id, SAME_VISIT_MINUTES + 1);
    expect(await scan(member.number)).toMatchObject({ in: true, again: false, membership: { visits: 2 } });
  });

  it("stops at the visit limit, and lets a new membership start before the old one's last day", async () => {
    const plan = await gym.plan({ visitLimit: 2 });
    const member = await gym.member();
    const old = await gym.sell(member, plan);
    await gym.age(old.id, 10);
    await cameBefore(member.id, old.id, 3 * 1440);
    await cameBefore(member.id, old.id, 2 * 1440);
    expect(await scan(member.number)).toMatchObject({ in: false, status: "used_up", membership: { visits: 2, visitLimit: 2 } });
    expect(await visits(member.id)).toBe(2);
    await gym.sell(member, plan, today);
    expect(await gym.membership(old.id)).toMatchObject({ endsOn: addDays(today, -1), cancelledAt: null });
    expect(await scan(member.number)).toMatchObject({ in: true, status: "ok", daysLeft: 29, membership: { visits: 1 } });
  });

  it("lets the desk start the paid next one today once the old one is used up", async () => {
    const plan = await gym.plan({ visitLimit: 1 });
    const member = await gym.member();
    const old = await gym.sell(member, plan);
    const next = await gym.sell(member, plan, addDays(today, 30));
    const later = await gym.sell(member, plan, addDays(today, 60));
    const start = (id: string, who = gym.desk) => who("POST", `/api/memberships/${id}/start`);
    expect((await start(next.id)).body.code).toBe("not_free");
    await gym.age(old.id, 5);
    await cameBefore(member.id, old.id, 2 * 1440);
    expect(await scan(member.number)).toMatchObject({ in: false, status: "used_up", next: { id: next.id, startsOn: addDays(today, 30), canStart: true } });
    expect((await start(later.id)).body.code).toBe("not_free");
    // Two desks at once, and it moves once.
    expect((await Promise.all([start(next.id), start(next.id, gym.manager)])).map((r) => r.status)).toEqual([200, 200]);
    expect(await gym.membership(next.id)).toMatchObject({ startsOn: today, endsOn: addDays(today, 29) });
    expect(await gym.membership(old.id)).toMatchObject({ endsOn: addDays(today, -1) });
    expect(await scan(member.number)).toMatchObject({ in: true, status: "ok", membership: { id: next.id, visits: 1 } });
    const log = await gym.sql`select detail from audit_log where action = 'membership.start' and entity_id = ${next.id}`;
    expect(log.map((l) => l.detail)).toMatchObject([{ name: "Hamza Tariq", movedFrom: addDays(today, 30), startsOn: today }]);
    // The last visit was today, so today is taken.
    expect((await start(later.id)).body.code).toBe("not_free");
  });

  it("says why not: no membership, ended, not started, paused, or outside its hours", async () => {
    const plan = await gym.plan();
    const member = await gym.member();
    expect(await scan(member.number)).toMatchObject({ in: false, status: "none" });
    const later = await gym.sell(member, plan, addDays(today, 5));
    expect(await scan(member.number)).toMatchObject({ in: false, status: "upcoming", on: addDays(today, 5) });
    await gym.age(later.id, 35);
    expect(await scan(member.number)).toMatchObject({ in: false, status: "expired", on: addDays(today, -1) });

    const paused = await gym.sell(member, plan);
    await gym.ok(gym.desk("POST", `/api/memberships/${paused.id}/freeze`, { id: member.id, startsOn: today, days: 3 }));
    expect(await scan(member.number)).toMatchObject({ in: false, status: "paused", on: addDays(today, 2) });

    const [now] = await gym.sql<{ hour: number }[]>`select extract(hour from now() at time zone timezone)::int as hour from settings`;
    const clock = (offset: number) => `${String((now!.hour + offset + 24) % 24).padStart(2, "0")}:00`;
    const [early, open] = [await gym.member(), await gym.member()];
    await gym.sell(early, await gym.plan({ fromTime: clock(3), toTime: clock(5) }));
    await gym.sell(open, await gym.plan({ fromTime: clock(-2), toTime: clock(2) }));
    expect(await scan(early.number)).toMatchObject({ in: false, status: "hours", membership: { fromTime: clock(3), toTime: clock(5) } });
    expect(await scan(open.number)).toMatchObject({ in: true });
    expect(await visits(member.id) + await visits(early.id)).toBe(0);
  });

  it("warns about money owed, but doesn't stop anyone for it", async () => {
    const member = await gym.member();
    const plan = await gym.plan();
    await gym.ok(gym.manager("POST", `/api/members/${member.id}/memberships`, gym.order(plan, today, 500_000, { payments: [{ method: "account", tendered: 500_000 }] })));
    expect(await scan(member.number)).toMatchObject({ in: true, member: { balance: 500_000 } });
  });

  it("lets a manager say yes to a no, and logs why it was one", async () => {
    const member = await gym.member({ name: "Kashif Raza" });
    const old = await gym.sell(member, await gym.plan());
    await gym.age(old.id, 40);
    const letIn = (who: Gym["desk"]) => who("POST", `/api/members/${member.id}/let-in`);
    expect((await letIn(gym.desk)).status).toBe(403);
    const tries = await Promise.all([letIn(gym.manager), letIn(gym.manager)]);
    expect(tries.map((t) => [t.body.in, t.body.again]).toSorted()).toEqual([[true, false], [true, true]]);
    const log = await gym.sql`select detail from audit_log where action = 'visit.override' and entity_id = ${member.id}`;
    expect(log).toHaveLength(1);
    expect(log[0]!.detail).toMatchObject({ name: "Kashif Raza", reason: `Membership ended ${addDays(today, -11)}` });
    // Not counted against the membership that had ended.
    expect(await gym.membership(old.id)).toMatchObject({ visits: 0 });
  });

  it("does not know a number nobody has, or a member who was removed", async () => {
    expect((await gym.desk("POST", "/api/checkins", { number: 999_999 })).status).toBe(404);
    const member = await gym.member();
    await gym.ok(gym.manager("PATCH", `/api/customers/${member.id}`, { active: false }));
    expect(await scan(member.number)).toMatchObject({ code: "not_found" });
  });
});

describe("the shop's own day", () => {
  it("ends a membership at midnight where the shop is, not where the server is", async () => {
    // These two are 25 hours apart, so they never share a date.
    await gym.timezone("Pacific/Pago_Pago");
    const west = await gym.today();
    const member = await gym.member();
    const dayPass = await gym.plan({ days: 1 });
    await gym.sell(member, dayPass, west);
    expect(await scan(member.number)).toMatchObject({ in: true, daysLeft: 0 });
    await gym.timezone("Pacific/Kiritimati");
    const east = await gym.today();
    expect(east > west).toBe(true);
    const other = await gym.member();
    const passed = await gym.sell(other, dayPass, east);
    expect(await scan(other.number)).toMatchObject({ in: true, daysLeft: 0 });
    expect(await gym.membership(passed.id)).toMatchObject({ endsOn: east, lastVisitOn: east });
    expect(await gym.read(member.id)).toMatchObject({ status: "expired", on: west });
    await gym.timezone("Pacific/Pago_Pago");
    expect(await gym.read(other.id)).toMatchObject({ status: "upcoming", on: east });
    await gym.timezone("Asia/Karachi");
  });
});

describe("branches", () => {
  it("lets a plan for every branch in anywhere, and hides everyone else's members", async () => {
    const city = await gym.ok<{ id: string }>(gym.owner("POST", "/api/branches", { name: "City" }));
    const far = await gym.post("cashier2", city.id);
    const [local, roaming] = [await gym.member({ name: "Local Laila" }), await gym.member({ name: "Roaming Rida" })];
    await gym.sell(local, await gym.plan());
    await gym.sell(roaming, await gym.plan({ everyBranch: true }));

    expect(await scan(roaming.number, far)).toMatchObject({ in: true, status: "ok" });
    expect((await far("GET", "/api/visits")).body).toHaveLength(1);
    expect((await gym.desk("GET", "/api/visits")).body.some((v: { memberId: string }) => v.memberId === roaming.id)).toBe(false);
    // The same answer as for a number that doesn't exist.
    expect(await scan(local.number, far)).toEqual(await scan(999_999, far));

    const body = { reason: "x" };
    const { memberships: [theirs] } = await gym.read(local.id);
    for (const [method, url, sent] of [
      ["GET", `/api/members/${local.id}`], ["PATCH", `/api/members/${local.id}`, { sex: "female" }],
      ["POST", `/api/members/${local.id}/memberships`, gym.order(await gym.plan(), today)],
      ["POST", `/api/memberships/${theirs!.id}/freeze`, { id: local.id, startsOn: today, days: 1 }],
      ["POST", "/api/checkins", { memberId: local.id }],
    ] as const) expect([url, (await far(method, url, sent)).status]).toEqual([url, 404]);
    const found = async (q: string) => (await far("GET", `/api/members?q=${q}`)).body.map((m: { name: string }) => m.name);
    expect(await found("Laila")).toEqual([]);
    expect(await found("Rida")).toEqual(["Roaming Rida"]);
    expect(await found("")).toEqual([]);

    const manager = await gym.post("trainer", city.id);
    expect((await manager("PUT", `/api/members/${local.id}/health`, { healthNote: "x", was: "" })).status).toBe(404);
    expect((await gym.desk("PATCH", `/api/members/${local.id}`, { branchId: city.id })).status).toBe(403);
    expect((await gym.manager("PATCH", `/api/members/${local.id}`, { branchId: city.id })).status).toBe(200);
    expect((await gym.manager("GET", `/api/members/${local.id}`)).status).toBe(404);
    expect((await gym.manager("POST", `/api/memberships/${theirs!.id}/cancel`, body)).status).toBe(404);
    expect(await scan(local.number, far)).toMatchObject({ in: true });
    // The owner sees every branch, and is told whose plan it is.
    expect(await scan(local.number, gym.owner)).toMatchObject({ in: true, again: true });
  });
});
