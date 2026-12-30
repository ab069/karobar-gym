import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addDays, lastDay } from "../src/shared.ts";
import { type Gym, openGym } from "./gym.ts";

let gym: Gym;
let today: string;
beforeAll(async () => { gym = await openGym(); today = await gym.today(); });
afterAll(() => gym.close());
const buy = (who: Gym["desk"], id: string, body: object) => who("POST", `/api/members/${id}/memberships`, body);

describe("selling a plan", () => {
  it("bills the plan and the joining fee once, and works out the last day", async () => {
    const plan = await gym.plan({ days: null, months: 1, joiningFee: 200_000, taxRate: 16_000 });
    const member = await gym.member();
    expect((await buy(gym.desk, member.id, gym.order(plan, today))).body.code).toBe("price_changed");
    const { body: sale } = await buy(gym.desk, member.id, gym.order(plan, today, 700_000));
    expect(sale).toMatchObject({ total: 700_000, customerId: member.id, lines: [{ name: plan.name, total: 500_000 }, { name: "Joining fee", total: 200_000 }] });
    expect(sale.tax).toBeGreaterThan(0);
    const now = await gym.read(member.id);
    expect(now).toMatchObject({ status: "ok", memberships: [{ id: sale.id, startsOn: today, endsOn: lastDay(today, plan), price: 500_000, saleNumber: sale.number }] });
    const next = addDays(lastDay(today, plan), 1);
    const { body: renewal } = await buy(gym.desk, member.id, gym.order(plan, next));
    expect(renewal).toMatchObject({ total: 500_000 });
    expect((await gym.membership(renewal.id))).toMatchObject({ startsOn: next, endsOn: lastDay(next, plan) });
  });

  it("asks for the joining fee until one was paid and kept, whatever was cancelled since", async () => {
    const plan = await gym.plan({ joiningFee: 200_000 });
    const member = await gym.member();
    // A plan without a fee doesn't use it up.
    const pass = await gym.sell(member, await gym.plan({ days: 1 }));
    await gym.age(pass.id, 1);
    const { body: paid } = await buy(gym.desk, member.id, gym.order(plan, today, 700_000));
    expect(paid.lines).toHaveLength(2);
    await gym.ok(gym.manager("POST", `/api/memberships/${paid.id}/cancel`, { reason: "Moved" }));
    const { body: again } = await buy(gym.desk, member.id, gym.order(plan, today));
    expect(again).toMatchObject({ total: 500_000 });
    expect((await gym.read(member.id)).memberships.map((m) => m.feeKept)).toEqual(expect.arrayContaining([true, false]));
    expect((await gym.read(member.id, gym.trainer)).memberships[0]).not.toHaveProperty("feeKept");
    await gym.ok(gym.manager("POST", `/api/sales/${paid.id}/refund`, { id: randomUUID(), method: "cash", reason: "Goodwill", lines: [{ lineId: paid.lines[1].id, qty: 1000 }] }));
    expect((await buy(gym.desk, member.id, gym.order(plan, addDays(today, 30), 700_000))).status).toBe(201);
  });

  it("is refused in another branch unless the plan works there", async () => {
    const roaming = await gym.plan({ everyBranch: true });
    const member = await gym.member();
    await gym.sell(member, roaming);
    const city = await gym.ok<{ id: string }>(gym.owner("POST", "/api/branches", { name: "Sold elsewhere" }));
    const far = await gym.post("cashier2", city.id);
    await gym.ok(far("POST", "/api/shift/open", { openingFloat: 0 }));
    const start = addDays(today, 30);
    expect((await buy(far, member.id, gym.order(await gym.plan(), start))).body.code).toBe("wrong_branch");
    expect((await buy(far, member.id, gym.order(roaming, start))).status).toBe(201);
  });

  it("changes only the parts of a plan that were sent", async () => {
    const plan = await gym.plan({ visitLimit: 12 });
    const change = (body: object) => gym.manager("PATCH", `/api/plans/${plan.id}`, body);
    await gym.ok(change({ price: 600_000 }));
    expect((await change({ freezeDays: 3 })).body).toMatchObject({ price: 600_000, freezeDays: 3, visitLimit: 12, days: 30 });
    expect((await change({ months: 1 })).body.message).toContain("days or in months");
    expect((await change({ fromTime: "06:00" })).body.message).toContain("both hours");
    expect((await change({ months: 1, days: null })).body).toMatchObject({ months: 1, days: null });
    expect((await change({})).status).toBe(400);
  });

  it("keeps what was agreed when the plan changes later", async () => {
    const plan = await gym.plan({ visitLimit: 12, fromTime: "06:00", toTime: "11:00" });
    const sale = await gym.sell(await gym.member(), plan);
    const { id, ...fields } = plan;
    await gym.ok(gym.manager("PATCH", `/api/plans/${id}`, { ...fields, price: 900_000, visitLimit: 4, fromTime: null, toTime: null }));
    expect(await gym.membership(sale.id)).toMatchObject({ price: 500_000, visitLimit: 12, fromTime: "06:00", toTime: "11:00" });
    const log = await gym.sql`select detail from audit_log where action = 'plan.update' and entity_id = ${id}`;
    expect(log[0]!.detail).toMatchObject({ from: { price: 500_000 }, to: { price: 900_000 } });
  });

  it("sells one renewal when two desks sell it at once, and takes one payment", async () => {
    const plan = await gym.plan();
    const member = await gym.member();
    await gym.sell(member, plan);
    const start = addDays(today, 30);
    const tries = await Promise.all([gym.desk, gym.manager, gym.desk].map((who) => buy(who, member.id, gym.order(plan, start))));
    expect(tries.map((t) => t.status).toSorted()).toEqual([201, 409, 409]);
    expect(tries.filter((t) => t.status === 409).every((t) => t.body.code === "overlap")).toBe(true);
    const [{ sales } = { sales: 0 }] = await gym.sql<{ sales: number }[]>`select count(*)::int as sales from sales where customer_id = ${member.id}`;
    expect(sales).toBe(2);
  });

  it("is refused by the database itself when two memberships share a day", async () => {
    const plan = await gym.plan();
    const member = await gym.member();
    const first = await gym.sell(member, plan);
    const second = await gym.sell(member, plan, addDays(today, 30));
    await expect(gym.sql`update memberships set starts_on = starts_on - 1 where id = ${second.id}`).rejects.toMatchObject({ code: "23P01" });
    // A cancelled one no longer holds its days.
    await gym.ok(gym.manager("POST", `/api/memberships/${first.id}/cancel`, { reason: "Moved away" }));
    await gym.sql`update memberships set starts_on = starts_on - 1 where id = ${second.id}`;
  });

  it("charges once when the answer got lost, even three at a time", async () => {
    const plan = await gym.plan({ joiningFee: 100_000 });
    const member = await gym.member();
    const bill = gym.order(plan, today, 600_000);
    const tries = await Promise.all([1, 2, 3].map(() => buy(gym.desk, member.id, bill)));
    expect(tries.map((t) => t.status)).toEqual([201, 201, 201]);
    expect(new Set(tries.map((t) => t.body.number)).size).toBe(1);
    expect((await gym.read(member.id)).memberships).toHaveLength(1);
    // The plan being switched off meanwhile must not make the desk charge again.
    const { id, ...fields } = plan;
    await gym.ok(gym.manager("PATCH", `/api/plans/${id}`, { ...fields, active: false }));
    expect((await buy(gym.desk, member.id, bill)).body.id).toBe(bill.id);
    expect((await buy(gym.desk, (await gym.member()).id, bill)).status).toBe(409);
    expect((await buy(gym.desk, member.id, { ...bill, startsOn: addDays(today, 1) })).body.code).toBe("id_reused");
    expect((await buy(gym.desk, (await gym.member()).id, gym.order(plan, today, 600_000))).body.code).toBe("plan_gone");
  });

  it("follows the shop's rules on discounts, accounts and drawers", async () => {
    const plan = await gym.plan();
    const member = await gym.member();
    const off = (discount: number) => gym.order(plan, today, 500_000 - discount, { discount });
    expect((await buy(gym.desk, member.id, off(60_000))).body.code).toBe("discount_limit");
    expect((await buy(gym.manager, member.id, off(60_000))).body).toMatchObject({ total: 440_000 });

    const later = await gym.member();
    const onAccount = gym.order(plan, today, 500_000, { payments: [{ method: "account", tendered: 500_000 }] });
    expect((await buy(gym.desk, later.id, onAccount)).body.code).toBe("credit_limit");
    expect((await gym.read(later.id)).memberships).toEqual([]);
    expect((await buy(gym.manager, later.id, onAccount)).status).toBe(201);
    expect(await gym.read(later.id)).toMatchObject({ status: "ok", balance: 500_000 });

    const { body: noDrawer } = await buy(gym.owner, (await gym.member()).id, gym.order(plan, today));
    expect(noDrawer.code).toBe("no_shift");
    const free = await gym.member();
    expect((await buy(gym.manager, free.id, { ...gym.order(plan, today, 0), discount: 500_000 })).body).toMatchObject({ total: 0 });
  });

  it("takes a start in the past for someone joining from paper records, but not one already over", async () => {
    const plan = await gym.plan();
    const member = await gym.member();
    expect((await buy(gym.desk, member.id, gym.order(plan, addDays(today, -30)))).body.code).toBe("bad_date");
    expect((await buy(gym.desk, member.id, gym.order(plan, addDays(today, 367)))).body.code).toBe("bad_date");
    const sale = await gym.sell(member, plan, addDays(today, -29));
    expect(await gym.membership(sale.id)).toMatchObject({ endsOn: today });
  });

  it("refuses a plan with no length, two lengths or half its hours", async () => {
    const bad = (over: object) => gym.plan(over).catch((e: Error) => e.message);
    expect(await bad({ months: 1 })).toContain("days or in months");
    expect(await bad({ days: null })).toContain("days or in months");
    expect(await bad({ fromTime: "06:00" })).toContain("both hours");
    expect(await bad({ fromTime: "06:00", toTime: "06:00" })).toContain("both hours");
    const plan = await gym.plan();
    expect((await gym.manager("POST", "/api/plans", { ...plan, active: undefined })).status).toBe(201);
    expect((await gym.manager("POST", "/api/plans", { ...plan, price: 1, active: undefined })).body.code).toBe("already_saved");
    expect((await gym.manager("POST", "/api/plans", { ...plan, id: randomUUID(), active: undefined })).body.code).toBe("duplicate");
  });
});

describe("pausing", () => {
  const pause = (who: Gym["desk"], id: string, over: object = {}) => who("POST", `/api/memberships/${id}/freeze`, { id: randomUUID(), startsOn: today, days: 5, reason: "Travelling", ...over });

  it("moves the end, and a renewal already bought, by the paused days", async () => {
    const plan = await gym.plan();
    const member = await gym.member();
    const [now, next, later] = [await gym.sell(member, plan), await gym.sell(member, plan, addDays(today, 30)), await gym.sell(member, plan, addDays(today, 63))];
    expect((await pause(gym.desk, now.id, { startsOn: addDays(today, 3) })).status).toBe(201);
    expect(await gym.membership(now.id)).toMatchObject({ endsOn: addDays(today, 34), freezes: [{ startsOn: addDays(today, 3), endsOn: addDays(today, 7) }] });
    expect(await gym.membership(next.id)).toMatchObject({ startsOn: addDays(today, 35), endsOn: addDays(today, 64) });
    // It had three free days before it, so it moves by two, not five.
    expect(await gym.membership(later.id)).toMatchObject({ startsOn: addDays(today, 65), endsOn: addDays(today, 94) });
    const log = await gym.sql`select detail from audit_log where action = 'membership.pause' and entity_id = ${now.id}`;
    expect(log[0]!.detail).toMatchObject({ name: "Hamza Tariq", pausedFrom: addDays(today, 3), pausedTo: addDays(today, 7), reason: "Travelling" });
  });

  it("keeps to the plan's limit across several pauses, unless a manager allows more", async () => {
    const { id } = await gym.sell(await gym.member(), await gym.plan({ freezeDays: 7 }));
    expect((await pause(gym.desk, id)).status).toBe(201);
    expect((await pause(gym.desk, id, { startsOn: addDays(today, 10), days: 3 })).body.code).toBe("freeze_limit");
    expect((await pause(gym.desk, id, { startsOn: addDays(today, 10), days: 2 })).status).toBe(201);
    expect((await pause(gym.manager, id, { startsOn: addDays(today, 20), days: 14 })).status).toBe(201);
    expect(await gym.membership(id)).toMatchObject({ endsOn: addDays(today, 29 + 5 + 2 + 14) });
  });

  it("can't cover days already gone, days already paused, or a membership that is not running", async () => {
    const plan = await gym.plan({ freezeDays: 60 });
    const member = await gym.member();
    const { id } = await gym.sell(member, plan);
    const next = await gym.sell(member, plan, addDays(today, 30));
    expect((await pause(gym.manager, id, { startsOn: addDays(today, -1) })).body.code).toBe("days_gone");
    expect((await pause(gym.manager, id, { startsOn: addDays(today, 30) })).body.code).toBe("after_end");
    expect((await pause(gym.manager, next.id, { startsOn: addDays(today, 31) })).body.code).toBe("not_started");
    await gym.ok(pause(gym.desk, id, { startsOn: addDays(today, 5) }));
    expect((await pause(gym.desk, id, { startsOn: addDays(today, 9) })).body.code).toBe("already_paused");
    expect((await pause(gym.desk, id, { startsOn: addDays(today, 10) })).status).toBe(201);
    // Coming in uses the day up.
    await gym.ok(gym.desk("POST", "/api/checkins", { memberId: member.id }));
    expect((await pause(gym.desk, id, { days: 1 })).body.code).toBe("came_today");
    await gym.age(next.id, -100);
    await gym.age(id, 60);
    expect((await pause(gym.manager, id)).body.code).toBe("ended");
  });

  it("is recorded once when the answer got lost or it is pressed twice", async () => {
    const { id } = await gym.sell(await gym.member(), await gym.plan());
    const body = { id: randomUUID(), startsOn: today, days: 3, reason: "" };
    const tries = await Promise.all([1, 2, 3].map(() => gym.desk("POST", `/api/memberships/${id}/freeze`, body)));
    expect(tries.map((t) => t.status)).toEqual([201, 201, 201]);
    expect(await gym.membership(id)).toMatchObject({ endsOn: addDays(today, 32) });
    expect((await gym.desk("POST", `/api/memberships/${id}/freeze`, { ...body, days: 4 })).body.code).toBe("already_saved");
    const both = await Promise.all([gym.desk, gym.manager].map((who) => pause(who, id, { startsOn: addDays(today, 10), days: 2 })));
    expect(both.map((t) => t.status).toSorted()).toEqual([201, 409]);
    await expect(gym.sql`update freezes set ends_on = ends_on + 1`).rejects.toThrow("append-only");
  });
});

describe("cancelling", () => {
  it("needs a manager and a reason, keeps the money, and frees the days", async () => {
    const plan = await gym.plan();
    const member = await gym.member();
    const { id } = await gym.sell(member, plan);
    expect((await gym.desk("POST", `/api/memberships/${id}/cancel`, { reason: "Moved" })).status).toBe(403);
    expect((await gym.manager("POST", `/api/memberships/${id}/cancel`, { reason: " " })).body.message).toBe("Give a reason");
    expect((await gym.manager("POST", `/api/memberships/${id}/cancel`, { reason: "Moved to Multan" })).status).toBe(200);
    expect(await gym.read(member.id)).toMatchObject({ status: "none", memberships: [{ cancelReason: "Moved to Multan" }] });
    expect((await gym.manager("POST", `/api/memberships/${id}/cancel`, { reason: "Again" })).body.code).toBe("cancelled");
    expect((await gym.desk("GET", `/api/sales/${id}`)).body.lines[0].returned).toBe(0);
    expect((await gym.sell(member, plan)).total).toBe(500_000);
  });

  it("happens by itself when the plan is refunded, which can't be done in part", async () => {
    const member = await gym.member();
    const sale = await gym.sell(member, await gym.plan());
    const refund = (qty: number) => gym.manager("POST", `/api/sales/${sale.id}/refund`, { id: randomUUID(), method: "cash", reason: "Injured", lines: [{ lineId: sale.lines[0]!.id, qty }] });
    expect((await refund(999)).body.code).toBe("whole_plan");
    expect(await gym.read(member.id)).toMatchObject({ status: "ok" });
    expect((await gym.desk("GET", `/api/sales/${sale.id}`)).body.lines[0].returned).toBe(0);
    expect((await refund(1000)).status).toBe(201);
    expect(await gym.read(member.id)).toMatchObject({ status: "none", memberships: [{ cancelReason: "Injured" }] });
    const log = await gym.sql`select detail from audit_log where action = 'membership.cancel' and entity_id = ${sale.id}`;
    expect(log[0]!.detail).toMatchObject({ name: "Hamza Tariq", reason: "Injured" });
  });

  it("never waits in a circle with a renewal sold at the same moment", async () => {
    const plan = await gym.plan({ days: 5 });
    for (let i = 0; i < 12; i++) {
      const member = await gym.member();
      const sale = await gym.ok<{ id: string; lines: { id: string }[] }>(gym.manager("POST", `/api/members/${member.id}/memberships`,
        gym.order(plan, today, 500_000, { payments: [{ method: "account", tendered: 500_000 }] })));
      const [back, renewal] = await Promise.all([
        gym.manager("POST", `/api/sales/${sale.id}/refund`, { id: randomUUID(), method: "account", reason: "Injured", lines: [{ lineId: sale.lines[0]!.id, qty: 1000 }] }),
        buy(gym.desk, member.id, gym.order(plan, addDays(today, 5))),
      ]);
      expect([back.status, renewal.status]).toEqual([201, 201]);
    }
  });
});
