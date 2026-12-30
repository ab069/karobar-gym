import type { FastifyInstance } from "fastify";
import { can, type Me } from "karobar-core/shared";
import { alreadySaved, AppError, audit, type Db, idParam, lockCustomer, notFound, type Tx, visibleBranch } from "karobar-core/server";
import { z } from "zod";
import { inReach, isSame, lockMember, membershipsOf, seesMoney, shopNow, text, withoutMoney } from "./common.ts";
import { measures, type Measurement, type Member, type MemberRow, SOON, sexes, standing } from "./shared.ts";

/** How many members the list sends at a time. */
const PAGE = 100;

const rowColumns = (sql: Db | Tx, me: Me) => sql`m.id, m.number, c.name, m.branch_id, b.name as branch_name
  ${seesMoney(me) ? sql`, c.phone, customer_balance(m.id) as balance` : sql``}`;
const joined = (sql: Db | Tx) => sql`members m join customers c on c.id = m.id join branches b on b.id = m.branch_id`;

async function getMember(sql: Db | Tx, me: Me, id: string): Promise<Member> {
  const money = seesMoney(me);
  const [row] = await sql<Omit<Member, "memberships" | "recentVisits" | "status" | "on" | "daysLeft" | "membership">[]>`
    select ${rowColumns(sql, me)}, m.birth_date::text, m.sex, m.emergency_name, m.emergency_phone, m.joined_on::text
      ${money ? sql`, c.address` : sql``} ${can(me, "health.use") ? sql`, m.health_note` : sql``}
    from ${joined(sql)} where m.id = ${id} and c.active ${inReach(sql, me)}`;
  if (!row) throw notFound("Member");
  const { day } = await shopNow(sql);
  const memberships = (await membershipsOf(sql, [id])).get(id)!
    .map((m) => (money ? m : withoutMoney(m)));
  const recentVisits = await sql<Member["recentVisits"]>`select v.id, v.at, b.name as branch_name, v.let_in
    from visits v join branches b on b.id = v.branch_id where v.member_id = ${id} order by v.at desc limit 10`;
  return { ...row, ...standing(memberships, row.branchId, { day, time: null, branchId: row.branchId }),
    memberships: memberships.toReversed(), recentVisits: [...recentVisits] };
}

/** Finds customers `c` by name, or by phone for those who may see it, however it was typed. */
function matches(sql: Db, q: string, phones: boolean) {
  const like = (typed: string) => `%${typed.replace(/[\\%_]/g, "\\$&")}%`;
  // "0300-123 4567", "+92 300 1234567" and "3001234567" are one phone number.
  const digits = q.replace(/\D/g, "").replace(/^(0|92(?=3\d{9}$))/, "");
  return sql`(c.name ilike ${like(q)} ${phones && digits.length > 2 ? sql`or regexp_replace(c.phone, '\\D', '', 'g') like ${like(digits)}` : sql``})`;
}

export function memberRoutes(app: FastifyInstance, sql: Db): void {
  app.get("/api/members", { config: { permission: "members.read" } }, async (req) => {
    const { q, show } = z.object({ q: text(80).default(""), show: z.enum(["all", "active", "soon", "lapsed", "removed"]).default("all") }).parse(req.query);
    if (show === "removed" && !can(req.me, "customers.manage")) throw new AppError(403, "forbidden", "Your role does not allow this");
    const at = visibleBranch(req.me);
    const rows = await sql<Pick<MemberRow, "id" | "number" | "name" | "branchId" | "branchName" | "phone" | "balance">[]>`
      select ${rowColumns(sql, req.me)} from ${joined(sql)},
        lateral (select max(ends_on) as ends, bool_or(shop_today() between starts_on and ends_on) as today
          from memberships where member_id = m.id and cancelled_at is null) l
      where c.active = ${show !== "removed"} ${q ? inReach(sql, req.me) : at ? sql`and m.branch_id = ${at}` : sql``}
        ${show === "all" || show === "removed" ? sql`` : show === "active" ? sql`and l.today`
          : show === "soon" ? sql`and l.today and l.ends <= shop_today() + ${SOON}::int` : sql`and l.ends < shop_today()`}
        ${q ? sql`and (m.number::text = ${q} or ${matches(sql, q, seesMoney(req.me))})` : sql``}
      order by ${q ? sql`m.number::text = ${q} desc,` : sql``}
        ${show === "soon" ? sql`l.ends,` : show === "lapsed" ? sql`l.ends desc,` : sql``} c.name, m.number limit ${PAGE}`;
    const { day } = await shopNow(sql);
    const memberships = await membershipsOf(sql, rows.map((r) => r.id));
    return rows.map((r): MemberRow => {
      const now = standing(memberships.get(r.id)!, r.branchId, { day, time: null, branchId: r.branchId });
      return { ...r, ...now, membership: now.membership && withoutMoney(now.membership) };
    });
  });

  /** People the shop knows, such as from selling on account, who are not members yet. */
  app.get("/api/members/others", { config: { permission: "members.write" } }, async (req) => {
    const { q } = z.object({ q: text(80).default("") }).parse(req.query);
    return sql`select id, name, phone, address, customer_balance(id) as balance from customers c
      where active and not exists (select from members where id = c.id) ${q ? sql`and ${matches(sql, q, true)}` : sql``} order by name limit ${PAGE}`;
  });

  app.get("/api/members/:id", { config: { permission: "members.read" } }, async (req) => getMember(sql, req.me, idParam.parse(req.params).id));

  const person = { name: text(120).min(1), phone: text(40), address: text(200) };
  const own = { birthDate: z.iso.date().nullable(), sex: z.enum(sexes), emergencyName: text(120), emergencyPhone: text(40) };
  const checkBirth = async (tx: Tx, day: string | null | undefined) => {
    if (day && (day < "1900-01-01" || day > (await shopNow(tx)).day)) throw new AppError(422, "bad_date", "Check the birth date");
  };

  app.post("/api/members", { config: { permission: "members.write" } }, async (req, reply) => {
    const { id, existing, name, phone, address, ...details } = z.object({
      id: z.uuid(), ...person, phone: person.phone.default(""), address: person.address.default(""),
      birthDate: own.birthDate.default(null), sex: own.sex.default(""), emergencyName: own.emergencyName.default(""), emergencyPhone: own.emergencyPhone.default(""),
      /** True when `id` is a customer the shop already has. */
      existing: z.boolean().default(false),
    }).parse(req.body);
    const member = await sql.begin(async (tx) => {
      await checkBirth(tx, details.birthDate);
      const customer = { name, phone, address };
      const added = existing ? [] : await tx`insert into customers ${tx({ id, ...customer })} on conflict (id) do nothing returning id`;
      if (existing && !(await lockCustomer(tx, id)).active) throw notFound("Customer");
      const [created] = await tx<{ number: number }[]>`insert into members ${tx({ id, ...details, branchId: req.me.branchId })} on conflict (id) do nothing returning number`;
      if (created && !existing && added.length === 0) throw alreadySaved();
      if (created) {
        if (existing) await tx`update customers set ${tx(customer)} where id = ${id}`;
        await audit(tx, req.me.id, "member.create", id, { name, number: created.number });
      }
      const saved = await getMember(tx, req.me, id);
      if (!isSame(saved, { ...customer, ...details })) throw alreadySaved();
      return saved;
    });
    return reply.code(201).send(member);
  });

  app.patch("/api/members/:id", { config: { permission: "members.write" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const body = z.object({ ...person, ...own, branchId: z.uuid() }).partial()
      .refine((b) => Object.keys(b).length > 0, "Nothing to change").parse(req.body);
    return sql.begin(async (tx) => {
      await lockMember(tx, req.me, id);
      await checkBirth(tx, body.birthDate);
      const before = await getMember(tx, req.me, id) as unknown as Record<string, unknown>;
      const changed = Object.entries(body).filter(([k, v]) => before[k] !== v);
      if (body.branchId && body.branchId !== before.branchId) {
        if (!can(req.me, "customers.manage")) throw new AppError(403, "forbidden", "Only a manager can move a member to another branch");
        const [branch] = await tx<{ name: string }[]>`select name from branches where id = ${body.branchId} and active`;
        if (!branch) throw notFound("Branch");
        await audit(tx, req.me.id, "member.move", id, { name: before.name, toBranch: branch.name });
      }
      const pick = (keys: object) => Object.fromEntries(changed.filter(([k]) => k in keys));
      const [customer, details] = [pick(person), pick({ ...own, branchId: 1 })];
      if (Object.keys(customer).length > 0) await tx`update customers set ${tx(customer)} where id = ${id}`;
      if (Object.keys(details).length > 0) await tx`update members set ${tx(details)} where id = ${id}`;
      const logged = { ...pick(person), ...pick(own) };
      if (Object.keys(logged).length > 0) {
        await audit(tx, req.me.id, "member.update", id, { from: Object.fromEntries(Object.keys(logged).map((k) => [k, before[k]])), to: logged });
      }
      // Not the whole member: one just moved to another branch is no longer this person's to see.
      return { id };
    });
  });

  // ---- Health and training

  app.put("/api/members/:id/health", { config: { permission: "health.use" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    // `was` is the note the person started from.
    const { healthNote, was } = z.object({ healthNote: text(1000), was: text(1000) }).parse(req.body);
    return sql.begin(async (tx) => {
      const { name } = await lockMember(tx, req.me, id);
      const [now] = await tx<{ healthNote: string }[]>`select health_note from members where id = ${id}`;
      if (now!.healthNote === healthNote) return { healthNote };
      if (now!.healthNote !== was) throw new AppError(409, "note_changed", "Someone else changed this note while you were writing. Read what it says now, add yours to it, and save again.");
      await tx`update members set health_note = ${healthNote} where id = ${id}`;
      // Only that it changed. The activity log is no place for what it says.
      await audit(tx, req.me.id, "member.health", id, { name });
      return { healthNote };
    });
  });

  const measured = (db: Db | Tx, memberId: string) => db<Measurement[]>`select x.id, x.taken_on::text, f.name as staff_name, x.note,
    x.weight, x.body_fat, x.chest, x.waist, x.hips, x.arm, x.thigh
    from measurements x join staff f on f.id = x.staff_id where x.member_id = ${memberId} order by x.taken_on, x.id`;

  app.get("/api/members/:id/measurements", { config: { permission: "measurements.use" } }, async (req) => {
    const { id } = await getMember(sql, req.me, idParam.parse(req.params).id);
    return measured(sql, id);
  });

  const measure = z.int().min(1).max(1_000_000).nullable().default(null);
  app.post("/api/members/:id/measurements", { config: { permission: "measurements.use" } }, async (req, reply) => {
    const { id: memberId } = idParam.parse(req.params);
    const body = z.object({
      id: z.uuid(), takenOn: z.iso.date(), note: text(200).default(""),
      weight: measure, bodyFat: measure, chest: measure, waist: measure, hips: measure, arm: measure, thigh: measure,
    }).refine((b) => measures.some((k) => b[k] !== null), "Enter at least one measurement").parse(req.body);
    const rows = await sql.begin(async (tx) => {
      await lockMember(tx, req.me, memberId);
      if (body.takenOn < "2000-01-01" || body.takenOn > (await shopNow(tx)).day) throw new AppError(422, "bad_date", "Choose today or an earlier day");
      await tx`insert into measurements ${tx({ ...body, memberId, staffId: req.me.id })} on conflict (id) do nothing`;
      const all = await measured(tx, memberId);
      const saved = all.find((m) => m.id === body.id);
      if (!saved || !isSame(saved, body)) throw alreadySaved();
      return all;
    });
    return reply.code(201).send(rows);
  });

  /** For a typing mistake: one wrong number would spoil every comparison after it. */
  app.delete("/api/measurements/:id", { config: { permission: "measurements.use" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    return sql.begin(async (tx) => {
      const [row] = await tx<{ name: string; takenOn: string; memberId: string }[]>`select c.name, x.taken_on::text, x.member_id
        from measurements x join members m on m.id = x.member_id join customers c on c.id = m.id where x.id = ${id} ${inReach(tx, req.me)}`;
      if (!row) throw notFound("Measurement");
      await tx`delete from measurements where id = ${id}`;
      await audit(tx, req.me.id, "measurement.remove", row.memberId, { name: row.name, takenOn: row.takenOn });
      return { id };
    });
  });
}
