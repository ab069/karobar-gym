import { can, type Me } from "karobar-core/shared";
import { api, CustomerDialog, Loaded, Money, Problem, useLang, useLoad, useSettled } from "karobar-core/ui";
import { useEffect, useRef, useState } from "react";
import { type CheckIn, type Member, SOON, type Visit } from "../shared.ts";
import { MemberPage } from "./member.tsx";
import { Matches, MemberNo, onlyMatch, useDayText, useTime } from "./parts.tsx";
import { SellPlan } from "./sell.tsx";

export function CheckInScreen({ me }: { me: Me }) {
  const [open, setOpen] = useState<string>();
  return open ? <MemberPage me={me} id={open} onBack={() => setOpen(undefined)} /> : <Desk me={me} onOpen={setOpen} />;
}

function Desk({ me, onOpen }: { me: Me; onOpen: (memberId: string) => void }) {
  const { t } = useLang();
  const time = useTime();
  const visits = useLoad<Visit[]>("/visits", 20_000);
  const [typed, setTyped] = useState("");
  const [answer, setAnswer] = useState<CheckIn>();
  const [failed, setFailed] = useState<{ error: Error; retry: () => void }>();
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<"sell" | "account">();
  const box = useRef<HTMLInputElement>(null);
  /** Counts scans, so a slow answer can't replace the one for the person at the desk now. */
  const turn = useRef(0);
  const q = useSettled(typed.trim());

  const ask = async (send: () => Promise<CheckIn>) => {
    const mine = ++turn.current;
    // Empty at once, so the next card's number starts clean, and nobody reads the last person's answer.
    setTyped("");
    setAnswer(undefined);
    setFailed(undefined);
    setBusy(true);
    box.current?.focus();
    try {
      const reply = await send();
      if (mine === turn.current) setAnswer(reply);
    } catch (error) {
      if (mine === turn.current) setFailed({ error: error as Error, retry: () => void ask(send) });
    }
    if (mine === turn.current) setBusy(false);
    void visits.reload();
  };
  const checkIn = (who: { number: number } | { memberId: string }) => ask(() => api<CheckIn>("POST", "/checkins", who));
  /** Brings the money and days on the answer up to date without checking anyone in again. */
  const refresh = async (old: CheckIn) => {
    const mine = turn.current;
    setFailed(undefined);
    try {
      const now = await api<Member>("GET", `/members/${old.member.id}`);
      if (mine !== turn.current) return;
      const bought = old.in && now.status === "ok" && now.membership!.id !== old.membership?.id;
      setAnswer({ ...old, ...(bought ? { status: now.status, on: now.on, membership: now.membership } : {}),
        daysLeft: now.daysLeft, next: now.next, member: { ...old.member, balance: now.balance! } });
    } catch (error) {
      if (mine !== turn.current) return;
      // What it said about money may be wrong now.
      setAnswer(undefined);
      setFailed({ error: error as Error, retry: () => void refresh(old) });
    }
  };
  const enter = async () => {
    const text = typed.trim();
    if (!text) return;
    if (/^[1-9]\d{0,8}$/.test(text)) { await checkIn({ number: Number(text) }); return; }
    const member = await onlyMatch(text).catch(() => undefined);
    // Not a turn of its own until it finds someone, or it would throw away the answer to a scan still on its way.
    if (member && box.current?.value.trim() === text) await checkIn({ memberId: member.id });
  };
  useEffect(() => {
    const press = (e: KeyboardEvent) => {
      if (e.key !== "F2" || document.querySelector("dialog[open]")) return;
      e.preventDefault();
      box.current?.select();
    };
    window.addEventListener("keydown", press);
    return () => window.removeEventListener("keydown", press);
  }, []);
  // An open dialog blocks the page behind it, so the box can only take the next scan once it is gone.
  useEffect(() => { if (!dialog) box.current?.focus(); }, [dialog]);
  const close = () => setDialog(undefined);

  return (
    <section className="desk">
      <h1 className="sr-only">{t("Check-in")}</h1>
      <div className="desk-main">
        <input ref={box} type="search" className="search" autoFocus autoComplete="off" value={typed}
          aria-label={t("Scan a card, or type a number, name or phone")} placeholder={`${t("Scan a card, or type a number, name or phone")} (F2)`}
          onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void enter(); } }} />
        {typed.trim() !== "" ? q === typed.trim() && <Matches q={q} onPick={(m) => void checkIn({ memberId: m.id })} /> : (
          <>
            <div role="status" className="answer-area">
              {busy && <p className="answer quiet">{t("Checking")}</p>}
              {answer && <Answer of={answer} />}
            </div>
            {failed && <Problem error={failed.error} retry={failed.retry} />}
            {answer && <div className="actions">
              {!answer.in && answer.next?.canStart && <button type="button" className="primary" onClick={() => void ask(async () => {
                await api("POST", `/memberships/${answer.next!.id}/start`);
                return api<CheckIn>("POST", "/checkins", { memberId: answer.member.id });
              })}>{t("Start the paid one today")}</button>}
              {!answer.next && (["none", "expired", "used_up"].includes(answer.status) || (answer.status === "ok" && answer.daysLeft <= SOON)) && (
                <button type="button" className="primary" onClick={() => setDialog("sell")}>{t(answer.status === "none" ? "Sell a plan" : "Renew")}</button>
              )}
              {!answer.in && can(me, "visits.override") && <button type="button" onClick={() => void ask(() => api<CheckIn>("POST", `/members/${answer.member.id}/let-in`))}>{t("Let in anyway")}</button>}
              {answer.member.balance > 0 && <button type="button" onClick={() => setDialog("account")}>{t("Take money")}</button>}
              <button type="button" onClick={() => onOpen(answer.member.id)}>{t("Open their page")}</button>
            </div>}
            {answer && !answer.in && !can(me, "visits.override") && <p className="quiet">{t("A manager can let them in anyway.")}</p>}
          </>
        )}
      </div>
      <div className="came">
        <div className="title"><h2>{t("Came today")}</h2>{visits.data && <strong className="num">{visits.data.length}</strong>}</div>
        <Loaded from={visits}>{(rows) => rows.length === 0 ? <p className="quiet">{t("Nobody has come in yet today.")}</p> : (
          <div className="scroll" tabIndex={0} role="region" aria-label={t("Came today")}><table className="ledger rows">
            <thead><tr><th>{t("Time")}</th><th>{t("Member")}</th></tr></thead>
            <tbody>{rows.map((v) => (
              <tr key={v.id}><td><bdi dir="ltr" className="num">{time(v.at)}</bdi></td>
                <td><button type="button" className="link" onClick={() => onOpen(v.memberId)}><bdi>{v.name}</bdi></button> <small className="quiet"><MemberNo value={v.number} /></small>{" "}
                  {v.letIn && <span className="tag wait">{t("Let in by {name}", { name: v.staffName })}</span>}</td></tr>
            ))}</tbody>
          </table></div>
        )}</Loaded>
      </div>
      {dialog === "sell" && answer && <SellPlan me={me} memberId={answer.member.id} onClose={(sold) => {
        close();
        // They are standing at the desk, so check them in with what they just bought, unless they already are.
        if (sold) void (answer.in ? refresh(answer) : checkIn({ memberId: answer.member.id }));
      }} />}
      {dialog === "account" && answer && <CustomerDialog id={answer.member.id} me={me} onClose={() => { close(); void refresh(answer); }} />}
    </section>
  );
}

/** The answer in words big enough to read from the other side of the desk. */
function Answer({ of }: { of: CheckIn }) {
  const { t } = useLang();
  const day = useDayText();
  const { membership: m, status } = of;
  const why = (): string => {
    switch (status) {
      case "expired": return t("Ended on {day}", { day: day(of.on!) });
      case "upcoming": return t("Starts on {day}", { day: day(of.on!) });
      case "paused": return t("Paused until {day}", { day: day(of.on!) });
      case "hours": return t("Only from {from} to {to}", { from: `\u2066${m!.fromTime}\u2069`, to: `\u2066${m!.toTime}\u2069` });
      case "used_up": return t("All {n} visits used", { n: m!.visitLimit! });
      case "other_branch": return t("This plan is for another branch");
      default: return t("No membership");
    }
  };
  const facts = [
    m?.planName,
    ...(status === "ok" ? [of.daysLeft === 0 ? t("Last day today") : t("{n} days left", { n: of.daysLeft })] : []),
    ...(of.next && status !== "upcoming" ? [t("Next one is paid, from {day}", { day: day(of.next.startsOn) })] : []),
    ...(status === "ok" && m?.visitLimit ? [t("{n} visits left", { n: Math.max(0, m.visitLimit - m.visits) })] : []),
  ].filter(Boolean);
  return (
    <div className={`answer ledger ${of.in ? "in" : "out"}`}>
      <p className="answer-who"><bdi>{of.member.name}</bdi> <small><MemberNo value={of.member.number} /></small></p>
      <p className="answer-word">{of.in ? t(of.again ? "Already checked in" : status === "ok" ? "Welcome" : "Let in") : why()}</p>
      {facts.length > 0 && <p className="answer-facts">{facts.map((f) => <span key={f}><bdi>{f}</bdi></span>)}</p>}
      {of.member.balance > 0 && <p className="answer-owes">{t("Owes")} <Money value={of.member.balance} /></p>}
    </div>
  );
}
