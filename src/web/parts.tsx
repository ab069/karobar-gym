import { api, Loaded, useLang, useLoad, useSettings, useToast } from "karobar-core/ui";
import { useMemo } from "react";
import { type MemberRow, SOON, type Standing } from "../shared.ts";

const calendar = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
const showDay = (day: string) => calendar.format(new Date(`${day}T00:00:00Z`));
/** A date as people read it. */
export const Day = ({ value }: { value: string }) => <bdi dir="ltr" className="num">{showDay(value)}</bdi>;
/** A date to put inside a sentence, kept in one piece when the sentence is Urdu. */
export function useDayText() {
  const { lang } = useLang();
  return (day: string) => (lang === "ur" ? `\u2066${showDay(day)}\u2069` : showDay(day));
}
/** The time of day of a visit, in the shop. */
export function useTime() {
  const { timezone } = useSettings().settings;
  const format = useMemo(() => new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit" }), [timezone]);
  return (at: string) => format.format(new Date(at));
}
export const MemberNo = ({ value }: { value: number }) => <bdi dir="ltr" className="num">#{value}</bdi>;

/** Where a member stands, in one or two words. */
export function StandingTag({ of }: { of: Standing }) {
  const { t } = useLang();
  if (of.status === "ok") {
    return of.daysLeft > SOON ? <span className="tag paid">{t("Active")}</span>
      : <span className="tag wait">{of.daysLeft === 0 ? t("Last day") : t("{n} days left", { n: of.daysLeft })}</span>;
  }
  return <span className={of.status === "paused" || of.status === "upcoming" ? "tag wait" : "tag"}>{t(of.status)}</span>;
}

/** Copies text. navigator.clipboard is missing when the desk's tablets use plain http, so fall back to the old way. */
export function useCopy() {
  const { t } = useLang();
  const toast = useToast();
  return async (text: string) => {
    let copied = await (navigator.clipboard?.writeText(text).then(() => true, () => false) ?? false);
    if (!copied) {
      const area = Object.assign(document.createElement("textarea"), { value: text });
      const focused = document.activeElement as HTMLElement | null;
      document.body.append(area);
      area.select();
      copied = document.execCommand("copy");
      area.remove();
      focused?.focus();
    }
    toast(t(copied ? "Copied. Paste it in WhatsApp." : "This browser did not allow copying"));
  };
}

/** The one member a search finds, or undefined. Asks the server for exactly this text, so an older answer is never used. */
export async function onlyMatch(text: string): Promise<MemberRow | undefined> {
  const rows = await api<MemberRow[]>("GET", `/members?q=${encodeURIComponent(text)}`);
  return rows.length === 1 ? rows[0] : undefined;
}

export function Matches({ q, onPick }: { q: string; onPick: (member: MemberRow) => void }) {
  const { t } = useLang();
  const found = useLoad<MemberRow[]>(`/members?q=${encodeURIComponent(q)}`);
  // An answer to what was typed before could put the wrong person under the finger.
  if (!found.fresh && !found.error) return <p className="quiet" role="status">{t("Loading")}</p>;
  return (
    <Loaded from={found}>{(rows) => rows.length === 0 ? <p className="quiet">{t("Nobody matches.")}</p> : (
      <ul className="matches">{rows.slice(0, 8).map((m) => (
        <li key={m.id}><button type="button" className="match" onClick={() => onPick(m)}>
          <span><bdi>{m.name}</bdi> <small><MemberNo value={m.number} /></small></span> <StandingTag of={m} />
        </button></li>
      ))}{rows.length > 8 && <li className="quiet">{t("More people match. Type more of the name, or the number.")}</li>}</ul>
    )}</Loaded>
  );
}
