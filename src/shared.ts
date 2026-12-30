import { priceCart, QTY } from "karobar-core/shared";

// ---- Days. Always "YYYY-MM-DD" in the shop's own time zone, counted in UTC so no clock change can move one.

const utc = (day: string) => Date.parse(`${day}T00:00:00Z`);
export const addDays = (day: string, n: number) => new Date(utc(day) + n * 86_400_000).toISOString().slice(0, 10);
/** Whole days from one day to another. */
export const daysBetween = (from: string, to: string) => Math.round((utc(to) - utc(from)) / 86_400_000);
/** Monday is 1, Sunday is 7. */
export const weekdayOf = (day: string) => new Date(utc(day)).getUTCDay() || 7;
export const weekdays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;

export interface Length { days: number | null; months: number | null }
/**
 * The last day of a plan that starts on `start`. A month runs to the day before the same date of the next
 * one, or to the last day of a month too short to have that date: 31 January to 28 February, 15 March to 14 April.
 */
export function lastDay(start: string, { days, months }: Length): string {
  if (months === null) return addDays(start, days! - 1);
  const [year, month, day] = start.split("-").map(Number) as [number, number, number];
  const longest = new Date(Date.UTC(year, month + months, 0)).getUTCDate();
  // Day 0 is the last day of the month before.
  return new Date(Date.UTC(year, month - 1 + months, Math.min(day - 1, longest))).toISOString().slice(0, 10);
}

/** Hours are "HH:MM", up to but not including the end. An end before the start runs past midnight. */
export function withinHours(time: string, from: string | null, to: string | null): boolean {
  if (from === null || to === null) return true;
  return from < to ? time >= from && time < to : time >= from || time < to;
}

// ---- Plans and memberships

export interface Plan extends Length {
  id: string; name: string; price: number; joiningFee: number; taxRate: number; fromTime: string | null; toTime: string | null;
  visitLimit: number | null;
  /** The most days a membership can be paused without a manager. */
  freezeDays: number;
  /** False when it may be used only in the member's own branch. */
  everyBranch: boolean;
  active: boolean;
}
export interface Freeze { id: string; startsOn: string; endsOn: string; reason: string }
export interface Membership {
  id: string; planId: string; planName: string; startsOn: string; endsOn: string; fromTime: string | null; toTime: string | null;
  visitLimit: number | null; freezeDays: number; everyBranch: boolean; cancelledAt: string | null; cancelReason: string;
  /** Times they came on it, and the last day they did. */
  visits: number; lastVisitOn: string | null;
  freezes: Freeze[];
  /** Only sent to staff who handle money: the receipt that paid for it. */
  price?: number; saleNumber?: number; soldAt?: string;
  /** With them too: whether a joining fee was paid with it and not refunded since. */
  feeKept?: boolean;
}

/** The lines of a bill for a plan. The server charges these and the screen adds up the same ones. */
export function planBill(plan: Pick<Plan, "name" | "price" | "joiningFee" | "taxRate">, withFee: boolean) {
  const line = (name: string, price: number) => ({ name, unit: "", qty: QTY, price, taxRate: plan.taxRate });
  return [line(plan.name, plan.price), ...(withFee && plan.joiningFee > 0 ? [line("Joining fee", plan.joiningFee)] : [])];
}
export const pricePlan = (plan: Parameters<typeof planBill>[0], withFee: boolean, discount: number, pricesIncludeTax: boolean) =>
  priceCart(planBill(plan, withFee), discount, pricesIncludeTax);

/** The joining fee is paid once: not again after a membership is cancelled, but again once it was refunded. */
export const owesJoiningFee = (all: Membership[]) => !all.some((m) => m.feeKept);

const byStart = (a: Membership, b: Membership) => (a.startsOn < b.startsOn ? -1 : 1);
export const live = (all: Membership[]) => all.filter((m) => !m.cancelledAt).toSorted(byStart);
export const usedUp = (m: Membership) => m.visitLimit !== null && m.visits >= m.visitLimit;

/**
 * The first day a new membership can start, or null if any day will do. It is the day after the last one ends,
 * or the day after the last visit once every visit it allowed is used.
 */
export function freeFrom(all: Membership[]): string | null {
  const last = live(all).at(-1);
  if (!last) return null;
  return addDays(usedUp(last) && last.lastVisitOn && last.lastVisitOn < last.endsOn ? last.lastVisitOn : last.endsOn, 1);
}

export const pausedDays = (m: Membership) => m.freezes.reduce((n, f) => n + daysBetween(f.startsOn, f.endsOn) + 1, 0);

export type Status = "ok" | "none" | "expired" | "upcoming" | "paused" | "other_branch" | "used_up" | "hours";
export interface Standing {
  status: Status;
  /** The day that explains the status: when it ended, starts, or the last day of a pause. */
  on: string | null;
  /** Days left after today, counting a renewal already bought. */
  daysLeft: number;
  membership: Membership | null;
  /** The next one, paid for but not begun. It can start today if nothing is left of the one before it. */
  next: { id: string; startsOn: string; canStart: boolean } | null;
}

/** Whether a member may come in at a time and place, and if not, why. Without a time, the hours of their plan are left out. */
export function standing(all: Membership[], homeBranch: string, at: { day: string; time: string | null; branchId: string }): Standing {
  const paid = live(all);
  const now = paid.find((m) => m.startsOn <= at.day && m.endsOn >= at.day);
  const later = paid.find((m) => m.startsOn > at.day);
  const next = later ? { id: later.id, startsOn: later.startsOn,
    canStart: (later.everyBranch || homeBranch === at.branchId) && (!now || (usedUp(now) && now.lastVisitOn! < at.day)) } : null;
  if (!now) {
    const last = later ?? paid.at(-1) ?? null;
    return { status: later ? "upcoming" : last ? "expired" : "none", on: later?.startsOn ?? last?.endsOn ?? null, daysLeft: 0, membership: last, next };
  }
  const until = paid.reduce((end, m) => (m.startsOn === addDays(end, 1) ? m.endsOn : end), now.endsOn);
  const pause = now.freezes.find((f) => f.startsOn <= at.day && f.endsOn >= at.day);
  const status = !now.everyBranch && homeBranch !== at.branchId ? "other_branch" : pause ? "paused"
    : usedUp(now) ? "used_up" : at.time === null || withinHours(at.time, now.fromTime, now.toTime) ? "ok" : "hours";
  return { status, on: status === "paused" ? pause!.endsOn : null, daysLeft: daysBetween(at.day, until), membership: now, next };
}

/** Whether a membership covers a class. `booked` is every day from today on which the member already has a place. */
export function covers(all: Membership[], homeBranch: string, at: { day: string; time: string; branchId: string }, booked: string[]): boolean {
  const { status, membership } = standing(all.map((m) => ({ ...m, visitLimit: null })), homeBranch, at);
  if (status !== "ok") return false;
  const { visitLimit, visits, lastVisitOn, startsOn, endsOn } = all.find((m) => m.id === membership!.id)!;
  // Each day with a place is a visit still to come, except a day they already came.
  const coming = new Set([...booked, at.day].filter((d) => d >= startsOn && d <= endsOn && d !== lastVisitOn));
  return visitLimit === null || visits + coming.size <= visitLimit;
}

/** A membership counts as ending soon from this many days before. */
export const SOON = 7;

// ---- Members and visits

export const sexes = ["", "female", "male", "other"] as const;
export type Sex = (typeof sexes)[number];
export interface MemberRow extends Standing {
  id: string; number: number; name: string; branchId: string; branchName: string;
  /** Only sent to staff who may see customers: the front desk, managers and the owner. */
  phone?: string; balance?: number;
}
export interface Member extends MemberRow {
  birthDate: string | null; sex: Sex; emergencyName: string; emergencyPhone: string; joinedOn: string; address?: string;
  /** Only sent to trainers, managers and the owner. */
  healthNote?: string;
  memberships: Membership[];
  recentVisits: { id: string; at: string; branchName: string; letIn: boolean }[];
}
export interface CheckIn extends Standing {
  member: { id: string; number: number; name: string; balance: number };
  /** True once the visit is recorded. */
  in: boolean;
  /** True when this card was already scanned a few minutes ago, so nothing new was recorded. */
  again: boolean;
}
export interface Visit { id: string; at: string; memberId: string; number: number; name: string; letIn: boolean; staffName: string }
/** Scanning a card again within this many minutes is the same visit. */
export const SAME_VISIT_MINUTES = 10;

export const measures = ["weight", "bodyFat", "chest", "waist", "hips", "arm", "thigh"] as const;
export type Measure = (typeof measures)[number];
export interface Measurement extends Record<Measure, number | null> { id: string; takenOn: string; staffName: string; note: string }

// ---- Classes

export interface GymClass {
  id: string; name: string; weekday: number; startsAt: string; minutes: number; trainerId: string; trainerName: string;
  room: string; places: number; active: boolean;
}
/** One class on one day. */
export interface Session extends GymClass { day: string; booked: number }
export interface Booking {
  id: string; memberId: string; number: number; name: string; cameAt: string | null;
  /** Only sent to those who may read health notes, for classes still to come, so a trainer sees it before the class starts. */
  healthNote?: string | null;
}
/** How far ahead a class can be booked. */
export const BOOK_AHEAD_DAYS = 28;

// ---- Reports

export interface GymReport {
  /** Members whose membership covers the last day of the range. */
  active: number;
  joined: number; renewed: number; lapsed: number; visits: number;
  byPlan: { name: string; sold: number; total: number }[];
  /** Visits by weekday (Monday is 1) and hour of the day. */
  busy: { weekday: number; hour: number; visits: number }[];
}
