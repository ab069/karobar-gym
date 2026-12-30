import { readFileSync } from "node:fs";
import { missingUrdu } from "karobar-core/testing";
import { urdu as core } from "karobar-core/ui";
import { expect, it } from "vitest";
import { sexes, weekdays } from "../src/shared.ts";
import { labels, urdu } from "../src/web/urdu.ts";

const screens = ["main", "checkin", "sell", "members", "member", "plans", "classes", "reports", "parts"].map((f) => `src/web/${f}.tsx`);

it("has Urdu for every phrase on screen", () => {
  expect(missingUrdu([...screens, "src/common.ts", "src/members.ts", "src/memberships.ts", "src/checkin.ts", "src/classes.ts"], urdu)).toEqual([]);
  expect([...Object.keys(labels), ...weekdays, ...sexes.filter(Boolean)].filter((key) => !Object.hasOwn(urdu, key))).toEqual([]);
});

it("has Urdu for sentences the database says, and for those that start with a name", () => {
  const raised = [...readFileSync("migrations/0001_gym.sql", "utf8").matchAll(/raise exception '([^']+)'/g)];
  const named = [...readFileSync("src/classes.ts", "utf8").matchAll(/\}: ([A-Z][^`]+)`/g)];
  expect([raised.length, named.length]).toEqual([1, 1]);
  expect([...raised, ...named].map((m) => m[1]!).filter((phrase) => !Object.hasOwn(urdu, phrase))).toEqual([]);
});

it("has Urdu for phrases that reach t() through a list or a function", () => {
  const source = screens.map((f) => readFileSync(f, "utf8")).join("\n");
  const phrases = [...source.matchAll(/"([A-Z][A-Za-z][^"]*)"/g)].map((m) => m[1]!);
  const notShown = ["GET", "POST", "PUT", "PATCH", "DELETE", "Enter", "Karobar Gym", "UTC"];
  expect(phrases.filter((p) => !notShown.includes(p) && !Object.hasOwn(urdu, p) && !Object.hasOwn(core, p))).toEqual([]);
});
