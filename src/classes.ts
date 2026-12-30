import type { FastifyInstance } from "fastify";
import { can, type Me } from "karobar-core/shared";
import { alreadySaved, AppError, audit, type Db, idParam, notFound, type Tx } from "karobar-core/server";
import { z } from "zod";
import { clock, inReach, isSame, lockMember, membershipsOf, shopNow, text } from "./common.ts";
import { addDays, BOOK_AHEAD_DAYS, type Booking, type GymClass, covers, type Session, weekdayOf } from "./shared.ts";

const columns = (sql: Db | Tx) => sql`k.id, k.name, k.weekday, to_char(k.starts_at, 'HH24:MI') as starts_at, k.minutes, k.trainer_id,
  f.name as trainer_name, k.room, k.places, k.active`;
const joined = (sql: Db | Tx) => sql`classes k join staff f on f.id = k.trainer_id`;

export function classRoutes(app: FastifyInstance, sql: Db): void {
  /** The timetable for seven days from the one asked for. */
  app.get("/api/classes", { config: { permission: "classes.use" } }, async (req) => {
    const { from } = z.object({ from: z.iso.date() }).parse(req.query);
    return sql<Session[]>`select ${columns(sql)}, d::date::text as day,
        (select count(*) from bookings where class_id = k.id and held_on = d::date and cancelled_at is null)::int as booked
      from timetable k join staff f on f.id = k.trainer_id
        join generate_series(${from}::date, ${from}::date + 6, interval '1 day') d on extract(isodow from d) = k.weekday
      where k.branch_id = ${req.me.branchId} and d::date >= k.since and (k.until is null or d::date <= k.until) order by d, k.starts_at, k.name`;
  });

  /** People who can be put down as the trainer of a class. */
  app.get("/api/trainers", { config: { permission: "classes.manage" } }, async (req) =>
    sql<{ id: string; name: string }[]>`select id, name from staff where branch_id = ${req.me.branchId} and active order by role <> 'trainer', name`);

  const fields = { name: text(80).min(1), weekday: z.int().min(1).max(7), startsAt: clock, minutes: z.int().min(5).max(600),
    trainerId: z.uuid(), room: text(40), places: z.int().min(1).max(500) };
  const checkTrainer = async (tx: Tx, branchId: string, id: string) => {
    const [trainer] = await tx`select 1 from staff where id = ${id} and branch_id = ${branchId} and active`;
    if (!trainer) throw notFound("Trainer");
  };

  app.post("/api/classes", { config: { permission: "classes.manage" } }, async (req, reply) => {
    const body = z.object({ id: z.uuid(), ...fields }).parse(req.body);
    const saved = await sql.begin(async (tx) => {
      await checkTrainer(tx, req.me.branchId, body.trainerId);
      const [created] = await tx`insert into classes ${tx({ ...body, branchId: req.me.branchId })} on conflict (id) do nothing returning id`;
      const [row] = await tx<GymClass[]>`select ${columns(tx)} from ${joined(tx)} where k.id = ${body.id} and k.branch_id = ${req.me.branchId}`;
      if (created) await audit(tx, req.me.id, "class.create", body.id, { ...body, trainer: row!.trainerName });
      else if (!row || !isSame(row, body)) throw alreadySaved();
      return row;
    });
    return reply.code(201).send(saved);
  });

  app.patch("/api/classes/:id", { config: { permission: "classes.manage" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const body = z.object({ ...fields, active: z.boolean() }).partial()
      .refine((b) => Object.keys(b).length > 0, "Nothing to change").parse(req.body);
    return sql.begin(async (tx) => {
      const [before] = await tx<GymClass[]>`select ${columns(tx)} from ${joined(tx)} where k.id = ${id} and k.branch_id = ${req.me.branchId} for update of k`;
      if (!before) throw notFound("Class");
      const next = { ...before, ...body };
      // Their trainer may have left since, and the rest can still be changed.
      if (next.trainerId !== before.trainerId) await checkTrainer(tx, req.me.branchId, next.trainerId);
      const [booked] = await tx<{ most: number }[]>`select coalesce(max(n), 0)::int as most from (select count(*) as n from bookings
        where class_id = ${id} and held_on >= shop_today() and cancelled_at is null group by held_on) days`;
      if (booked!.most > 0 && (!next.active || next.weekday !== before.weekday)) {
        throw new AppError(409, "class_booked", "People are booked on coming days. Take them off first.");
      }
      if (booked!.most > next.places) throw new AppError(409, "class_booked", "More people than that are already booked on a coming day");
      if (next.startsAt !== before.startsAt) {
        const coming = await tx<{ memberId: string; name: string; branchId: string; day: string }[]>`select b.member_id, c.name, m.branch_id, b.held_on::text as day
          from bookings b join members m on m.id = b.member_id join customers c on c.id = m.id
          where b.class_id = ${id} and b.held_on >= shop_today() and b.cancelled_at is null and b.came_at is null order by c.name`;
        const memberships = await membershipsOf(tx, coming.map((b) => b.memberId));
        const out = new Set(coming.filter((b) => !covers(memberships.get(b.memberId)!, b.branchId, { day: b.day, time: next.startsAt, branchId: req.me.branchId }, [])).map((b) => b.name));
        if (out.size > 0) throw new AppError(409, "class_booked", `${[...out].slice(0, 5).join(", ")}: Their membership does not cover the new time. Take them off first.`);
      }
      await tx`insert into past_classes (class_id, since, until, name, weekday, starts_at, minutes, trainer_id, room, places)
        select id, since, shop_today() - 1, name, weekday, starts_at, minutes, trainer_id, room, places from classes where id = ${id} and active and since < shop_today()`;
      await tx`update classes set ${tx(body)}, since = shop_today() where id = ${id}`;
      const [after] = await tx<GymClass[]>`select ${columns(tx)} from ${joined(tx)} where k.id = ${id}`;
      await audit(tx, req.me.id, "class.update", id, { ...after, trainer: after!.trainerName });
      return after;
    });
  });

  // ---- Who is coming

  // The note is for whoever trains them next. An old list is no way to read about someone who left or moved.
  const bookingColumns = (db: Db | Tx, me: Me) => db`b.id, b.member_id, m.number, c.name, b.came_at
    ${can(me, "health.use") ? db`, case when b.held_on >= shop_today() and c.active ${inReach(db, me)} then m.health_note end as health_note` : db``}
    from bookings b join members m on m.id = b.member_id join customers c on c.id = m.id`;

  app.get("/api/classes/:id/bookings", { config: { permission: "classes.use" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { day } = z.object({ day: z.iso.date() }).parse(req.query);
    const [found] = await sql`select 1 from classes where id = ${id} and branch_id = ${req.me.branchId}`;
    if (!found) throw notFound("Class");
    return sql<Booking[]>`select ${bookingColumns(sql, req.me)}
      where b.class_id = ${id} and b.held_on = ${day} and b.cancelled_at is null order by c.name, m.number`;
  });

  app.post("/api/classes/:id/bookings", { config: { permission: "classes.use" } }, async (req, reply) => {
    const { id: classId } = idParam.parse(req.params);
    const body = z.object({ id: z.uuid(), memberId: z.uuid(), day: z.iso.date() }).parse(req.body);
    const saved = await sql.begin(async (tx) => {
      // One booking at a time per class, so two desks can't both count the same free place.
      const [held] = await tx<{ weekday: number; startsAt: string; places: number; active: boolean }[]>`
        select weekday, to_char(starts_at, 'HH24:MI') as starts_at, places, active from classes
        where id = ${classId} and branch_id = ${req.me.branchId} for update`;
      if (!held) throw notFound("Class");
      const member = await lockMember(tx, req.me, body.memberId);
      const answer = async () => (await tx<Booking[]>`select ${bookingColumns(tx, req.me)} where b.id = ${body.id}`)[0];
      const [again] = await tx<{ classId: string; memberId: string; day: string; cancelledAt: string | null }[]>`
        select class_id, member_id, held_on::text as day, cancelled_at from bookings where id = ${body.id}`;
      if (again) {
        if (again.classId !== classId || again.memberId !== body.memberId || again.day !== body.day || again.cancelledAt) throw alreadySaved();
        return answer();
      }
      const { day: today } = await shopNow(tx);
      if (!held.active || weekdayOf(body.day) !== held.weekday || body.day < today || body.day > addDays(today, BOOK_AHEAD_DAYS)) {
        throw new AppError(422, "bad_date", "This class can't be booked on that day");
      }
      const taken = await tx<{ place: number; memberId: string }[]>`select place, member_id from bookings
        where class_id = ${classId} and held_on = ${body.day} and cancelled_at is null`;
      if (taken.some((b) => b.memberId === member.id)) throw new AppError(409, "already_booked", "This member is already booked in");
      const booked = await tx<{ day: string }[]>`select held_on::text as day from bookings
        where member_id = ${member.id} and held_on >= shop_today() and cancelled_at is null`;
      const memberships = (await membershipsOf(tx, [member.id])).get(member.id)!;
      if (!covers(memberships, member.branchId, { day: body.day, time: held.startsAt, branchId: req.me.branchId }, booked.map((b) => b.day))) throw new AppError(409, "no_membership", "Their membership does not cover this class. Check its dates, hours and pauses, and whether every visit left is already booked.");
      if (taken.length >= held.places) throw new AppError(409, "class_full", "This class is full");
      const used = new Set(taken.map((b) => b.place));
      let place = 1;
      while (used.has(place)) place++;
      await tx`insert into bookings ${tx({ id: body.id, classId, heldOn: body.day, memberId: member.id, place, staffId: req.me.id })}`;
      return answer();
    });
    return reply.code(201).send(saved);
  });

  /** A booking in this person's branch, held still. */
  const lockBooking = async (tx: Tx, branchId: string, id: string) => {
    const [booking] = await tx<{ gone: boolean; past: boolean; coming: boolean; came: boolean }[]>`
      select b.cancelled_at is not null as gone, b.held_on < shop_today() as past, b.held_on > shop_today() as coming, b.came_at is not null as came
      from bookings b join classes k on k.id = b.class_id where b.id = ${id} and k.branch_id = ${branchId} for update of b`;
    if (!booking) throw notFound("Booking");
    return booking;
  };

  app.patch("/api/bookings/:id", { config: { permission: "classes.use" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const { came } = z.object({ came: z.boolean() }).parse(req.body);
    return sql.begin(async (tx) => {
      const booking = await lockBooking(tx, req.me.branchId, id);
      if (booking.gone) throw new AppError(409, "not_booked", "They were taken off this class");
      if (booking.coming) throw new AppError(409, "not_yet", "This class has not happened yet");
      await tx`update bookings set came_at = ${came ? tx`coalesce(came_at, now())` : null} where id = ${id}`;
      return { id, came };
    });
  });

  app.post("/api/bookings/:id/cancel", { config: { permission: "classes.use" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    return sql.begin(async (tx) => {
      const booking = await lockBooking(tx, req.me.branchId, id);
      if (booking.past || booking.came) throw new AppError(409, "class_over", "This class is over, so the list stays as it was");
      await tx`update bookings set cancelled_at = coalesce(cancelled_at, now()) where id = ${id}`;
      return { id };
    });
  });
}
