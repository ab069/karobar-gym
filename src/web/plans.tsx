import { formatDecimal } from "karobar-core/shared";
import { api, Dialog, edited, Field, Form, Loaded, Money, newId, readMoney, readNumber, Select, useLang, useLoad } from "karobar-core/ui";
import { useRef, useState } from "react";
import type { Plan } from "../shared.ts";

export function PlansScreen() {
  const { t } = useLang();
  const plans = useLoad<Plan[]>("/plans?all=1");
  const [editing, setEditing] = useState<Plan | "new">();
  return (
    <section>
      <div className="title"><h1>{t("Plans")}</h1><button type="button" className="primary" onClick={() => setEditing("new")}>{t("Add plan")}</button></div>
      <Loaded from={plans}>{(rows) => rows.length === 0 ? <p className="quiet">{t("Add what people can buy, such as a month, three months or a day.")}</p> : (
        <div className="scroll" tabIndex={0} role="region" aria-label={t("Plans")}><table className="ledger rows">
          <thead><tr><th>{t("Plan")}</th><th className="end">{t("Price")}</th><th className="end">{t("Joining fee")}</th><th>{t("Length")}</th><th>{t("Hours")}</th><th className="end">{t("Visits")}</th><th className="end">{t("Pause days")}</th></tr></thead>
          <tbody>{rows.map((p) => (
            <tr key={p.id}>
              <td><button type="button" className="link" onClick={() => setEditing(p)}><bdi>{p.name}</bdi></button> {!p.active && <span className="tag">{t("Not sold")}</span>} {p.everyBranch && <span className="tag wait">{t("Every branch")}</span>}</td>
              <td className="end"><Money value={p.price} /></td>
              <td className="end">{p.joiningFee > 0 ? <Money value={p.joiningFee} /> : "–"}</td>
              <td>{p.months ? t(p.months === 1 ? "1 month" : "{n} months", { n: p.months }) : t(p.days === 1 ? "1 day" : "{n} days", { n: p.days! })}</td>
              <td>{p.fromTime ? <bdi dir="ltr" className="num">{p.fromTime}–{p.toTime}</bdi> : t("All day")}</td>
              <td className="end num">{p.visitLimit ?? t("Any")}</td>
              <td className="end num">{p.freezeDays}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}</Loaded>
      {editing && <PlanForm plan={editing === "new" ? undefined : editing} onClose={() => { setEditing(undefined); void plans.reload(); }} />}
    </section>
  );
}

function PlanForm({ plan, onClose }: { plan: Plan | undefined; onClose: () => void }) {
  const { t } = useLang();
  const id = useRef(newId());
  return (
    <Dialog title={t(plan ? "Edit plan" : "Add plan")} onClose={onClose}>
      {plan && <p className="hint">{t("Changes are for memberships sold from now on. Those already sold stay as they were.")}</p>}
      <Form submit={t("Save")} onSubmit={async (data) => {
        const text = (name: string) => String(data.get(name)).trim();
        const length = Number(text("length"));
        const body = {
          name: text("name"), price: readMoney(data, "price"), joiningFee: readMoney(data, "joiningFee"), taxRate: readNumber(data, "taxRate"),
          months: text("unit") === "months" ? length : null, days: text("unit") === "days" ? length : null,
          fromTime: text("fromTime") || null, toTime: text("toTime") || null, visitLimit: text("visitLimit") ? Number(text("visitLimit")) : null,
          freezeDays: Number(text("freezeDays")), everyBranch: data.has("everyBranch"),
        };
        if (plan) {
          const changes = edited(plan, { ...body, active: data.has("active") });
          if (Object.keys(changes).length > 0) await api("PATCH", `/plans/${plan.id}`, changes);
        } else await api("POST", "/plans", { id: id.current, ...body });
        onClose();
      }}>
        <Field label={t("Name")} name="name" defaultValue={plan?.name} required maxLength={80} autoFocus placeholder={t("Monthly, mornings")} />
        <div className="pair">
          <Field label={t("Price")} name="price" inputMode="decimal" defaultValue={plan && formatDecimal(plan.price, 2)} required dir="ltr" />
          <Field label={t("Joining fee")} name="joiningFee" inputMode="decimal" defaultValue={formatDecimal(plan?.joiningFee ?? 0, 2)} required dir="ltr" />
        </div>
        <div className="pair">
          <Field label={t("Length")} name="length" type="number" min={1} max={1000} defaultValue={plan?.months ?? plan?.days ?? 1} required dir="ltr" />
          <Select label={t("Counted in")} name="unit" defaultValue={plan?.days ? "days" : "months"} options={[["months", t("Months")], ["days", t("Days")]]} />
        </div>
        <div className="pair">
          <Field label={t("From (optional)")} name="fromTime" type="time" defaultValue={plan?.fromTime ?? ""} />
          <Field label={t("To (optional)")} name="toTime" type="time" defaultValue={plan?.toTime ?? ""} />
        </div>
        <p className="hint">{t("Hours it can be used, such as mornings only. Leave both empty for all day.")}</p>
        <div className="pair">
          <Field label={t("Visits (optional)")} name="visitLimit" type="number" min={1} max={1000} defaultValue={plan?.visitLimit ?? ""} dir="ltr" />
          <Field label={t("Pause days")} name="freezeDays" type="number" min={0} max={365} defaultValue={plan?.freezeDays ?? 0} required dir="ltr" />
        </div>
        <p className="hint">{t("Leave visits empty for no limit. Pause days are the most the front desk can give in one membership.")}</p>
        <Field label={t("Tax %")} name="taxRate" inputMode="decimal" defaultValue={formatDecimal(plan?.taxRate ?? 0, 3)} dir="ltr" />
        <label className="check"><input type="checkbox" name="everyBranch" defaultChecked={plan?.everyBranch} />{t("Can be used in every branch")}</label>
        {plan && <label className="check"><input type="checkbox" name="active" defaultChecked={plan.active} />{t("Still sold")}</label>}
      </Form>
    </Dialog>
  );
}
