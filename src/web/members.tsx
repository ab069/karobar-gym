import { can, type Customer, type Me } from "karobar-core/shared";
import { api, CustomerDialog, Loaded, Money, Problem, useLang, useLoad, useSettings, useSettled, useToast } from "karobar-core/ui";
import { useState } from "react";
import { type MemberRow, SOON } from "../shared.ts";
import { MemberForm, MemberPage } from "./member.tsx";
import { Day, MemberNo, StandingTag, useCopy, useDayText } from "./parts.tsx";

const shows = [["all", "All"], ["active", "Active"], ["soon", "Ending soon"], ["lapsed", "Lapsed"]] as const;
type Show = (typeof shows)[number][0] | "others" | "removed";

export function MembersScreen({ me }: { me: Me }) {
  const { t } = useLang();
  const [typed, setTyped] = useState("");
  const [show, setShow] = useState<Show>("all");
  const [open, setOpen] = useState<string>();
  const [adding, setAdding] = useState<true | Customer>();
  if (open) return <MemberPage me={me} id={open} onBack={() => setOpen(undefined)} />;
  return (
    <section>
      <div className="title"><h1>{t("Members")}</h1>
        {can(me, "members.write") && <button type="button" className="primary" onClick={() => setAdding(true)}>{t("Add member")}</button>}</div>
      <div className="filters">
        <input type="search" value={typed} onChange={(e) => setTyped(e.target.value)} aria-label={t("Number, name or phone")} placeholder={t("Number, name or phone")} />
        <div className="chips" role="group" aria-label={t("Show")}>
          {[...shows, ...(can(me, "members.write") ? [["others", "Not members"] as const] : []),
            ...(can(me, "customers.manage") ? [["removed", "Removed members"] as const] : [])].map(([id, label]) => (
            <button key={id} type="button" aria-pressed={show === id} onClick={() => setShow(id)}>{t(label)}</button>
          ))}
        </div>
      </div>
      {show === "others" ? <Others me={me} typed={typed} onJoin={setAdding} /> : <List me={me} typed={typed} show={show} onOpen={setOpen} />}
      {adding && <MemberForm me={me} customer={adding === true ? undefined : adding} onClose={() => setAdding(undefined)} onSaved={(id) => { setAdding(undefined); setOpen(id); }} />}
    </section>
  );
}

function List({ me, typed, show, onOpen }: { me: Me; typed: string; show: Exclude<Show, "others">; onOpen: (id: string) => void }) {
  const { t } = useLang();
  const day = useDayText();
  const copy = useCopy();
  const { settings } = useSettings();
  const toast = useToast();
  const [error, setError] = useState<Error>();
  const q = useSettled(typed.trim());
  const list = useLoad<MemberRow[]>(`/members?show=${show}&q=${encodeURIComponent(q)}`);
  const money = can(me, "customers.read");
  const chasing = show === "soon" || show === "lapsed";
  const message = (m: MemberRow) => {
    const { planName, endsOn } = m.membership!;
    return t(show === "soon" ? "Assalam-o-Alaikum {name}, your {plan} membership at {gym} ends on {day}. Renew at the desk to keep training."
      : "Assalam-o-Alaikum {name}, your {plan} membership at {gym} ended on {day}. We would be glad to see you back.", { name: m.name, plan: planName, gym: settings.shopName, day: day(endsOn) });
  };
  const bringBack = async (m: MemberRow) => {
    setError(undefined);
    try {
      await api("PATCH", `/customers/${m.id}`, { active: true });
      toast(t("{name} is a member again", { name: m.name }));
    } catch (e) { setError(e as Error); }
    await list.reload();
  };
  const empty = q ? "Nobody matches." : show === "soon" ? "Nobody's membership ends in the next {n} days." : show === "lapsed" ? "Nobody's membership has ended without a renewal."
    : show === "active" ? "Nobody has a membership today." : show === "removed" ? "Nobody was removed." : "Add your first member, then sell them a plan.";
  return (<>
    {error && <Problem error={error} />}
    <Loaded from={list}>{(rows) => rows.length === 0 ? <p className="quiet">{t(empty, { n: SOON })}</p> : (
      <>
        <div className="scroll" tabIndex={0} role="region" aria-label={t("Members")}><table className="ledger rows">
          <thead><tr><th>{t("Number")}</th><th>{t("Name")}</th>{money && <th>{t("Phone")}</th>}<th>{t("Plan")}</th><th>{t("Last day")}</th><th>{t("Now")}</th>
            {money && !chasing && <th className="end">{t("Owes")}</th>}{chasing && money && <th>{t("Remind")}</th>}{show === "removed" && <th>{t("Change")}</th>}</tr></thead>
          <tbody>{rows.map((m) => (
            <tr key={m.id}>
              <td><MemberNo value={m.number} /></td>
              <td>{show === "removed" ? <bdi>{m.name}</bdi> : <button type="button" className="link" onClick={() => onOpen(m.id)}><bdi>{m.name}</bdi></button>}</td>
              {money && <td><bdi dir="ltr" className="num">{m.phone}</bdi></td>}
              <td><bdi>{m.membership?.planName ?? "–"}</bdi></td>
              <td>{m.membership ? <Day value={m.membership.endsOn} /> : "–"}</td>
              <td><StandingTag of={m} /></td>
              {money && !chasing && <td className="end">{m.balance! > 0 && <Money value={m.balance!} />}</td>}
              {chasing && money && <td><button type="button" onClick={() => void copy(message(m))} aria-label={t("Copy a message for {name}", { name: m.name })}>{t("Copy message")}</button></td>}
              {show === "removed" && <td><button type="button" onClick={() => void bringBack(m)} aria-label={t("Bring {name} back", { name: m.name })}>{t("Bring back")}</button></td>}
            </tr>
          ))}</tbody>
        </table></div>
        {rows.length === 100 && <p className="quiet">{t("Showing the first {n}. Type a name to find the rest.", { n: rows.length })}</p>}
      </>
    )}</Loaded>
  </>);
}

/** Customers of the shop who are not members: their accounts, and a way to make them one. */
function Others({ me, typed, onJoin }: { me: Me; typed: string; onJoin: (customer: Customer) => void }) {
  const { t } = useLang();
  const q = useSettled(typed.trim());
  const others = useLoad<Customer[]>(`/members/others?q=${encodeURIComponent(q)}`);
  const [open, setOpen] = useState<string>();
  return (
    <>
      <Loaded from={others}>{(rows) => rows.length === 0 ? <p className="quiet">{t(q ? "Nobody matches." : "People who buy on account in the shop appear here until they join.")}</p> : (
        <>
          <div className="scroll" tabIndex={0} role="region" aria-label={t("Not members")}><table className="ledger rows">
            <thead><tr><th>{t("Name")}</th><th>{t("Phone")}</th><th className="end">{t("Owes")}</th><th>{t("Join")}</th></tr></thead>
            <tbody>{rows.map((c) => (
              <tr key={c.id}><td><button type="button" className="link" onClick={() => setOpen(c.id)}><bdi>{c.name}</bdi></button></td>
                <td><bdi dir="ltr" className="num">{c.phone}</bdi></td><td className="end"><Money value={c.balance} /></td>
                <td><button type="button" onClick={() => onJoin(c)} aria-label={t("Make {name} a member", { name: c.name })}>{t("Make a member")}</button></td></tr>
            ))}</tbody>
          </table></div>
          {rows.length === 100 && <p className="quiet">{t("Showing the first {n}. Type a name to find the rest.", { n: rows.length })}</p>}
        </>
      )}</Loaded>
      {open && <CustomerDialog id={open} me={me} onClose={() => { setOpen(undefined); void others.reload(); }} />}
    </>
  );
}
