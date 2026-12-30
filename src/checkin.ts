import type { FastifyInstance } from "fastify";
import type { Me } from "karobar-core/shared";
import { AppError, audit, type Db, getSettings, idParam, inDays } from "karobar-core/server";
import { z } from "zod";
import { lockMember, membershipsOf, shopNow } from "./common.ts";
import { type CheckIn, SAME_VISIT_MINUTES, type Standing, standing, type Visit } from "./shared.ts";

/** For the activity log, where the reason has to be readable years later. */
const because = ({ status, on, membership }: Standing): string => ({
  ok: "", none: "No membership", expired: `Membership ended ${on}`, upcoming: `Membership starts ${on}`, paused: `Paused until ${on}`,
  other_branch: "Plan is for another branch", used_up: "All visits used", hours: `Plan is for ${membership?.fromTime}–${membership?.toTime}`,
})[status];

export function checkInRoutes(app: FastifyInstance, sql: Db): void {
  /** Decides whether a member may come in, and if so records the visit. `anyway` is a manager saying yes to a no. */
  const arrive = (me: Me, memberId: string, anyway: boolean): Promise<CheckIn> => sql.begin(async (tx) => {
    const member = await lockMember(tx, me, memberId);
    const now = await shopNow(tx);
    const look = async () => standing((await membershipsOf(tx, [memberId])).get(memberId)!, member.branchId, { ...now, branchId: me.branchId });
    const before = await look();
    const [recent] = await tx`select 1 from visits where member_id = ${memberId} and same_until > now()`;
    const letIn = !recent && before.status !== "ok";
    const entering = !recent && (before.status === "ok" || anyway);
    if (entering) {
      const membershipId = before.membership && before.status !== "expired" && before.status !== "upcoming" ? before.membership.id : null;
      await tx`insert into visits (member_id, branch_id, membership_id, staff_id, let_in, same_until)
        values (${memberId}, ${me.branchId}, ${membershipId}, ${me.id}, ${letIn}, now() + ${SAME_VISIT_MINUTES}::int * interval '1 minute')`;
      if (letIn) await audit(tx, me.id, "visit.override", memberId, { name: member.name, number: member.number, reason: because(before) });
    }
    const [{ balance } = { balance: 0 }] = await tx<{ balance: number }[]>`select customer_balance(${memberId}) as balance`;
    // Looked up again, so the visits left include this one. The answer stays the one the visit was decided on.
    const after = await look();
    return { ...after, status: before.status, member: { id: member.id, number: member.number, name: member.name, balance }, in: entering || !!recent, again: !!recent };
  });

  app.post("/api/checkins", { config: { permission: "visits.write" } }, async (req) => {
    const body = z.union([z.object({ number: z.int().min(1).max(999_999_999) }), z.object({ memberId: z.uuid() })]).parse(req.body);
    if ("memberId" in body) return arrive(req.me, body.memberId, false);
    const [member] = await sql<{ id: string }[]>`select id from members where number = ${body.number}`;
    if (!member) throw new AppError(404, "not_found", "No member here has that number");
    return arrive(req.me, member.id, false).catch((e: unknown) => {
      // Another branch's member. Saying so would tell anyone which numbers are in use.
      throw e instanceof AppError && e.status === 404 ? new AppError(404, "not_found", "No member here has that number") : e;
    });
  });

  app.post("/api/members/:id/let-in", { config: { permission: "visits.override" } }, async (req) =>
    arrive(req.me, idParam.parse(req.params).id, true));

  /** Who came to this branch today, newest first. */
  app.get("/api/visits", { config: { permission: "visits.write" } }, async (req) => {
    const { timezone } = await getSettings(sql);
    const { day } = await shopNow(sql);
    return sql<Visit[]>`select v.id, v.at, v.member_id, m.number, c.name, v.let_in, f.name as staff_name
      from visits v join members m on m.id = v.member_id join customers c on c.id = m.id join staff f on f.id = v.staff_id
      where v.branch_id = ${req.me.branchId} and ${inDays(sql, { from: day, to: day }, timezone, "v.at")} order by v.at desc limit 1000`;
  });
}
