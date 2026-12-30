import { can, type Branch, type Me } from "karobar-core/shared";
import { DayRange, Loaded, Money, ReportsScreen, Select, useLang, useLoad, useWhen } from "karobar-core/ui";
import { useState } from "react";
import { type GymReport, weekdays } from "../shared.ts";

export function ReportsPage({ me }: { me: Me }) {
  return <><ReportsScreen me={me} /><MembersReport me={me} /></>;
}

function MembersReport({ me }: { me: Me }) {
  const { t } = useLang();
  const today = useWhen().today();
  // A month says more about members than a day does.
  const [range, setRange] = useState({ from: `${today.slice(0, 8)}01`, to: today });
  const [branch, setBranch] = useState("");
  const branches = useLoad<Branch[]>("/branches");
  const report = useLoad<GymReport>(`/gym-report?from=${range.from}&to=${range.to}${branch && `&branch=${branch}`}`);
  const fact = (label: string, hint: string, n: number) => <div><dt>{t(label)}<small>{t(hint)}</small></dt><dd className="num">{n}</dd></div>;
  return (
    <section>
      <div className="title"><h2>{t("Members")}</h2><div className="range">
        {can(me, "branches.all") && (branches.data?.length ?? 0) > 1 && <Select label={t("Branch")} value={branch} onChange={(e) => setBranch(e.target.value)}
          options={[["", t("All branches")], ...branches.data!.map((b) => [b.id, b.name] as const)]} />}
        <DayRange range={range} onChange={setRange} /></div></div>
      <Loaded from={report}>{(r) => (
        <>
          <div className="report">
            <dl className="ledger facts">
              {fact("Active members", "With a membership on the last of these days", r.active)}
              {fact("New", "Bought their first membership", r.joined)}
              {fact("Renewed", "Bought another one", r.renewed)}
              {fact("Lapsed", "Ended, and not renewed since", r.lapsed)}
              {fact("Visits", "Times someone checked in", r.visits)}
            </dl>
            <div><h3>{t("Income by plan")}</h3>{r.byPlan.length === 0 ? <p className="quiet">{t("No plans sold on these days.")}</p> : (
              <table className="ledger rows"><thead><tr><th>{t("Plan")}</th><th className="end">{t("Sold")}</th><th className="end">{t("Total")}</th></tr></thead>
                <tbody>{r.byPlan.map((p) => <tr key={p.name}><td><bdi>{p.name}</bdi></td><td className="end num">{p.sold}</td><td className="end"><Money value={p.total} /></td></tr>)}</tbody></table>
            )}<p className="hint">{t("With joining fees and tax, less refunds.")}</p></div>
          </div>
          <h3>{t("Busiest hours")}</h3>
          {r.busy.length === 0 ? <p className="quiet">{t("Nobody checked in on these days.")}</p> : <Busy of={r.busy} />}
        </>
      )}</Loaded>
    </section>
  );
}

/** Visits by hour and weekday. The darker the square, the busier; the number is there too. */
function Busy({ of }: { of: GymReport["busy"] }) {
  const { t } = useLang();
  const hours = of.map((b) => b.hour);
  const [first, last, most] = [Math.min(...hours), Math.max(...hours), Math.max(...of.map((b) => b.visits))];
  const count = new Map(of.map((b) => [`${b.weekday} ${b.hour}`, b.visits]));
  return (
    <div className="scroll" tabIndex={0} role="region" aria-label={t("Busiest hours")}><table className="ledger rows busy">
      <thead><tr><th>{t("Time")}</th>{weekdays.map((d) => <th key={d}>{t(d)}</th>)}</tr></thead>
      <tbody>{Array.from({ length: last - first + 1 }, (_, i) => first + i).map((hour) => (
        <tr key={hour}><th scope="row"><bdi dir="ltr" className="num">{String(hour).padStart(2, "0")}:00</bdi></th>
          {weekdays.map((d, i) => {
            const n = count.get(`${i + 1} ${hour}`) ?? 0;
            return <td key={d} className={`num heat${Math.ceil((n / most) * 4)}`}>{n || ""}</td>;
          })}</tr>
      ))}</tbody>
    </table></div>
  );
}
