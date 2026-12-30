import { can, type Me } from "karobar-core/shared";
import { api, Dialog, edited, Field, Form, Loaded, newId, Problem, Select, useLang, useLoad, useSettled, useToast, useWhen } from "karobar-core/ui";
import { useRef, useState } from "react";
import { addDays, BOOK_AHEAD_DAYS, type Booking, type GymClass, type MemberRow, type Session, weekdayOf, weekdays } from "../shared.ts";
import { Day, Matches, MemberNo, onlyMatch } from "./parts.tsx";

export function ClassesScreen({ me }: { me: Me }) {
  const { t } = useLang();
  const today = useWhen().today();
  const [from, setFrom] = useState(today);
  const week = useLoad<Session[]>(`/classes?from=${from}`, 20_000);
  const [open, setOpen] = useState<{ id: string; day: string }>();
  const [editing, setEditing] = useState<GymClass | "new">();
  const close = () => { setOpen(undefined); setEditing(undefined); void week.reload(); };
  const session = open && week.data?.find((s) => s.id === open.id && s.day === open.day);
  return (
    <section className="wide">
      <div className="title"><h1>{t("Classes")}</h1><div className="actions">
        <button type="button" onClick={() => setFrom(addDays(from, -7))}>{t("Week before")}</button>
        <button type="button" aria-pressed={from === today} onClick={() => setFrom(today)}>{t("From today")}</button>
        <button type="button" onClick={() => setFrom(addDays(from, 7))}>{t("Week after")}</button>
        {can(me, "classes.manage") && <button type="button" className="primary" onClick={() => setEditing("new")}>{t("Add class")}</button>}
      </div></div>
      <Loaded from={week}>{(all) => (
        <>
          {all.length === 0 && <p className="quiet">{t(can(me, "classes.manage") ? "No classes yet. Add one, and it repeats every week." : "No classes yet. A manager can add them.")}</p>}
          <ol className="week">{Array.from({ length: 7 }, (_, i) => addDays(from, i)).map((day) => {
            const classes = week.fresh ? all.filter((s) => s.day === day) : [];
            return (
              <li key={day} className={classes.length === 0 ? "free" : ""}>
                <h2>{day === today ? t("Today") : t(weekdays[weekdayOf(day) - 1]!)} <small><Day value={day} /></small></h2>
                <ul>{classes.map((s) => (
                  <li key={s.id}><button type="button" className="class" onClick={() => setOpen({ id: s.id, day })}>
                    <span className="num" dir="ltr">{s.startsAt}</span>
                    <strong><bdi>{s.name}</bdi></strong>
                    <span className="quiet"><bdi>{s.trainerName}</bdi>{s.room && <> · <bdi>{s.room}</bdi></>}</span>
                    <span>{s.booked >= s.places ? <span className="tag">{t("Full")}</span> : t("{n} of {all} booked", { n: s.booked, all: s.places })}</span>
                  </button></li>
                ))}</ul>
              </li>
            );
          })}</ol>
        </>
      )}</Loaded>
      {session && !editing && <ClassDay me={me} of={session} today={today} onChange={week.reload} onClose={close} onEdit={() => setEditing(session)} />}
      {editing && <ClassForm of={editing === "new" ? undefined : editing} onClose={close} />}
    </section>
  );
}

/** One class on one day: who is booked, who came, and room for more. */
function ClassDay({ me, of, today, onChange, onClose, onEdit }: { me: Me; of: Session; today: string; onChange: () => Promise<void>; onClose: () => void; onEdit: () => void }) {
  const { t } = useLang();
  const list = useLoad<Booking[]>(`/classes/${of.id}/bookings?day=${of.day}`, 10_000);
  const [error, setError] = useState<Error>();
  const [typed, setTyped] = useState("");
  const q = useSettled(typed.trim());
  /** The id of the booking being made, so pressing again after a lost answer can't book twice. */
  const making = useRef<{ memberId: string; id: string }>(undefined);
  const act = async (send: () => Promise<unknown>) => {
    setError(undefined);
    try { await send(); } catch (e) { setError(e as Error); }
    // Either way, show what the server has now.
    await Promise.all([list.reload(), onChange()]);
  };
  const book = (m: MemberRow) => act(async () => {
    if (making.current?.memberId !== m.id) making.current = { memberId: m.id, id: newId() };
    await api("POST", `/classes/${of.id}/bookings`, { id: making.current.id, memberId: m.id, day: of.day });
    making.current = undefined;
    setTyped("");
  });
  const canBook = of.day >= today && of.day <= addDays(today, BOOK_AHEAD_DAYS);
  return (
    <Dialog title={of.name} onClose={onClose}>
      <p><Day value={of.day} /> · <bdi dir="ltr" className="num">{of.startsAt}</bdi> · {t("{n} minutes", { n: of.minutes })}<br />
        <span className="quiet"><bdi>{of.trainerName}</bdi>{of.room && <> · <bdi>{of.room}</bdi></>}</span></p>
      <Loaded from={list}>{(rows) => (
        <>
          <p><strong>{t("{n} of {all} booked", { n: rows.length, all: of.places })}</strong></p>
          {rows.length > 0 && <ul className="roster">{rows.map((b) => (
            <li key={b.id}>
              <span><bdi>{b.name}</bdi> <small className="quiet"><MemberNo value={b.number} /></small>
                {b.healthNote && <small className="alert"><bdi>{b.healthNote}</bdi></small>}</span>
              {of.day <= today && <button type="button" aria-pressed={!!b.cameAt} aria-label={t("{name} came", { name: b.name })}
                onClick={() => act(() => api("PATCH", `/bookings/${b.id}`, { came: !b.cameAt }))}>{b.cameAt ? "✓ " : ""}{t("Came")}</button>}
              {of.day >= today && !b.cameAt && <button type="button" className="plain" aria-label={t("Take {name} off", { name: b.name })}
                onClick={() => act(() => api("POST", `/bookings/${b.id}/cancel`))}>×</button>}
            </li>
          ))}</ul>}
          {canBook && (rows.length >= of.places ? <p className="short">{t("This class is full")}</p> : (
            <div className="picker">
              <Field label={t("Book someone in")} type="search" value={typed} placeholder={t(can(me, "customers.read") ? "Number, name or phone" : "Number or name")} autoFocus
                onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => {
                  if (e.key !== "Enter") return;
                  e.preventDefault();
                  const text = typed.trim();
                  const box = e.currentTarget;
                  if (text) void onlyMatch(text).then((m) => { if (m && box.value.trim() === text) void book(m); }, () => {});
                }} />
              {q !== "" && q === typed.trim() && <Matches q={q} onPick={(m) => void book(m)} />}
            </div>
          ))}
        </>
      )}</Loaded>
      {error && <Problem error={error} />}
      {can(me, "classes.manage") && of.day >= today && <button type="button" onClick={onEdit}>{t("Change this class")}</button>}
    </Dialog>
  );
}

function ClassForm({ of, onClose }: { of: GymClass | undefined; onClose: () => void }) {
  const { t } = useLang();
  const toast = useToast();
  const id = useRef(newId());
  const trainers = useLoad<{ id: string; name: string }[]>("/trainers");
  return (
    <Dialog title={t(of ? "Change this class" : "Add class")} onClose={onClose}>
      <Loaded from={trainers}>{(people) => (
        <Form submit={t("Save")} onSubmit={async (data) => {
          const body = { name: data.get("name"), weekday: Number(data.get("weekday")), startsAt: data.get("startsAt"), minutes: Number(data.get("minutes")),
            trainerId: data.get("trainerId"), room: data.get("room"), places: Number(data.get("places")) };
          if (of) {
            const changes = edited(of, { ...body, active: data.has("active") });
            if (Object.keys(changes).length > 0) await api("PATCH", `/classes/${of.id}`, changes);
          } else await api("POST", "/classes", { id: id.current, ...body });
          toast(t("Saved"));
          onClose();
        }}>
          <Field label={t("Name")} name="name" defaultValue={of?.name} required maxLength={80} autoFocus />
          <Select label={t("Every")} name="weekday" defaultValue={of?.weekday ?? 1} options={weekdays.map((d, i) => [String(i + 1), t(d)])} />
          <div className="pair">
            <Field label={t("Starts at")} name="startsAt" type="time" defaultValue={of?.startsAt} required />
            <Field label={t("Minutes")} name="minutes" type="number" min={5} max={600} defaultValue={of?.minutes ?? 60} required dir="ltr" />
          </div>
          <Select label={t("Trainer")} name="trainerId" defaultValue={of?.trainerId} options={[
            // Theirs may have left. Without them here, the list would show someone else and save that.
            ...(of && !people.some((p) => p.id === of.trainerId) ? [[of.trainerId, of.trainerName] as const] : []), ...people.map((p) => [p.id, p.name] as const)]} />
          <div className="pair">
            <Field label={t("Room (optional)")} name="room" defaultValue={of?.room} maxLength={40} />
            <Field label={t("Places")} name="places" type="number" min={1} max={500} defaultValue={of?.places ?? 12} required dir="ltr" />
          </div>
          {of && <label className="check"><input type="checkbox" name="active" defaultChecked={of.active} />{t("Still running")}</label>}
        </Form>
      )}</Loaded>
    </Dialog>
  );
}
