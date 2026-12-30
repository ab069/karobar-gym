import { serveForBrowser } from "karobar-core/testing";
import { z } from "zod";
import { product } from "../src/product.ts";

/** Only here, never in the product: makes time pass, which no real route can do. */
const withPast: typeof product = {
  ...product,
  routes: (app, sql) => {
    product.routes!(app, sql);
    app.post("/api/test/past", { config: { permission: "settings.write" } }, async (req) => {
      const { memberId, days, visits } = z.object({ memberId: z.uuid(), days: z.int().default(0), visits: z.array(z.object({ daysAgo: z.int(), time: z.string() })).default([]) }).parse(req.body);
      if (days) await sql`update memberships set starts_on = starts_on - ${days}::int, ends_on = ends_on - ${days}::int where member_id = ${memberId}`;
      for (const { daysAgo, time } of visits) {
        await sql`insert into visits (member_id, branch_id, membership_id, staff_id, at, same_until)
          select m.id, m.branch_id, (select id from memberships where member_id = m.id order by starts_on limit 1), ${req.me.id}, t, t + interval '10 minutes'
          from members m, settings, lateral (select (shop_today() - ${daysAgo}::int + ${time}::time) at time zone timezone as t) x where m.id = ${memberId}`;
      }
      return { ok: true };
    });
  },
};

export default () => serveForBrowser(withPast, { code: "owner", name: "Ayesha" }, 4360);
