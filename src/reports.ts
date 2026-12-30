import type { FastifyInstance } from "fastify";
import { dayRange, type Db, getSettings, inDays, visibleBranch } from "karobar-core/server";
import { z } from "zod";
import type { GymReport } from "./shared.ts";

export function reportRoutes(app: FastifyInstance, sql: Db): void {
  /** Members are counted in their own branch, money where it was taken, and visits where they were made. */
  app.get("/api/gym-report", { config: { permission: "reports.read" } }, async (req): Promise<GymReport> => {
    const { branch, ...range } = dayRange.extend({ branch: z.uuid().optional() }).parse(req.query);
    const at = visibleBranch(req.me, branch);
    const { timezone } = await getSettings(sql);
    const home = at ? sql`and m.branch_id = ${at}` : sql``;
    const memberships = sql`memberships s join members m on m.id = s.member_id join sales b on b.id = s.id`;
    const earlier = sql`exists (select from memberships e join sales eb on eb.id = e.id
      where e.member_id = s.member_id and e.cancelled_at is null and eb.number < b.number)`;
    const [[counts], byPlan, busy] = await Promise.all([
      sql<Omit<GymReport, "byPlan" | "busy">[]>`select
        (select count(distinct s.member_id) from ${memberships} where ${range.to}::date between s.starts_on and s.ends_on
          and (s.cancelled_at is null or (s.cancelled_at at time zone ${timezone})::date > ${range.to}::date) ${home})::int as active,
        (select count(*) from ${memberships} where s.cancelled_at is null and ${inDays(sql, range, timezone, "b.at")} and not ${earlier} ${home})::int as joined,
        (select count(*) from ${memberships} where s.cancelled_at is null and ${inDays(sql, range, timezone, "b.at")} and ${earlier} ${home})::int as renewed,
        (select count(*) from ${memberships} where s.cancelled_at is null and s.ends_on between ${range.from}::date and ${range.to}::date and s.ends_on < shop_today()
          and not exists (select from memberships n where n.member_id = s.member_id and n.cancelled_at is null and n.starts_on > s.ends_on) ${home})::int as lapsed,
        (select count(*) from visits where ${inDays(sql, range, timezone)} ${at ? sql`and branch_id = ${at}` : sql``})::int as visits`,
      sql<GymReport["byPlan"]>`select p.name, count(*) filter (where b.refund_of is null)::int as sold, sum(b.total)::bigint as total
        from sales b join memberships s on s.id = coalesce(b.refund_of, b.id) join plans p on p.id = s.plan_id
        where ${inDays(sql, range, timezone, "b.at")} ${at ? sql`and b.branch_id = ${at}` : sql``} group by p.id, p.name order by total desc, p.name`,
      sql<GymReport["busy"]>`select extract(isodow from at at time zone ${timezone})::int as weekday, extract(hour from at at time zone ${timezone})::int as hour, count(*)::int as visits
        from visits where ${inDays(sql, range, timezone)} ${at ? sql`and branch_id = ${at}` : sql``} group by 1, 2 order by 1, 2`,
    ]);
    return { ...counts!, byPlan: [...byPlan], busy: [...busy] };
  });
}
