import { fileURLToPath } from "node:url";
import type { Product } from "karobar-core/server";
import { checkInRoutes } from "./checkin.ts";
import { classRoutes } from "./classes.ts";
import { inReach } from "./common.ts";
import { memberRoutes } from "./members.ts";
import { endRefunded, membershipRoutes } from "./memberships.ts";
import { reportRoutes } from "./reports.ts";

const path = (to: string) => fileURLToPath(new URL(to, import.meta.url));
// The core's cashier is the front desk here.
const desk = ["members.read", "members.write", "visits.write", "memberships.write", "classes.use"];

export const product: Product = {
  webRoot: path("../dist"),
  migrations: { name: "gym", dir: path("../migrations") },
  roles: {
    trainer: ["members.read", "classes.use", "health.use", "measurements.use"],
    cashier: desk,
    // Not measurements: they are between a member and the person who trains them.
    manager: [...desk, "visits.override", "memberships.manage", "plans.write", "classes.manage", "health.use"],
  },
  routes: (app, sql) => {
    memberRoutes(app, sql);
    membershipRoutes(app, sql);
    checkInRoutes(app, sql);
    classRoutes(app, sql);
    reportRoutes(app, sql);
  },
  onSale: endRefunded,
  // Someone who only buys in the shop belongs to every branch. A member only to those who may look after them.
  customers: (sql, me) => sql`not exists (select from members m where m.id = customers.id)
    or exists (select from members m where m.id = customers.id ${inReach(sql, me)})`,
};
