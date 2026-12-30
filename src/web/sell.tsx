import { discountNeedsManager, can, formatDecimal, parseDecimal, type Customer, type Sale, type Shift, type Me } from "karobar-core/shared";
import { api, Checkout, Dialog, Field, Loaded, Money, Select, useLang, useLoad, useMoney, useSettings, useWhen } from "karobar-core/ui";
import { useState } from "react";
import { addDays, freeFrom, lastDay, live, type Member, owesJoiningFee, type Plan, planBill, pricePlan } from "../shared.ts";
import { Day, useDayText } from "./parts.tsx";

/** Sells a plan to a member: which one, from when, and how it is paid. */
export function SellPlan({ me, memberId, onClose }: { me: Me; memberId: string; onClose: (sold: boolean) => void }) {
  const { t } = useLang();
  const plans = useLoad<Plan[]>("/plans");
  const member = useLoad<Member>(`/members/${memberId}`);
  const account = useLoad<{ customer: Customer }>(`/customers/${memberId}`);
  const reload = () => { void plans.reload(); void member.reload(); void account.reload(); };
  return (
    <Dialog title={t("Sell a plan")} onClose={() => onClose(false)}>
      <Loaded from={member}>{(m) => <Loaded from={account}>{({ customer }) => <Loaded from={plans}>{(all) => {
        const visiting = m.branchId !== me.branchId;
        const usable = visiting ? all.filter((p) => p.everyBranch) : all;
        return (<>
          {visiting && <p className="hint">{t("They belong to another branch, so only plans for every branch can be sold here. For any other plan, a manager has to move them to this branch first.")}</p>}
          {usable.length > 0 ? <Choose me={me} member={m} customer={customer} plans={usable} onSold={() => onClose(true)} onBack={reload} />
            : <p className="quiet">{t(visiting ? "No plan is for every branch yet." : "No plans yet. A manager can add them on the Plans page.")}</p>}
        </>);
      }}</Loaded>}</Loaded>}</Loaded>
    </Dialog>
  );
}

function Choose({ me, member, customer, plans, onSold, onBack }: {
  me: Me; member: Member; customer: Customer; plans: Plan[]; onSold: () => void; onBack: () => void;
}) {
  const { t } = useLang();
  const money = useMoney();
  const day = useDayText();
  const today = useWhen().today();
  const { settings } = useSettings();
  const shift = useLoad<{ shift: Shift | null }>("/shift");
  const bought = live(member.memberships);
  // The plan they had last time is the likeliest one.
  const [planId, setPlanId] = useState(bought.at(-1)?.planId);
  const plan = plans.find((p) => p.id === planId) ?? plans[0]!;
  const free = freeFrom(member.memberships);
  const next = free && free > today ? free : today;
  const [typedStart, setStart] = useState("");
  const start = typedStart && (!free || typedStart >= free) ? typedStart : next;
  const [discountText, setDiscountText] = useState("");
  const [paying, setPaying] = useState(false);

  const withFee = owesJoiningFee(member.memberships);
  const full = pricePlan(plan, withFee, 0, settings.pricesIncludeTax);
  const discount = discountText.trim() === "" ? 0 : parseDecimal(discountText, 2);
  const problem = discount === null || discount > full.subtotal ? "Enter a discount no larger than the bill"
    : discountNeedsManager(discount, full.subtotal) && !can(me, "sales.discount") ? "A discount this large needs a manager"
      : lastDay(start, plan) < today ? "Choose a start date that leaves days to use, within a year from now" : null;
  const bill = problem ? full : pricePlan(plan, withFee, discount!, settings.pricesIncludeTax);

  return (
    <div className="form">
      {free && free > today && <p>{t("Already paid up to {day}. A new membership starts the day after.", { day: day(addDays(free, -1)) })}</p>}
      <Select label={t("Plan")} value={plan.id} onChange={(e) => setPlanId(e.target.value)} options={plans.map((p) => [p.id, `${p.name}, ${money(p.price)}`])} />
      <div className="pair">
        <Field label={t("Starts on")} type="date" value={start} min={free ?? undefined} required onChange={(e) => setStart(e.target.value)} />
        <Field label={t("Discount")} value={discountText} inputMode="decimal" dir="ltr" placeholder="0" onChange={(e) => setDiscountText(e.target.value)} />
      </div>
      <dl className="ledger facts">
        <div><dt>{t("Last day")}</dt><dd><Day value={lastDay(start, plan)} /></dd></div>
        {planBill(plan, withFee).slice(1).map((l) => <div key={l.name}><dt>{t(l.name)}<small>{t("Paid once")}</small></dt><dd><Money value={l.price} /></dd></div>)}
        {bill.discount > 0 && <div><dt>{t("Discount")}</dt><dd><Money value={-bill.discount} /></dd></div>}
        {bill.tax > 0 && <div><dt>{t(settings.pricesIncludeTax ? "Tax included" : "Tax")} <small className="num">{formatDecimal(plan.taxRate, 3)}%</small></dt><dd><Money value={bill.tax} /></dd></div>}
        <div className="grand"><dt>{t("Total")}</dt><dd><Money value={bill.total} /></dd></div>
      </dl>
      <p className="short" role="alert">{problem && t(problem)}</p>
      {shift.data?.shift === null && <p className="hint">{t("Your drawer is closed. To take cash, open it on the Drawer page first.")}</p>}
      <button type="button" className="pay" disabled={!!problem} onClick={() => setPaying(true)}>{t("Take payment")}</button>
      {paying && <Checkout total={bill.total} customer={customer} onClose={(sale) => {
        setPaying(false);
        // Whatever stopped it, such as a new price or another desk selling the same days, show what is true now.
        if (sale) onSold(); else onBack();
      }} send={(paid) => api<Sale>("POST", `/members/${member.id}/memberships`, { ...paid, planId: plan.id, startsOn: start, discount: bill.discount })} />}
    </div>
  );
}
