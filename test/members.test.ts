import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addDays } from "../src/shared.ts";
import { type Gym, openGym } from "./gym.ts";

let gym: Gym;
let today: string;
beforeAll(async () => { gym = await openGym(); today = await gym.today(); });
afterAll(() => gym.close());
const names = async (query: string, who = gym.desk) => (await who("GET", `/api/members?${query}`)).body.map((m: { name: string }) => m.name);

describe("members", () => {
  it("are found by number, name or phone, however the phone was typed", async () => {
    const member = await gym.member({ name: "Mehwish Anwar", phone: "0321-555 0177", birthDate: "1996-02-29", sex: "female", emergencyName: "Asad", emergencyPhone: "0300 5550100" });
    expect(member).toMatchObject({ joinedOn: today, birthDate: "1996-02-29", status: "none", balance: 0, branchName: "Main" });
    for (const q of [String(member.number), "mehwish", "03215550177", "%2B923215550177", "0321-555", "5550177"]) expect([q, await names(`q=${q}`)]).toEqual([q, ["Mehwish Anwar"]]);
    expect(await names("q=%25")).toEqual([]);
  });

  it("are saved once when the answer got lost", async () => {
    const body = { id: randomUUID(), name: "Danish", phone: "0300 5550111" };
    const tries = await Promise.all([1, 2].map(() => gym.desk("POST", "/api/members", body)));
    expect(tries.map((t) => t.status)).toEqual([201, 201]);
    expect(tries[0]!.body.number).toBe(tries[1]!.body.number);
    expect((await gym.desk("POST", "/api/members", { ...body, name: "Daniyal" })).body.code).toBe("already_saved");
  });

  it("can be made from a customer the shop already has, keeping their account", async () => {
    const id = randomUUID();
    await gym.ok(gym.desk("POST", "/api/customers", { id, name: "Waleed", phone: "0300 5550122" }));
    await gym.ok(gym.desk("POST", `/api/customers/${id}/payments`, { id: randomUUID(), method: "cash", amount: 100_000 }));
    expect((await gym.desk("POST", "/api/members", { id, name: "Someone else" })).body.code).toBe("already_saved");
    expect((await gym.desk("GET", "/api/members/others")).body).toMatchObject([{ id, name: "Waleed", balance: -100_000 }]);
    const { body } = await gym.desk("POST", "/api/members", { id, name: "Waleed Khalid", phone: "0300 5550122", existing: true });
    expect(body).toMatchObject({ id, name: "Waleed Khalid", balance: -100_000 });
    expect((await gym.desk("GET", "/api/members/others")).body).toEqual([]);
    expect((await gym.desk("POST", "/api/members", { id: randomUUID(), name: "Nobody", existing: true })).status).toBe(404);
  });

  it("log what changed about them, and refuse a birth date that can't be", async () => {
    const { id } = await gym.member();
    await gym.ok(gym.desk("PATCH", `/api/members/${id}`, { name: "Hamza T.", emergencyPhone: "0300 5550199", sex: "" }));
    expect(await gym.read(id)).toMatchObject({ name: "Hamza T.", emergencyPhone: "0300 5550199" });
    const [log] = await gym.sql`select detail from audit_log where action = 'member.update' and entity_id = ${id}`;
    expect(log!.detail).toEqual({ from: { name: "Hamza Tariq", emergencyPhone: "" }, to: { name: "Hamza T.", emergencyPhone: "0300 5550199" } });
    for (const birthDate of [addDays(today, 1), "1850-01-01", "2027-02-30"]) expect((await gym.desk("PATCH", `/api/members/${id}`, { birthDate })).status).toBeGreaterThanOrEqual(400);
  });

  it("are listed as active, ending soon and lapsed", async () => {
    const plan = await gym.plan();
    const [fresh, ending, renewed, lapsed, cancelled] = [await gym.member({ name: "L Fresh" }), await gym.member({ name: "L Ending" }), await gym.member({ name: "L Renewed" }), await gym.member({ name: "L Lapsed" }), await gym.member({ name: "L Cancelled" })];
    await gym.sell(fresh, plan);
    await gym.sell(ending, plan, addDays(today, -22)); // seven days left
    await gym.sell(renewed, plan, addDays(today, -28));
    await gym.sell(renewed, plan, addDays(today, 2));
    await gym.age((await gym.sell(lapsed, plan)).id, 30);
    await gym.ok(gym.manager("POST", `/api/memberships/${(await gym.sell(cancelled, plan)).id}/cancel`, { reason: "Refunded" }));
    expect(await names("q=L &show=active")).toEqual(["L Ending", "L Fresh", "L Renewed"]);
    expect(await names("show=soon")).toEqual(["L Ending"]);
    expect(await names("show=lapsed")).toEqual(["L Lapsed"]);
  });
});

describe("removing a member", () => {
  it("waits until their membership is over, and can be undone by a manager", async () => {
    const member = await gym.member({ name: "Removed Rabia" });
    const { id } = await gym.sell(member, await gym.plan());
    const set = (active: boolean, who = gym.manager) => who("PATCH", `/api/customers/${member.id}`, { active });
    expect(await set(false)).toMatchObject({ status: 409, body: { message: "This member has a membership that has not ended. Cancel it before you remove them." } });
    await gym.ok(gym.manager("POST", `/api/memberships/${id}/cancel`, { reason: "Moved" }));
    expect((await set(false)).status).toBe(200);
    expect(await names("q=Rabia")).toEqual([]);
    expect((await gym.desk("GET", "/api/members?show=removed")).status).toBe(403);
    expect(await names(`show=removed&q=${member.number}`, gym.manager)).toEqual(["Removed Rabia"]);
    expect((await set(true)).status).toBe(200);
    expect(await names("q=Rabia")).toEqual(["Removed Rabia"]);
    expect(await names("show=removed", gym.manager)).toEqual([]);
  });
});

describe("another branch", () => {
  it("can't reach a member through the core's customer pages either, but shares people who only shop", async () => {
    const [member, visitor] = [await gym.member({ name: "Reach Local" }), await gym.member({ name: "Reach Visitor" })];
    await gym.sell(visitor, await gym.plan({ everyBranch: true }));
    const shopper = randomUUID();
    await gym.ok(gym.desk("POST", "/api/customers", { id: shopper, name: "Reach Shopper", phone: "0300 5550133" }));
    const item = await gym.ok<{ id: string }>(gym.owner("POST", "/api/items", { name: "Water", alias: "", price: 5_000, category: "Drinks", barcode: null, unit: "pc", cost: 0, taxRate: 0, reorderLevel: 0, stock: 0 }));
    const city = await gym.ok<{ id: string }>(gym.owner("POST", "/api/branches", { name: "Reach City" }));
    const far = await gym.post("cashier2", city.id);
    await gym.ok(far("POST", "/api/shift/open", { openingFloat: 0 }));
    const tries = async (id: string) => [
      (await far("GET", `/api/customers/${id}`)).status,
      (await far("PATCH", `/api/customers/${id}`, { note: "x" })).status,
      (await far("POST", `/api/customers/${id}/payments`, { id: randomUUID(), method: "cash", amount: 1_000 })).status,
      (await far("POST", "/api/sales", { id: randomUUID(), customerId: id, expectedTotal: 5_000, payments: [{ method: "cash", tendered: 5_000 }], lines: [{ itemId: item.id, qty: 1000 }] })).status,
    ];
    const found = async (who: Gym["desk"]) => (await who("GET", "/api/customers?q=Reach")).body.map((c: { name: string }) => c.name);
    expect(await found(far)).toEqual(["Reach Shopper", "Reach Visitor"]);
    expect(await found(gym.desk)).toEqual(["Reach Local", "Reach Shopper", "Reach Visitor"]);
    expect(await found(gym.owner)).toHaveLength(3);
    expect(await tries(member.id)).toEqual([404, 404, 404, 404]);
    for (const id of [visitor.id, shopper]) expect(await tries(id)).toEqual([200, 200, 201, 201]);
  });
});

describe("customers who are not members", () => {
  it("are searched on the server, so the hundredth is not the last that can be found", async () => {
    await gym.sql`insert into customers (id, name, phone) select gen_random_uuid(), 'Shopper ' || lpad(n::text, 3, '0'), '0300 555' || lpad(n::text, 4, '0') from generate_series(1, 105) n`;
    const others = async (q: string) => (await gym.desk("GET", `/api/members/others?q=${q}`)).body.map((c: { name: string }) => c.name);
    expect(await others("")).toHaveLength(100);
    expect(await others("shopper 105")).toEqual(["Shopper 105"]);
    expect(await others("03005550104")).toEqual(["Shopper 104"]);
  });
});

describe("what each role may see", () => {
  it("keeps both health notes when two people write one at the same time", async () => {
    const { id } = await gym.member();
    const write = (who: Gym["desk"], healthNote: string, was: string) => who("PUT", `/api/members/${id}/health`, { healthNote, was });
    const tries = await Promise.all([write(gym.trainer, "Asthma", ""), write(gym.manager, "Bad knee", "")]);
    expect(tries.map((r) => r.status).toSorted()).toEqual([200, 409]);
    const { healthNote } = await gym.read(id, gym.trainer);
    expect(["Asthma", "Bad knee"]).toContain(healthNote);
    // The same note sent again, because its answer got lost, is no conflict and no second entry.
    expect((await write(gym.trainer, healthNote!, "")).status).toBe(200);
    expect((await write(gym.manager, "Asthma. Bad knee", healthNote!)).status).toBe(200);
    expect(await gym.sql`select 1 from audit_log where action = 'member.health' and entity_id = ${id}`).toHaveLength(2);
  });

  it("shows a trainer the health note and emergency contact, but no phone, address or money", async () => {
    const member = await gym.member({ name: "Private Person", address: "Model Town", emergencyName: "Asad", emergencyPhone: "0300 5550100" });
    await gym.sell(member, await gym.plan());
    await gym.ok(gym.trainer("PUT", `/api/members/${member.id}/health`, { healthNote: "Bad left knee, no jumping", was: "" }));

    const seen = await gym.read(member.id, gym.trainer);
    expect(seen).toMatchObject({ healthNote: "Bad left knee, no jumping", emergencyPhone: "0300 5550100", status: "ok" });
    const [row] = (await gym.trainer("GET", "/api/members?q=Private")).body;
    for (const hidden of ["phone", "address", "balance"]) { expect(seen).not.toHaveProperty(hidden); expect(row).not.toHaveProperty(hidden); }
    for (const hidden of ["price", "saleNumber", "soldAt"]) {
      for (const m of [seen.memberships[0], seen.membership, row.membership]) expect(m).not.toHaveProperty(hidden);
    }
    // Nor can they find out by searching for it.
    expect((await gym.trainer("GET", "/api/members?q=5550142")).body).toEqual([]);

    const atDesk = await gym.read(member.id);
    expect(atDesk).toMatchObject({ phone: "0300-5550142", balance: 0 });
    // Not even that there is one.
    expect(JSON.stringify(atDesk)).not.toMatch(/health|knee/i);
    expect(JSON.stringify((await gym.desk("POST", "/api/checkins", { memberId: member.id })).body)).not.toMatch(/health|knee/i);
    expect((await gym.read(member.id, gym.manager)).healthNote).toBe("Bad left knee, no jumping");
    const log = await gym.sql`select detail from audit_log where action = 'member.health' and entity_id = ${member.id}`;
    expect(log.map((l) => l.detail)).toEqual([{ name: "Private Person" }]);
  });

  it("keeps measurements between a member and their trainer", async () => {
    const { id } = await gym.member();
    const url = `/api/members/${id}/measurements`;
    const first = { id: randomUUID(), takenOn: addDays(today, -30), weight: 82_500, waist: 96_000 };
    for (let i = 0; i < 2; i++) expect((await gym.trainer("POST", url, first)).body).toHaveLength(1);
    expect((await gym.trainer("POST", url, { ...first, weight: 1_000 })).body.code).toBe("already_saved");
    const second = { id: randomUUID(), takenOn: today, weight: 79_000 };
    const { body: rows } = await gym.trainer("POST", url, second);
    expect(rows).toMatchObject([{ weight: 82_500, waist: 96_000, hips: null, staffName: "trainer" }, { weight: 79_000, waist: null }]);
    expect((await gym.trainer("POST", url, { id: randomUUID(), takenOn: today })).body.message).toBe("Enter at least one measurement");
    expect((await gym.trainer("POST", url, { ...second, id: randomUUID(), takenOn: addDays(today, 1) })).body.code).toBe("bad_date");
    for (const who of [gym.desk, gym.manager]) expect((await who("GET", url)).status).toBe(403);
    expect((await gym.owner("GET", url)).body).toHaveLength(2);
    await gym.ok(gym.trainer("DELETE", `/api/measurements/${second.id}`));
    expect((await gym.trainer("GET", url)).body).toHaveLength(1);
    const [log] = await gym.sql`select detail from audit_log where action = 'measurement.remove' and entity_id = ${id}`;
    expect(log!.detail).toEqual({ name: "Hamza Tariq", takenOn: today });
  });
});
