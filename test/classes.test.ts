import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addDays, type GymClass, weekdayOf } from "../src/shared.ts";
import { type Gym, openGym } from "./gym.ts";

let gym: Gym;
let today: string;
let trainerId: string;
beforeAll(async () => {
  gym = await openGym();
  today = await gym.today();
  trainerId = (await gym.ok<{ id: string; name: string }[]>(gym.manager("GET", "/api/trainers")))[0]!.id;
});
afterAll(() => gym.close());

const fields = (over: object = {}) => ({ name: "Yoga", weekday: weekdayOf(today), startsAt: "18:00", minutes: 60, trainerId, room: "Studio", places: 2, ...over });
const add = (over: object = {}) => gym.ok<GymClass>(gym.manager("POST", "/api/classes", { id: randomUUID(), ...fields(over) }));
const book = (c: { id: string }, memberId: string, who = gym.desk, over: object = {}) => who("POST", `/api/classes/${c.id}/bookings`, { id: randomUUID(), memberId, day: today, ...over });
const roster = async (c: { id: string }, day = today, who = gym.trainer) => (await who("GET", `/api/classes/${c.id}/bookings?day=${day}`)).body;
const active = async (over: object = {}) => { const m = await gym.member(over); await gym.sell(m, await gym.plan()); return m; };

describe("classes", () => {
  it("fill the week, with the places taken on each day", async () => {
    const c = await add({ name: "Spin" });
    await gym.ok(book(c, (await active()).id));
    const week = async (from: string) => (await gym.trainer("GET", `/api/classes?from=${from}`)).body.filter((s: GymClass) => s.id === c.id);
    expect(await week(today)).toMatchObject([{ day: today, startsAt: "18:00", trainerName: "trainer", room: "Studio", places: 2, booked: 1 }]);
    expect(await week(addDays(today, 1))).toMatchObject([{ day: addDays(today, 7), booked: 0 }]);
  });

  it("never take more people than there are places, even when two desks book the last one", async () => {
    const c = await add({ places: 3 });
    const members = await Promise.all([1, 2, 3, 4, 5, 6].map(() => active()));
    const tries = await Promise.all(members.map((m, i) => book(c, m.id, [gym.desk, gym.manager, gym.trainer][i % 3])));
    expect(tries.filter((t) => t.status === 201)).toHaveLength(3);
    expect(tries.filter((t) => t.status !== 201).every((t) => t.body.code === "class_full")).toBe(true);
    const list = await roster(c);
    expect(list).toHaveLength(3);
    // Someone gives their place up, and it can be taken again.
    await gym.ok(gym.desk("POST", `/api/bookings/${list[1].id}/cancel`));
    const left = members.filter((m) => !list.some((b: { memberId: string }) => b.memberId === m.id));
    expect((await book(c, left[0]!.id)).status).toBe(201);
    expect((await book(c, left[1]!.id)).body.code).toBe("class_full");
    await expect(gym.sql`insert into bookings (id, class_id, held_on, member_id, place, staff_id) values (${randomUUID()}, ${c.id}, ${today}, ${left[1]!.id}, 1, ${trainerId})`)
      .rejects.toMatchObject({ code: "23505" });
  });

  it("book someone once, however often it is sent", async () => {
    const c = await add();
    const { id } = await active();
    const booking = { id: randomUUID() };
    const tries = await Promise.all([1, 2].map(() => book(c, id, gym.desk, booking)));
    expect(tries.map((t) => t.status)).toEqual([201, 201]);
    expect(await roster(c)).toHaveLength(1);
    expect((await book(c, id)).body.code).toBe("already_booked");
    expect((await book(c, (await active()).id, gym.desk, booking)).body.code).toBe("already_saved");
  });

  it("take only members whose membership covers that day and hour", async () => {
    const c = await add({ places: 10 });
    const later = { day: addDays(today, 7) };
    expect((await book(c, (await gym.member()).id)).body.code).toBe("no_membership");
    const morning = await gym.member();
    await gym.sell(morning, await gym.plan({ fromTime: "06:00", toTime: "11:00" }));
    expect((await book(c, morning.id)).body.code).toBe("no_membership");
    const short = await gym.member();
    await gym.sell(short, await gym.plan({ days: 7 }));
    expect((await book(c, short.id, gym.desk, later)).body.code).toBe("no_membership");
    expect((await book(c, short.id)).status).toBe(201);
    const { id } = await active();
    expect((await book(c, id, gym.desk, { day: addDays(today, 1) })).body.code).toBe("bad_date");
    expect((await book(c, id, gym.desk, { day: addDays(today, -7) })).body.code).toBe("bad_date");
    expect((await book(c, id, gym.desk, { day: addDays(today, 35) })).body.code).toBe("bad_date");
    expect((await book(c, id, gym.desk, later)).status).toBe(201);
  });

  it("free the place of someone who pauses or cancels", async () => {
    const c = await add();
    const member = await gym.member();
    const { id } = await gym.sell(member, await gym.plan({ freezeDays: 10 }));
    const [soon, after] = [addDays(today, 7), addDays(today, 14)];
    for (const day of [soon, after]) await gym.ok(book(c, member.id, gym.desk, { day }));
    await gym.ok(gym.desk("POST", `/api/memberships/${id}/freeze`, { id: randomUUID(), startsOn: addDays(today, 5), days: 5 }));
    expect([(await roster(c, soon)).length, (await roster(c, after)).length]).toEqual([0, 1]);
    await gym.ok(gym.manager("POST", `/api/memberships/${id}/cancel`, { reason: "Moved" }));
    expect(await roster(c, after)).toEqual([]);
  });

  it("mark who came, and show only those who train the health note", async () => {
    const c = await add();
    const member = await active({ name: "Areeba" });
    await gym.ok(gym.trainer("PUT", `/api/members/${member.id}/health`, { healthNote: "Asthma", was: "" }));
    const booking = await gym.ok<{ id: string }>(book(c, member.id));
    expect((await gym.trainer("PATCH", `/api/bookings/${booking.id}`, { came: true })).status).toBe(200);
    expect(await roster(c)).toMatchObject([{ name: "Areeba", healthNote: "Asthma", cameAt: expect.any(String) }]);
    expect((await roster(c, today, gym.desk))[0]).not.toHaveProperty("healthNote");
    expect((await gym.desk("POST", `/api/bookings/${booking.id}/cancel`)).body.code).toBe("class_over");
    await gym.ok(gym.trainer("PATCH", `/api/bookings/${booking.id}`, { came: false }));
    expect((await gym.desk("POST", `/api/bookings/${booking.id}/cancel`)).status).toBe(200);
    expect((await gym.trainer("PATCH", `/api/bookings/${booking.id}`, { came: true })).body.code).toBe("not_booked");
    const next = await gym.ok<{ id: string }>(book(c, member.id, gym.desk, { day: addDays(today, 7) }));
    expect((await gym.trainer("PATCH", `/api/bookings/${next.id}`, { came: true })).body.code).toBe("not_yet");
  });

  it("show no health notes on an old list, or of someone who left or moved", async () => {
    const c = await add();
    const members = [await active({ name: "A Stays" }), await active({ name: "B Left" }), await active({ name: "C Moved" })];
    await gym.sql`update classes set places = 10 where id = ${c.id}`;
    for (const m of members) {
      await gym.ok(gym.trainer("PUT", `/api/members/${m.id}/health`, { healthNote: "Asthma", was: "" }));
      const { id } = await gym.ok<{ id: string }>(book(c, m.id));
      await gym.ok(gym.trainer("PATCH", `/api/bookings/${id}`, { came: true }));
      await gym.sql`insert into bookings (id, class_id, held_on, member_id, place, staff_id) select gen_random_uuid(), class_id, held_on - 7, member_id, place, staff_id from bookings where id = ${id}`;
    }
    const notes = async (day: string) => (await roster(c, day)).map((b: { healthNote: string | null }) => b.healthNote);
    expect(await notes(today)).toEqual(["Asthma", "Asthma", "Asthma"]);
    const [, left, moved] = members;
    await gym.ok(gym.manager("POST", `/api/memberships/${(await gym.read(left!.id)).memberships[0]!.id}/cancel`, { reason: "Left" }));
    await gym.ok(gym.manager("PATCH", `/api/customers/${left!.id}`, { active: false }));
    const city = await gym.ok<{ id: string }>(gym.owner("POST", "/api/branches", { name: "Moved to" }));
    await gym.ok(gym.manager("PATCH", `/api/members/${moved!.id}`, { branchId: city.id }));
    expect(await notes(today)).toEqual(["Asthma", null, null]);
    expect(await notes(addDays(today, -7))).toEqual([null, null, null]);
  });

  it("count each day someone is booked as a visit still to come", async () => {
    const [c, second] = [await add({ places: 10 }), await add({ places: 10, startsAt: "20:00" })];
    const member = await gym.member();
    await gym.sell(member, await gym.plan({ visitLimit: 2 }));
    expect((await book(c, member.id)).status).toBe(201);
    // Two classes on one day are one visit.
    expect((await book(second, member.id)).status).toBe(201);
    const later = await gym.ok<{ id: string }>(book(c, member.id, gym.desk, { day: addDays(today, 7) }));
    expect((await book(c, member.id, gym.desk, { day: addDays(today, 14) })).body.code).toBe("no_membership");
    // Coming in uses today's place, not another one.
    await gym.ok(gym.desk("POST", "/api/checkins", { memberId: member.id }));
    expect((await book(c, member.id, gym.desk, { day: addDays(today, 14) })).body.code).toBe("no_membership");
    await gym.ok(gym.desk("POST", `/api/bookings/${later.id}/cancel`));
    expect((await book(c, member.id, gym.desk, { day: addDays(today, 14) })).status).toBe(201);
  });

  it.each(["cash", "account"])("free a place that was being booked while the plan was refunded to %s", async (method) => {
    const c = await add();
    const member = await gym.member();
    const sale = await gym.ok<{ id: string; lines: { id: string }[] }>(gym.manager("POST", `/api/members/${member.id}/memberships`,
      gym.order(await gym.plan(), today, 500_000, { payments: [{ method, tendered: 500_000 }] })));
    const waiting = async (n: number) => {
      for (let i = 0; i < 100; i++) {
        const [row] = await gym.sql<{ n: number }[]>`select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()`;
        if (row!.n >= n) return;
        await new Promise((go) => setTimeout(go, 20));
      }
      throw new Error("Nobody is waiting");
    };
    // Stops the booking after its checks and just before it is written, and lets the refund arrive then.
    const [booking, back] = await gym.sql.begin(async (tx) => {
      await tx`lock table bookings in share mode`;
      const first = book(c, member.id);
      await waiting(1);
      const second = gym.manager("POST", `/api/sales/${sale.id}/refund`, { id: randomUUID(), method, reason: "Injured", lines: [{ lineId: sale.lines[0]!.id, qty: 1000 }] });
      await waiting(2);
      return [() => first, () => second] as const;
    });
    expect([(await booking()).status, (await back()).status]).toEqual([201, 201]);
    expect(await roster(c)).toEqual([]);
    expect(await gym.read(member.id)).toMatchObject({ status: "none" });
  });

  it("change only what was sent, even after their trainer has left", async () => {
    const id = randomUUID();
    await gym.ok(gym.owner("POST", "/api/staff", { code: "sadia", name: "Sadia", role: "trainer", secret: "246810" }));
    const sadia = (await gym.ok<{ id: string; name: string }[]>(gym.manager("GET", "/api/trainers"))).find((x) => x.name === "Sadia")!.id;
    await gym.ok(gym.manager("POST", "/api/classes", { id, ...fields({ trainerId: sadia }) }));
    await gym.ok(gym.owner("PATCH", `/api/staff/${sadia}`, { active: false }));
    const change = (body: object) => gym.manager("PATCH", `/api/classes/${id}`, body);
    await gym.ok(change({ room: "Hall" }));
    expect((await change({ places: 6 })).body).toMatchObject({ room: "Hall", places: 6, trainerId: sadia, trainerName: "Sadia", name: "Yoga" });
    expect((await change({ trainerId })).status).toBe(200);
    expect((await change({ trainerId: sadia })).status).toBe(404);
  });

  it("can't move to an hour that someone booked may not use", async () => {
    const c = await add();
    const morning = await gym.member({ name: "Morning Maha" });
    await gym.sell(morning, await gym.plan({ fromTime: "17:00", toTime: "19:00" }));
    const booking = await gym.ok<{ id: string }>(book(c, morning.id));
    const change = (startsAt: string) => gym.manager("PATCH", `/api/classes/${c.id}`, { startsAt });
    expect((await change("20:00")).body).toMatchObject({ code: "class_booked", message: "Morning Maha: Their membership does not cover the new time. Take them off first." });
    expect((await change("17:30")).status).toBe(200);
    await gym.ok(gym.desk("POST", `/api/bookings/${booking.id}/cancel`));
    expect((await change("20:00")).status).toBe(200);
  });

  it("keep past weeks as they were when they are changed or closed", async () => {
    const c = await add({ name: "Yoga", places: 5 });
    await gym.sql`update classes set since = since - 10 where id = ${c.id}`;
    const on = async (from: string) => (await gym.trainer("GET", `/api/classes?from=${from}`)).body.filter((s: GymClass) => s.id === c.id);
    const [before, coming] = [addDays(today, -7), addDays(today, 7)];
    const change = (body: object) => gym.ok(gym.manager("PATCH", `/api/classes/${c.id}`, body));
    await change({ name: "Power yoga", startsAt: "19:30" });
    const tomorrow = weekdayOf(addDays(today, 1));
    await change({ weekday: tomorrow });
    expect(await on(before)).toMatchObject([{ day: before, name: "Yoga", startsAt: "18:00", places: 5 }]);
    expect(await on(coming)).toMatchObject([{ day: addDays(today, 8), name: "Power yoga", startsAt: "19:30" }]);
    // It had not begun yet.
    expect(await on(addDays(today, -21))).toEqual([]);
    await change({ active: false });
    expect(await on(before)).toMatchObject([{ name: "Yoga" }]);
    expect(await on(coming)).toEqual([]);
  });

  it("can't be moved, closed or shrunk under people already booked", async () => {
    const c = await add();
    for (const m of [await active(), await active()]) await gym.ok(book(c, m.id));
    const change = (over: object) => gym.manager("PATCH", `/api/classes/${c.id}`, { ...fields(), active: true, ...over });
    for (const over of [{ active: false }, { weekday: (weekdayOf(today) % 7) + 1 }, { places: 1 }]) expect((await change(over)).body.code).toBe("class_booked");
    expect((await change({ startsAt: "19:00", places: 5 })).body).toMatchObject({ startsAt: "19:00", places: 5 });
    for (const b of await roster(c)) await gym.ok(gym.desk("POST", `/api/bookings/${b.id}/cancel`));
    expect((await change({ active: false })).status).toBe(200);
    expect((await book(c, (await active()).id)).body.code).toBe("bad_date");
  });

  it("stay in their own branch", async () => {
    const c = await add();
    const booking = await gym.ok<{ id: string }>(book(c, (await active()).id));
    const city = await gym.ok<{ id: string }>(gym.owner("POST", "/api/branches", { name: "City" }));
    const far = await gym.post("cashier2", city.id);
    expect((await far("GET", `/api/classes?from=${today}`)).body).toEqual([]);
    expect((await far("GET", `/api/classes/${c.id}/bookings?day=${today}`)).status).toBe(404);
    expect((await book(c, (await active()).id, far)).status).toBe(404);
    expect((await far("PATCH", `/api/bookings/${booking.id}`, { came: true })).status).toBe(404);
    expect((await far("POST", `/api/bookings/${booking.id}/cancel`)).status).toBe(404);
    const [{ id: elsewhere } = { id: "" }] = await gym.sql<{ id: string }[]>`select id from staff where code = 'cashier2'`;
    expect((await gym.manager("POST", "/api/classes", { id: randomUUID(), ...fields({ trainerId: elsewhere }) })).status).toBe(404);
  });
});
