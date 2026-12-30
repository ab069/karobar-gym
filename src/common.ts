import { can, type Me } from "karobar-core/shared";
import { type Db, notFound, type Tx, visibleBranch } from "karobar-core/server";
import { z } from "zod";
import type { Membership } from "./shared.ts";

export const text = (max: number) => z.string().trim().max(max);
export const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Enter a time like 06:30");
/** Trainers get no phone numbers, balances or prices. */
export const seesMoney = (me: Me) => can(me, "customers.read");
export const withoutMoney = (m: Membership): Membership => {
  const { price: _, saleNumber: _number, soldAt: _at, feeKept: _fee, ...rest } = m;
  return rest;
};

/** The day and time in the shop now. */
export async function shopNow(sql: Db | Tx): Promise<{ day: string; time: string }> {
  const [now] = await sql<{ day: string; time: string }[]>`
    select shop_today()::text as day, to_char(now() at time zone timezone, 'HH24:MI') as time from settings`;
  return now!;
}

/** Members this person may look after: their branch's own, and visitors whose plan covers every branch. */
export const inReach = (sql: Db | Tx, me: Me) => {
  const at = visibleBranch(me);
  return at ? sql`and (m.branch_id = ${at} or exists (select from memberships s where s.member_id = m.id
    and s.every_branch and s.cancelled_at is null and s.ends_on >= shop_today()))` : sql``;
};

export interface LockedMember { id: string; number: number; name: string; branchId: string }
/** The customer's row, because the core's sales and refunds hold that one too. One lock for all, taken before any booking, so nobody waits in a circle. */
export const holdMember = (tx: Tx, id: string) => tx`select 1 from customers where id = ${id} for no key update`;
/** Holds a member still, so two desks can't sell, pause or let them in at the same moment. */
export async function lockMember(tx: Tx, me: Me, id: string): Promise<LockedMember> {
  await holdMember(tx, id);
  // Read after the lock, because what was true before it may have changed while waiting.
  const [member] = await tx<LockedMember[]>`select m.id, m.number, c.name, m.branch_id
    from members m join customers c on c.id = m.id where m.id = ${id} and c.active ${inReach(tx, me)}`;
  if (!member) throw notFound("Member");
  return member;
}

export async function membershipsOf(sql: Db | Tx, memberIds: string[]): Promise<Map<string, Membership[]>> {
  const rows = await sql<(Membership & { memberId: string })[]>`
    select s.id, s.member_id, s.plan_id, s.plan_name, s.starts_on::text, s.ends_on::text, s.visit_limit, s.freeze_days, s.every_branch,
      to_char(s.from_time, 'HH24:MI') as from_time, to_char(s.to_time, 'HH24:MI') as to_time, s.cancelled_at, s.cancel_reason,
      s.price, b.number as sale_number, b.at as sold_at, v.visits, v.last_visit_on::text,
      exists (select from sale_lines l where l.sale_id = s.id and l.position = 1
        and not exists (select from sale_lines r where r.refund_of_line = l.id)) as fee_kept,
      coalesce((select json_agg(json_build_object('id', f.id, 'startsOn', f.starts_on, 'endsOn', f.ends_on, 'reason', f.reason) order by f.starts_on)
        from freezes f where f.membership_id = s.id), '[]') as freezes
    from memberships s join sales b on b.id = s.id cross join settings,
      lateral (select count(*)::int as visits, max((at at time zone timezone)::date) as last_visit_on from visits where membership_id = s.id) v
    where s.member_id = any(${memberIds}::uuid[]) order by s.starts_on, s.id`;
  const all = new Map<string, Membership[]>(memberIds.map((id) => [id, []]));
  for (const { memberId, ...membership } of rows) all.get(memberId)!.push(membership);
  return all;
}

/** Frees the places a member had booked on days they can no longer come. */
export const dropBookings = (tx: Tx, memberId: string, from: string, to: string) => tx`update bookings set cancelled_at = now()
  where member_id = ${memberId} and held_on between greatest(${from}::date, shop_today()) and ${to}::date and cancelled_at is null and came_at is null`;

/** Whether a saved row is what this request asked for, so a retry can be answered with it. */
export const isSame = (saved: object, asked: object) =>
  Object.entries(asked).every(([key, value]) => (saved as Record<string, unknown>)[key] === value);
