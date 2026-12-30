import { randomUUID } from "node:crypto";
import type { Sale } from "karobar-core/shared";
import { openShop, type Call } from "karobar-core/testing";
import { product } from "../src/product.ts";
import type { Member, Membership, Plan } from "../src/shared.ts";

/** A gym with one person in each role, open drawers, and quick ways to set a test up through the real routes. */
export async function openGym() {
  const shop = await openShop(product);
  const [owner, manager, desk, trainer] = await Promise.all(["owner", "manager", "cashier", "trainer"].map(shop.as)) as [Call, Call, Call, Call];
  for (const who of [desk, manager]) await who("POST", "/api/shift/open", { openingFloat: 0 });
  const ok = async <T>(answer: ReturnType<Call>): Promise<T> => {
    const { status, body } = await answer;
    if (status >= 300) throw new Error(`${status} ${JSON.stringify(body)}`);
    return body as T;
  };
  const today = async () => (await shop.sql<{ day: string }[]>`select shop_today()::text as day`)[0]!.day;
  const plan = (over: Partial<Plan> = {}) => ok<Plan>(manager("POST", "/api/plans", {
    id: randomUUID(), name: `Monthly ${randomUUID().slice(0, 6)}`, price: 500_000, joiningFee: 0, taxRate: 0, days: 30, months: null,
    fromTime: null, toTime: null, visitLimit: null, freezeDays: 7, everyBranch: false, ...over }));
  const member = (over: object = {}) => ok<Member>(desk("POST", "/api/members", { id: randomUUID(), name: "Hamza Tariq", phone: "0300-5550142", ...over }));
  /** The body that pays cash for a plan. */
  const order = (what: Plan, startsOn: string, total = what.price, over: object = {}) => ({
    id: randomUUID(), planId: what.id, startsOn, discount: 0, expectedTotal: total, payments: total > 0 ? [{ method: "cash", tendered: total }] : [], ...over });
  const sell = async (to: { id: string }, what: Plan, startsOn?: string, over: object = {}) =>
    ok<Sale>(desk("POST", `/api/members/${to.id}/memberships`, order(what, startsOn ?? await today(), what.price, over)));
  const read = (id: string, who = desk) => ok<Member>(who("GET", `/api/members/${id}`));
  const membership = async (id: string): Promise<Membership> => {
    const [row] = await shop.sql<{ memberId: string }[]>`select member_id from memberships where id = ${id}`;
    return (await read(row!.memberId, owner)).memberships.find((m) => m.id === id)!;
  };
  /** As if a membership had been bought some days earlier than it was. */
  const age = (id: string, days: number) => shop.sql`update memberships set starts_on = starts_on - ${days}::int, ends_on = ends_on - ${days}::int where id = ${id}`;
  /** Moves someone to another branch. The owner stays where they are. */
  const post = async (code: string, branchId: string) => {
    const staff = await ok<{ id: string; code: string }[]>(owner("GET", "/api/staff"));
    await ok(owner("PATCH", `/api/staff/${staff.find((s) => s.code === code)!.id}`, { branchId }));
    return shop.as(code);
  };
  const timezone = async (zone: string) => {
    const settings = await ok<object>(owner("GET", "/api/settings"));
    await ok(owner("PUT", "/api/settings", { ...settings, timezone: zone }));
  };
  return { shop, sql: shop.sql, owner, manager, desk, trainer, ok, today, plan, member, order, sell, read, membership, age, post, timezone, close: shop.close };
}
export type Gym = Awaited<ReturnType<typeof openGym>>;
