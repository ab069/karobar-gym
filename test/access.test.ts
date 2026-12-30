import { randomUUID } from "node:crypto";
import { checkAccess } from "karobar-core/testing";
import { afterAll, beforeAll, expect, it } from "vitest";
import { addDays, type GymReport } from "../src/shared.ts";
import { type Gym, openGym } from "./gym.ts";

let gym: Gym;
beforeAll(async () => { gym = await openGym(); });
afterAll(() => gym.close());

it("lets each role do its own job and no more", async () => {
  const desk = ["cashier", "manager"];
  const everyone = ["trainer", ...desk];
  const days = "from=2027-01-01&to=2027-01-02";
  expect(await checkAccess(gym.shop, {
    "GET /api/members": everyone, "GET /api/members/:id": everyone, "POST /api/members": desk, "PATCH /api/members/:id": desk, "GET /api/members/others": desk,
    "PUT /api/members/:id/health": ["trainer", "manager"],
    "GET /api/members/:id/measurements": ["trainer"], "POST /api/members/:id/measurements": ["trainer"], "DELETE /api/measurements/:id": ["trainer"],
    "GET /api/plans": desk, "POST /api/plans": ["manager"], "PATCH /api/plans/:id": ["manager"],
    "POST /api/members/:id/memberships": desk, "POST /api/memberships/:id/freeze": desk, "POST /api/memberships/:id/start": desk, "POST /api/memberships/:id/cancel": ["manager"],
    "POST /api/checkins": desk, "GET /api/visits": desk, "POST /api/members/:id/let-in": ["manager"],
    "GET /api/classes?from=2027-01-01": everyone, "POST /api/classes": ["manager"], "PATCH /api/classes/:id": ["manager"], "GET /api/trainers": ["manager"],
    "GET /api/classes/:id/bookings?day=2027-01-01": everyone, "POST /api/classes/:id/bookings": everyone,
    "PATCH /api/bookings/:id": everyone, "POST /api/bookings/:id/cancel": everyone,
    [`GET /api/gym-report?${days}`]: ["manager"],
    // The core's own routes. A trainer gets none that show money or phone numbers.
    "GET /api/customers": desk, "GET /api/items": desk, "POST /api/sales": desk, [`GET /api/sales?${days}`]: desk, "GET /api/shift": desk,
    "POST /api/sales/:id/refund": ["manager"], [`GET /api/reports?${days}`]: ["manager"], [`GET /api/audit?${days}`]: ["manager"], "GET /api/staff": [],
  }, ["/api/members", "/api/measurements", "/api/plans", "/api/checkins", "/api/visits", "/api/classes", "/api/trainers", "/api/bookings", "/api/gym-report"])).toEqual([]);
});

it("reports who joined, renewed and lapsed, what each plan earned, and when it is busy", async () => {
  const today = await gym.today();
  const plan = await gym.plan({ name: "Gold", joiningFee: 0 });
  const day = await gym.plan({ name: "Day pass", days: 1, price: 50_000 });
  const [regular, lapsed, refunded] = [await gym.member(), await gym.member(), await gym.member()];
  await gym.sell(regular, plan);
  await gym.sell(regular, plan, addDays(today, 30));
  await gym.age((await gym.sell(lapsed, day)).id, 1);
  const back = await gym.sell(refunded, plan);
  await gym.ok(gym.manager("POST", `/api/sales/${back.id}/refund`, { id: randomUUID(), method: "cash", reason: "Injured", lines: [{ lineId: back.lines[0]!.id, qty: 1000 }] }));
  await gym.ok(gym.desk("POST", "/api/checkins", { memberId: regular.id }));
  // 01:30 on Monday in Karachi is still Sunday in UTC.
  await gym.sql`insert into visits (member_id, branch_id, staff_id, at, same_until) select id, branch_id, (select id from staff where code = 'cashier'),
    '2026-05-31T20:30:00Z', '2026-05-31T20:40:00Z' from members where id = ${regular.id}`;

  const report = async (from: string, to: string, who = gym.manager, extra = ""): Promise<GymReport> => (await who("GET", `/api/gym-report?from=${from}&to=${to}${extra}`)).body;
  expect(await report(addDays(today, -1), today)).toMatchObject({ active: 1, joined: 2, renewed: 1, lapsed: 1, visits: 1,
    byPlan: [{ name: "Gold", sold: 3, total: 1_000_000 }, { name: "Day pass", sold: 1, total: 50_000 }] });
  expect(await report("2026-06-01", "2026-06-01")).toMatchObject({ visits: 1, busy: [{ weekday: 1, hour: 1, visits: 1 }] });
  expect(await report("2026-05-31", "2026-05-31")).toMatchObject({ visits: 0, busy: [] });

  const city = await gym.ok<{ id: string }>(gym.owner("POST", "/api/branches", { name: "City" }));
  const nothing = { active: 0, joined: 0, renewed: 0, visits: 0, byPlan: [] };
  expect(await report(today, today, gym.owner, `&branch=${city.id}`)).toMatchObject(nothing);
  expect(await report(today, today, gym.owner)).toMatchObject({ active: 1 });
  // A manager can't ask for another branch's.
  expect(await report(today, today, gym.manager, `&branch=${city.id}`)).toMatchObject({ active: 1 });
});
