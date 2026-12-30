import type { FastifyInstance } from "fastify";
import { can, type Me, QTY } from "karobar-core/shared";
import { alreadySaved, AppError, audit, billInput, charge, type Db, idParam, money, notFound, type OnSale, type Tx } from "karobar-core/server";
import { z } from "zod";
import { clock, dropBookings, holdMember, isSame, lockMember, membershipsOf, shopNow, text } from "./common.ts";
import { addDays, daysBetween, freeFrom, lastDay, live, type Membership, owesJoiningFee, pausedDays, type Plan, planBill, standing, usedUp } from "./shared.ts";

const planColumns = (sql: Db | Tx) => sql`id, name, price, joining_fee, tax_rate, days, months, to_char(from_time, 'HH24:MI') as from_time,
  to_char(to_time, 'HH24:MI') as to_time, visit_limit, freeze_days, every_branch, active`;
const planFields = {
  name: text(80).min(1), price: money, joiningFee: money, taxRate: z.int().min(0).max(100_000),
  days: z.int().min(1).max(1000).nullable(), months: z.int().min(1).max(36).nullable(),
  fromTime: clock.nullable(), toTime: clock.nullable(), visitLimit: z.int().min(1).max(1000).nullable(),
  freezeDays: z.int().min(0).max(365), everyBranch: z.boolean(),
};
type PlanFields = z.infer<z.ZodObject<typeof planFields>>;
const checkPlan = (p: PlanFields) => {
  if ((p.days === null) === (p.months === null)) throw new AppError(422, "bad_length", "Give the length in days or in months");
  if ((p.fromTime === null) !== (p.toTime === null) || (p.fromTime !== null && p.fromTime === p.toTime)) {
    throw new AppError(422, "bad_hours", "Give both hours, and make them different");
  }
};

/** Finds a membership and holds its member still. */
async function lockMembership(tx: Tx, me: Me, id: string) {
  const [row] = await tx<{ memberId: string }[]>`select member_id from memberships where id = ${id}`;
  if (!row) throw notFound("Membership");
  const member = await lockMember(tx, me, row.memberId);
  const all = (await membershipsOf(tx, [member.id])).get(member.id)!;
  const membership = all.find((m) => m.id === id)!;
  const { day } = await shopNow(tx);
  return { member, all, membership, day };
}
const stillRunning = (m: Membership, day: string) => {
  if (m.cancelledAt) throw new AppError(409, "cancelled", "This membership was already cancelled");
  if (m.endsOn < day) throw new AppError(409, "ended", "This membership has already ended");
};

/** A refund that gives back the whole plan also ends it. Otherwise a friend could have the money and the membership. */
export const endRefunded: OnSale = async (tx, sale, { me }) => {
  if (!sale.refundOf) return;
  const [bought] = await tx<{ memberId: string }[]>`select member_id from memberships where id = ${sale.refundOf}`;
  if (!bought) return;
  if (sale.lines.some((l) => l.qty !== -QTY)) throw new AppError(409, "whole_plan", "A plan or a joining fee can only be refunded whole. Enter 1, or leave it empty.");
  // Before anything is read, so a class being booked right now is seen and freed too.
  await holdMember(tx, bought.memberId);
  const [ended] = await tx<{ id: string; memberId: string; planName: string; startsOn: string; endsOn: string }[]>`
    update memberships s set cancelled_at = now(), cancel_reason = ${sale.reason}
    where s.id = ${sale.refundOf} and s.cancelled_at is null and s.ends_on >= shop_today()
      and exists (select from sale_lines l join sale_lines r on r.refund_of_line = l.id where l.sale_id = s.id and l.position = 0)
    returning s.id, s.member_id, s.plan_name, s.starts_on::text, s.ends_on::text`;
  if (!ended) return;
  await dropBookings(tx, ended.memberId, ended.startsOn, ended.endsOn);
  await audit(tx, me.id, "membership.cancel", ended.id, { name: sale.customerName, plan: ended.planName, reason: sale.reason });
};

export function membershipRoutes(app: FastifyInstance, sql: Db): void {
  // ---- Plans

  app.get("/api/plans", { config: { permission: "memberships.write" } }, async (req) => {
    const { all } = z.object({ all: z.literal("1").optional() }).parse(req.query);
    return sql<Plan[]>`select ${planColumns(sql)} from plans ${all ? sql`` : sql`where active`} order by active desc, coalesce(days, months * 30), name`;
  });

  app.post("/api/plans", { config: { permission: "plans.write" } }, async (req, reply) => {
    const body = z.object({ id: z.uuid(), ...planFields }).parse(req.body);
    checkPlan(body);
    const plan = await sql.begin(async (tx) => {
      const [created] = await tx`insert into plans ${tx(body)} on conflict (id) do nothing returning id`;
      const [saved] = await tx<Plan[]>`select ${planColumns(tx)} from plans where id = ${body.id}`;
      if (created) await audit(tx, req.me.id, "plan.create", body.id, body);
      else if (!isSame(saved!, body)) throw alreadySaved();
      return saved;
    });
    return reply.code(201).send(plan);
  });

  app.patch("/api/plans/:id", { config: { permission: "plans.write" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const body = z.object({ ...planFields, active: z.boolean() }).partial()
      .refine((b) => Object.keys(b).length > 0, "Nothing to change").parse(req.body);
    return sql.begin(async (tx) => {
      const [before] = await tx<Plan[]>`select ${planColumns(tx)} from plans where id = ${id} for update`;
      if (!before) throw notFound("Plan");
      checkPlan({ ...before, ...body });
      const [after] = await tx<Plan[]>`update plans set ${tx(body)} where id = ${id} returning ${planColumns(tx)}`;
      const was = Object.fromEntries(Object.keys(body).map((k) => [k, before[k as keyof Plan]]));
      await audit(tx, req.me.id, "plan.update", id, { from: was, to: body });
      return after;
    });
  });

  // ---- Selling, pausing and cancelling

  app.post("/api/members/:id/memberships", { config: { permission: "memberships.write" } }, async (req, reply) => {
    const { id: memberId } = idParam.parse(req.params);
    const { planId, startsOn, ...bill } = z.object({ ...billInput, planId: z.uuid(), startsOn: z.iso.date() }).parse(req.body);
    const sale = await sql.begin(async (tx) => {
      const member = await lockMember(tx, req.me, memberId);
      const all = (await membershipsOf(tx, [memberId])).get(memberId)!;
      const again = all.some((m) => m.id === bill.id);
      const others = all.filter((m) => m.id !== bill.id);
      const [plan] = await tx<Plan[]>`select ${planColumns(tx)} from plans where id = ${planId}`;
      if (!plan) throw notFound("Plan");
      const endsOn = lastDay(startsOn, plan);
      if (!again) {
        if (!plan.active) throw new AppError(409, "plan_gone", "This plan is no longer sold. Choose another one.");
        if (!plan.everyBranch && member.branchId !== req.me.branchId) {
          throw new AppError(409, "wrong_branch", "This plan works only in the member's own branch. Sell one for every branch, or have a manager move the member here first.");
        }
        const { day } = await shopNow(tx);
        if (startsOn > addDays(day, 366) || endsOn < day) throw new AppError(422, "bad_date", "Choose a start date that leaves days to use, within a year from now");
        const free = freeFrom(others);
        if (free && startsOn < free) throw new AppError(409, "overlap", "This member already has a membership on those days. Check the new start date and try again.");
      }
      const { sale: made, isNew } = await charge(tx, req.me, {
        ...bill, customerId: memberId, lines: planBill(plan, owesJoiningFee(others)),
        settles: { member: memberId, plan: planId, startsOn }, note: `#${member.number}, ${startsOn} – ${endsOn}`,
      });
      if (isNew) {
        // Every visit is used, so the old one gives up the days that are left to the new one.
        const last = live(others).at(-1);
        if (last && usedUp(last) && last.endsOn >= startsOn) await tx`update memberships set ends_on = ${addDays(startsOn, -1)} where id = ${last.id}`;
        await tx`insert into memberships ${tx({
          id: made.id, memberId, planId, planName: plan.name, price: plan.price, fromTime: plan.fromTime, toTime: plan.toTime,
          visitLimit: plan.visitLimit, freezeDays: plan.freezeDays, everyBranch: plan.everyBranch, startsOn, endsOn,
        })}`;
      }
      return made;
    });
    return reply.code(201).send(sale);
  });

  /** Starts one that was paid for in advance today, when nothing is left of the one before it. */
  app.post("/api/memberships/:id/start", { config: { permission: "memberships.write" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    return sql.begin(async (tx) => {
      const { member, all, membership, day } = await lockMembership(tx, req.me, id);
      stillRunning(membership, day);
      // Pressed twice, or the answer got lost.
      if (membership.startsOn === day) return { id };
      const { next } = standing(all, member.branchId, { day, time: null, branchId: req.me.branchId });
      if (next?.id !== id || !next.canStart) throw new AppError(409, "not_free", "This membership can't start today, because another one still covers today");
      const by = daysBetween(day, membership.startsOn);
      await tx`update memberships set ends_on = ${addDays(day, -1)} where member_id = ${member.id} and cancelled_at is null and ${day}::date between starts_on and ends_on`;
      await tx`update memberships set starts_on = starts_on - ${by}::int, ends_on = ends_on - ${by}::int where id = ${id}`;
      await dropBookings(tx, member.id, addDays(membership.endsOn, 1 - by), membership.endsOn);
      await audit(tx, req.me.id, "membership.start", id, { name: member.name, plan: membership.planName, movedFrom: membership.startsOn, startsOn: day });
      return { id };
    });
  });

  app.post("/api/memberships/:id/freeze", { config: { permission: "memberships.write" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const body = z.object({ id: z.uuid(), startsOn: z.iso.date(), days: z.int().min(1).max(365), reason: text(200).default("") }).parse(req.body);
    const pause = { startsOn: body.startsOn, endsOn: addDays(body.startsOn, body.days - 1), reason: body.reason };
    const saved = await sql.begin(async (tx) => {
      const { member, all, membership, day } = await lockMembership(tx, req.me, id);
      const again = membership.freezes.find((f) => f.id === body.id);
      if (again) {
        if (!isSame(again, pause)) throw alreadySaved();
        return again;
      }
      stillRunning(membership, day);
      if (membership.startsOn > day) throw new AppError(409, "not_started", "Only the membership in use now can be paused");
      if (pause.startsOn < day) throw new AppError(422, "days_gone", "A pause can't cover days that are already gone");
      if (pause.startsOn > membership.endsOn) throw new AppError(422, "after_end", "The pause has to start before the membership ends");
      if (membership.lastVisitOn && membership.lastVisitOn >= pause.startsOn) throw new AppError(409, "came_today", "They already came today, so the pause can start tomorrow");
      if (membership.freezes.some((f) => f.startsOn <= pause.endsOn && f.endsOn >= pause.startsOn)) {
        throw new AppError(409, "already_paused", "The membership is already paused on some of those days");
      }
      if (pausedDays(membership) + body.days > membership.freezeDays && !can(req.me, "memberships.manage")) {
        throw new AppError(403, "freeze_limit", "This is longer than the plan allows. A manager can allow it.");
      }
      await tx`insert into freezes ${tx({ id: body.id, membershipId: id, staffId: req.me.id, ...pause })}`;

      // The end moves by the paused days, and pushes along any renewal already bought that it now runs into.
      let end = addDays(membership.endsOn, body.days);
      const moves = [];
      for (const next of live(all).filter((m) => m.startsOn > membership.endsOn)) {
        const by = daysBetween(next.startsOn, end) + 1;
        if (by <= 0) break;
        moves.push({ id: next.id, by });
        end = addDays(next.endsOn, by);
      }
      // The last one first, so no two overlap on the way.
      for (const { id: later, by } of moves.toReversed()) await tx`update memberships set starts_on = starts_on + ${by}::int, ends_on = ends_on + ${by}::int where id = ${later}`;
      await tx`update memberships set ends_on = ends_on + ${body.days}::int where id = ${id}`;
      await dropBookings(tx, member.id, pause.startsOn, pause.endsOn);
      await audit(tx, req.me.id, "membership.pause", id, { name: member.name, plan: membership.planName, pausedFrom: pause.startsOn, pausedTo: pause.endsOn, reason: body.reason });
      return { id: body.id, ...pause };
    });
    return reply.code(201).send(saved);
  });

  /** Ends a membership now. Money is given back only by refunding its receipt, like any other sale. */
  app.post("/api/memberships/:id/cancel", { config: { permission: "memberships.manage" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { reason } = z.object({ reason: text(200).min(1, "Give a reason") }).parse(req.body);
    return sql.begin(async (tx) => {
      const { member, membership, day } = await lockMembership(tx, req.me, id);
      stillRunning(membership, day);
      await tx`update memberships set cancelled_at = now(), cancel_reason = ${reason} where id = ${id}`;
      await dropBookings(tx, member.id, membership.startsOn, membership.endsOn);
      await audit(tx, req.me.id, "membership.cancel", id, { name: member.name, plan: membership.planName, reason });
      return { id };
    });
  });
}
