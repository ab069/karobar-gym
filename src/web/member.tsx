import { can, formatDecimal, parseDecimal, type Branch, type Customer, type Me } from "karobar-core/shared";
import { api, ApiError, CustomerDialog, Dialog, edited, Field, Form, Loaded, Money, newId, Problem, Select, TextArea, useLang, useLoad, useToast, useWhen } from "karobar-core/ui";
import { useRef, useState } from "react";
import { addDays, daysBetween, type Measure, type Measurement, measures, type Member, type Membership, pausedDays, sexes, SOON } from "../shared.ts";
import { Day, MemberNo, StandingTag, useDayText } from "./parts.tsx";
import { SellPlan } from "./sell.tsx";

type Doing = "sell" | "edit" | "account" | "health" | { pause: Membership } | { cancel: Membership };

export function MemberPage({ me, id, onBack }: { me: Me; id: string; onBack: () => void }) {
  const { t } = useLang();
  const when = useWhen();
  const today = when.today();
  const member = useLoad<Member>(`/members/${id}`);
  const [doing, setDoing] = useState<Doing>();
  const done = () => { setDoing(undefined); void member.reload(); };
  const [failed, setFailed] = useState<Error>();
  const start = async (s: Membership) => {
    setFailed(undefined);
    await api("POST", `/memberships/${s.id}/start`).catch((e: Error) => setFailed(e));
    await member.reload();
  };
  const age = (born: string) => Number(today.slice(0, 4)) - Number(born.slice(0, 4)) - (today.slice(5) < born.slice(5) ? 1 : 0);
  return (
    <section>
      <div className="actions"><button type="button" onClick={onBack}>{t("Back")}</button></div>
      <Loaded from={member}>{(m) => (
        <>
          <div className="title">
            <h1><bdi>{m.name}</bdi> <small className="quiet"><MemberNo value={m.number} /></small> <StandingTag of={m} /></h1>
            <div className="actions">
              {can(me, "memberships.write") && <button type="button" className="primary" onClick={() => setDoing("sell")}>{t(m.status === "none" || m.next || (m.status === "ok" && m.daysLeft > SOON) ? "Sell a plan" : "Renew")}</button>}
              {can(me, "customers.read") && <button type="button" onClick={() => setDoing("account")}>{t("Account")}</button>}
              {can(me, "members.write") && <button type="button" onClick={() => setDoing("edit")}>{t("Edit")}</button>}
            </div>
          </div>
          <div className="report">
            <dl className="ledger facts">
              {m.balance !== undefined && m.balance !== 0 && <div><dt>{t(m.balance > 0 ? "Owes" : "Paid ahead")}</dt><dd><Money value={Math.abs(m.balance)} /></dd></div>}
              {m.phone && <div><dt>{t("Phone")}</dt><dd><bdi dir="ltr" className="num">{m.phone}</bdi></dd></div>}
              {(m.emergencyName || m.emergencyPhone) && <div><dt>{t("Emergency contact")}<small><bdi>{m.emergencyName}</bdi></small></dt><dd><bdi dir="ltr" className="num">{m.emergencyPhone}</bdi></dd></div>}
              {m.birthDate && <div><dt>{t("Birth date")}<small>{t("Age {n}", { n: age(m.birthDate) })}</small></dt><dd><Day value={m.birthDate} /></dd></div>}
              {m.sex && <div><dt>{t("Sex")}</dt><dd>{t(m.sex)}</dd></div>}
              {m.address && <div><dt>{t("Address")}</dt><dd><bdi>{m.address}</bdi></dd></div>}
              <div><dt>{t("Joined on")}<small><bdi>{m.branchName}</bdi></small></dt><dd><Day value={m.joinedOn} /></dd></div>
            </dl>
            <div className="stack">
              {m.healthNote !== undefined && <div className="health">
                <div className="title"><h2>{t("Health note")}</h2><button type="button" onClick={() => setDoing("health")}>{t(m.healthNote ? "Change note" : "Add a note")}</button></div>
                <p className={m.healthNote ? "note" : "quiet"}>{m.healthNote ? <bdi>{m.healthNote}</bdi> : t("Nothing noted. Ask about injuries, illness and medicine before they train.")}</p>
              </div>}
              <div><h2>{t("Last visits")}</h2>
                {m.recentVisits.length === 0 ? <p className="quiet">{t("They have not come in yet.")}</p> : (
                  <ul className="visits">{m.recentVisits.map((v) => <li key={v.id}><bdi dir="ltr" className="num">{when.full(v.at)}</bdi>{v.letIn && <> <span className="tag wait">{t("Let in")}</span></>}</li>)}</ul>
                )}</div>
            </div>
          </div>

          <h2>{t("Memberships")}</h2>
          {failed && <Problem error={failed} />}
          {m.memberships.length === 0 ? <p className="quiet">{t("No plan yet. Sell one to let them in.")}</p> : (
            <div className="scroll" tabIndex={0} role="region" aria-label={t("Memberships")}><table className="ledger rows">
              <thead><tr><th>{t("Plan")}</th><th>{t("First day")}</th><th>{t("Last day")}</th><th className="end">{t("Visits")}</th>{can(me, "memberships.write") && <th>{t("Change")}</th>}</tr></thead>
              <tbody>{m.memberships.map((s) => <MembershipRow key={s.id} me={me} of={s} today={today} onDo={setDoing} onStart={m.next?.canStart && m.next.id === s.id ? () => void start(s) : undefined} />)}</tbody>
            </table></div>
          )}

          {can(me, "measurements.use") && <Measurements memberId={m.id} />}

          {doing === "sell" && <SellPlan me={me} memberId={m.id} onClose={done} />}
          {doing === "edit" && <MemberForm me={me} member={m} onClose={done} onSaved={done} />}
          {doing === "account" && <CustomerDialog id={m.id} me={me} onClose={done} />}
          {doing === "health" && <HealthNote member={m} onClose={done} />}
          {typeof doing === "object" && "pause" in doing && <Pause me={me} of={doing.pause} today={today} onClose={done} />}
          {typeof doing === "object" && "cancel" in doing && <Cancel of={doing.cancel} onClose={done} />}
        </>
      )}</Loaded>
    </section>
  );
}

function HealthNote({ member, onClose }: { member: Member; onClose: () => void }) {
  const { t } = useLang();
  /** The note this one is written on top of. */
  const [was, setWas] = useState(member.healthNote!);
  const [changed, setChanged] = useState(false);
  return (
    <Dialog title={t("Health note")} onClose={onClose}>
      {changed && <div><p>{t("The note now says")}</p><p className={was ? "note" : "quiet"}>{was ? <bdi>{was}</bdi> : t("Nothing noted")}</p></div>}
      <Form submit={t("Save")} onSubmit={async (data) => {
        try {
          await api("PUT", `/members/${member.id}/health`, { healthNote: data.get("healthNote"), was });
        } catch (e) {
          if (e instanceof ApiError && e.code === "note_changed") {
            setWas((await api<Member>("GET", `/members/${member.id}`)).healthNote!);
            setChanged(true);
          }
          throw e;
        }
        onClose();
      }}>
        <TextArea label={t("What a trainer must know")} name="healthNote" defaultValue={member.healthNote} maxLength={1000} rows={5} autoFocus
          hint={t("Trainers and managers read this. The front desk does not see it.")} />
      </Form>
    </Dialog>
  );
}

function MembershipRow({ me, of: s, today, onDo, onStart }: { me: Me; of: Membership; today: string; onDo: (doing: Doing) => void; onStart: (() => void) | undefined }) {
  const { t } = useLang();
  const over = s.endsOn < today;
  const tag = s.cancelledAt ? <span className="tag">{t("Cancelled")}</span> : over ? <span className="tag">{t("expired")}</span>
    : s.startsOn > today ? <span className="tag wait">{t("upcoming")}</span> : <span className="tag paid">{t("Active")}</span>;
  return (
    <tr>
      <td><bdi>{s.planName}</bdi> {tag}
        <small className="under">
          {s.fromTime && <span>{t("Hours")} <bdi dir="ltr" className="num">{s.fromTime}–{s.toTime}</bdi></span>}
          {s.price !== undefined && <span>{t("Receipt")} <MemberNo value={s.saleNumber!} /> · <Money value={s.price} /></span>}
          {s.everyBranch && <span>{t("Every branch")}</span>}
          {s.freezes.map((f) => <span key={f.id}>{t("Paused")} <Day value={f.startsOn} /> – <Day value={f.endsOn} />{f.reason && <> · <bdi>{f.reason}</bdi></>}</span>)}
          {s.cancelReason && <span>{t("Reason")}: <bdi>{s.cancelReason}</bdi></span>}
        </small></td>
      <td><Day value={s.startsOn} /></td>
      <td><Day value={s.endsOn} /></td>
      <td className="end"><bdi dir="ltr" className="num">{s.visits}{s.visitLimit && ` / ${s.visitLimit}`}</bdi></td>
      {can(me, "memberships.write") && <td>{!s.cancelledAt && !over && <div className="pair">
        {onStart && <button type="button" onClick={onStart}>{t("Start today")}</button>}
        {s.startsOn <= today && can(me, "memberships.write") && <button type="button" onClick={() => onDo({ pause: s })}>{t("Pause")}</button>}
        {can(me, "memberships.manage") && <button type="button" onClick={() => onDo({ cancel: s })} aria-label={t("Cancel {name}", { name: s.planName })}>{t("Cancel")}</button>}
      </div>}</td>}
    </tr>
  );
}

function Pause({ me, of: s, today, onClose }: { me: Me; of: Membership; today: string; onClose: () => void }) {
  const { t } = useLang();
  const toast = useToast();
  const day = useDayText();
  const id = useRef(newId());
  const [days, setDays] = useState("");
  const left = Math.max(0, s.freezeDays - pausedDays(s));
  // Today is used up if they already came in.
  const from = s.lastVisitOn === today ? addDays(today, 1) : today;
  const n = Number(days);
  return (
    <Dialog title={t("Pause the membership")} onClose={onClose}>
      <p>{t("The days they are away are added to the end. Classes they booked on those days are taken off.")}</p>
      <Form submit={t("Pause")} onSubmit={async (data) => {
        try {
          await api("POST", `/memberships/${s.id}/freeze`, { id: id.current, startsOn: data.get("startsOn"), days: n, reason: data.get("reason") });
        } catch (e) {
          if (e instanceof ApiError && e.code === "already_saved") id.current = newId();
          throw e;
        }
        toast(t("Paused"));
        onClose();
      }}>
        <div className="pair">
          <Field label={t("First day away")} name="startsOn" type="date" defaultValue={from} min={from} max={s.endsOn} required />
          <Field label={t("How many days")} type="number" min={1} max={365} value={days} onChange={(e) => setDays(e.target.value)} required autoFocus dir="ltr" />
        </div>
        <p className="hint">{t(can(me, "memberships.manage") ? "The plan allows {n} more days. You may allow longer." : "The plan allows {n} more days. A manager can allow longer.", { n: left })}</p>
        {n > 0 && n <= 365 && <p className="verdict">{t("New last day: {day}", { day: day(addDays(s.endsOn, n)) })}</p>}
        <Field label={t("Reason")} name="reason" maxLength={200} />
      </Form>
    </Dialog>
  );
}

function Cancel({ of: s, onClose }: { of: Membership; onClose: () => void }) {
  const { t } = useLang();
  const day = useDayText();
  const when = useWhen();
  const toast = useToast();
  return (
    <Dialog title={t("Cancel the membership")} onClose={onClose}>
      <p>{t("{plan} stops now. Nothing is paid back by cancelling.", { plan: s.planName })}</p>
      <p>{t("To pay money back, refund receipt {number} on the Sales page instead. It was sold on {day}. A plan is refunded whole, and that also cancels the membership.",
        { number: `\u2066#${s.saleNumber}\u2069`, day: `\u2066${when.full(s.soldAt!)}\u2069` })}</p>
      {daysBetween(when.today(), s.endsOn) >= 0 && <p className="hint">{t("They would lose the days up to {day}.", { day: day(s.endsOn) })}</p>}
      <Form submit={t("Cancel without a refund")} onSubmit={async (data) => {
        await api("POST", `/memberships/${s.id}/cancel`, { reason: data.get("reason") });
        toast(t("Cancelled"));
        onClose();
      }}>
        <Field label={t("Reason")} name="reason" required maxLength={200} autoFocus />
      </Form>
    </Dialog>
  );
}

/** Adds a member, or changes one. A `customer` is someone the shop already knows who is joining. */
export function MemberForm({ me, member, customer, onClose, onSaved }: { me: Me; member?: Member; customer?: Customer | undefined; onClose: () => void; onSaved: (id: string) => void }) {
  const { t } = useLang();
  const id = useRef(member?.id ?? customer?.id ?? newId());
  const branches = useLoad<Branch[]>("/branches");
  const [was] = useState(member);
  const open: [string, string][] = (branches.data ?? []).filter((b) => b.active).map((b) => [b.id, b.name]);
  // Theirs may have closed. Without it here, the list would show another one and save that.
  if (was && branches.data && !open.some(([branch]) => branch === was.branchId)) open.unshift([was.branchId, was.branchName]);
  const known = member ?? customer;
  return (
    <Dialog title={t(member ? "Edit member" : "Add member")} onClose={onClose}>
      <Form submit={t("Save")} onSubmit={async (data) => {
        const { birthDate, branchId, ...text } = Object.fromEntries(data);
        const body = { ...text, birthDate: birthDate || null };
        if (was) {
          const changes = edited(was, { ...body, ...(branchId ? { branchId } : {}) });
          if (Object.keys(changes).length > 0) await api("PATCH", `/members/${was.id}`, changes);
        } else await api("POST", "/members", { ...body, id: id.current, existing: !!customer });
        onSaved(id.current);
      }}>
        <Field label={t("Name")} name="name" defaultValue={known?.name} required maxLength={120} autoFocus />
        <Field label={t("Phone")} name="phone" type="tel" defaultValue={known?.phone} maxLength={40} dir="ltr" />
        <div className="pair">
          <Field label={t("Birth date")} name="birthDate" type="date" defaultValue={member?.birthDate ?? ""} min="1900-01-01" />
          <Select label={t("Sex")} name="sex" defaultValue={member?.sex ?? ""} options={sexes.map((s) => [s, t(s || "Not given")])} />
        </div>
        <div className="pair">
          <Field label={t("Emergency contact")} name="emergencyName" defaultValue={member?.emergencyName} maxLength={120} />
          <Field label={t("Their phone")} name="emergencyPhone" type="tel" defaultValue={member?.emergencyPhone} maxLength={40} dir="ltr" />
        </div>
        <Field label={t("Address")} name="address" defaultValue={known?.address} maxLength={200} />
        {member && open.length > 1 && can(me, "customers.manage") && <Select label={t("Branch")} name="branchId" defaultValue={member.branchId} options={open} />}
      </Form>
    </Dialog>
  );
}

// ---- Measurements

const names: Record<Measure, string> = { weight: "Weight, kg", bodyFat: "Body fat, %", chest: "Chest, cm", waist: "Waist, cm", hips: "Hips, cm", arm: "Arm, cm", thigh: "Thigh, cm" };

function Measurements({ memberId }: { memberId: string }) {
  const { t } = useLang();
  const toast = useToast();
  const today = useWhen().today();
  const rows = useLoad<Measurement[]>(`/members/${memberId}/measurements`);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Measurement>();
  const id = useRef(newId());
  const close = () => { setAdding(false); setRemoving(undefined); void rows.reload(); };
  return (
    <>
      <div className="title"><h2>{t("Measurements")}</h2><button type="button" onClick={() => { id.current = newId(); setAdding(true); }}>{t("Add measurements")}</button></div>
      <Loaded from={rows}>{(all) => {
        const shown = measures.filter((k) => all.some((m) => m[k] !== null));
        return all.length === 0 ? <p className="quiet">{t("Measure them on their first day, so there is something to compare with.")}</p> : (
          <div className="scroll" tabIndex={0} role="region" aria-label={t("Measurements")}><table className="ledger rows">
            <thead><tr><th>{t("Date")}</th>{shown.map((k) => <th key={k} className="end">{t(names[k])}</th>)}<th>{t("Note")}</th><th>{t("Change")}</th></tr></thead>
            <tbody>{all.toReversed().map((m) => (
              <tr key={m.id}><td><Day value={m.takenOn} /></td>
                {shown.map((k) => {
                  const first = all.find((x) => x[k] !== null)!;
                  const change = m[k] === null || first === m ? null : m[k] - first[k]!;
                  return <td key={k} className="end"><bdi dir="ltr" className="num">{m[k] === null ? "–" : formatDecimal(m[k], 3)}</bdi>
                    {change !== null && <small className="change"><bdi dir="ltr" className="num">{change > 0 ? "+" : ""}{formatDecimal(change, 3)}</bdi></small>}</td>;
                })}
                <td><bdi>{m.note}</bdi></td>
                <td><button type="button" onClick={() => setRemoving(m)}>{t("Remove")}</button></td></tr>
            ))}</tbody>
          </table></div>
        );
      }}</Loaded>
      {(rows.data?.length ?? 0) > 1 && <p className="hint">{t("The small number is the change since the first time it was measured.")}</p>}
      {adding && (
        <Dialog title={t("Add measurements")} onClose={close}>
          <Form submit={t("Save")} onSubmit={async (data) => {
            const values = Object.fromEntries(measures.map((k) => {
              const typed = String(data.get(k)).trim();
              const n = typed === "" ? null : parseDecimal(typed, 3);
              if (typed !== "" && !n) throw new Error("Enter a number like 82 or 82.5");
              return [k, n];
            }));
            if (Object.values(values).every((n) => n === null)) throw new Error("Enter at least one measurement");
            await api("POST", `/members/${memberId}/measurements`, { id: id.current, takenOn: data.get("takenOn"), note: data.get("note"), ...values });
            close();
          }}>
            <Field label={t("Date")} name="takenOn" type="date" defaultValue={today} max={today} required />
            <div className="measures">{measures.map((k, i) => <Field key={k} label={t(names[k])} name={k} inputMode="decimal" dir="ltr" autoFocus={i === 0} />)}</div>
            <Field label={t("Note")} name="note" maxLength={200} />
          </Form>
        </Dialog>
      )}
      {removing && (
        <Dialog title={t("Remove these measurements?")} onClose={close}>
          <p>{t("Use this for a typing mistake. It can't be undone.")} <Day value={removing.takenOn} /></p>
          <Form submit={t("Remove")} onSubmit={async () => { await api("DELETE", `/measurements/${removing.id}`); toast(t("Removed")); close(); }}>{null}</Form>
        </Dialog>
      )}
    </>
  );
}
