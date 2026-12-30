import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { accessible, fitsPhone, send, shot, signIn, signOut } from "./helpers.ts";

test.describe.configure({ mode: "serial" });

const day = (offset: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi" }).format(new Date(Date.now() + offset * 86_400_000));
const read = async <T>(page: Page, path: string) => (await (await page.request.get(`/api${path}`)).json()) as T;
const link = (page: Page, name: string) => page.getByRole("navigation").getByRole("link", { name, exact: true }).click();
const numbers: Record<string, number> = {};
const ids: string[] = [];
const scan = async (page: Page, who: string) => {
  // What a scanner does: types the number and presses Enter.
  await page.getByRole("searchbox").pressSequentially(String(numbers[who]));
  await page.keyboard.press("Enter");
};

test.beforeAll(async ({ browser }) => {
  const page = await browser.newPage();
  await signIn(page, "owner");
  const settings = await read<object>(page, "/settings");
  await page.request.put("/api/settings", { data: { ...settings, shopName: "Sehat Gym, Gulberg", address: "Main Boulevard, Lahore", phone: "042 5550100" }, headers: { "x-karobar": "1" } });
  for (const [code, name, role] of [["nadia", "Nadia", "cashier"], ["imran", "Imran", "trainer"], ["sadia", "Sadia", "trainer"], ["farhan", "Farhan", "manager"]]) {
    await send(page, "/staff", { code, name, role, secret: "246810" });
  }
  await send(page, "/shift/open", { openingFloat: 0 });

  const plans: Record<string, string> = {};
  for (const [name, price, over] of [["Monthly", 600_000, { months: 1, joiningFee: 200_000, freezeDays: 7 }], ["Monthly, mornings", 400_000, { months: 1, fromTime: "06:00", toTime: "12:00", joiningFee: 200_000 }],
    ["12 visits", 350_000, { days: 45, visitLimit: 12 }], ["Three months, every branch", 1_600_000, { months: 3, everyBranch: true, freezeDays: 15 }], ["Day pass", 80_000, { days: 1 }]] as const) {
    plans[name] = randomUUID();
    await send(page, "/plans", { id: plans[name], name, price, joiningFee: 0, taxRate: 0, days: null, months: null, fromTime: null, toTime: null, visitLimit: null, freezeDays: 0, everyBranch: false, ...over });
  }
  const hours = ["06:20", "07:10", "07:45", "09:30", "17:15", "18:05", "18:40", "19:20", "20:10"];
  const people = [["Zainab Noor", "female", "Monthly", 0, 12], ["Bilal Aslam", "male", "Monthly", 24, 20], ["Kashif Raza", "male", "Monthly", 41, 9], ["Areeba Shah", "female", "12 visits", 12, 8],
    ["Danish Iqbal", "male", "Three months, every branch", 30, 18], ["Mehwish Anwar", "female", "Monthly", 27, 15], ["Saad Mirza", "male", "Monthly", 55, 11], ["Hira Saleem", "female", "Three months, every branch", 10, 9]] as const;
  for (const [i, [name, sex, plan, daysAgo, came]] of people.entries()) {
    const id = randomUUID();
    ids.push(id);
    await send(page, "/members", { id, name, sex, phone: `0300 55501${10 + i}`, birthDate: `199${i}-0${i + 1}-1${i}`, emergencyName: "Family", emergencyPhone: `0301 55502${10 + i}` });
    numbers[name] = (await read<{ number: number }>(page, `/members/${id}`)).number;
    const total = { "Monthly": 800_000, "12 visits": 350_000, "Three months, every branch": 1_600_000 }[plan];
    await send(page, `/members/${id}/memberships`, { id: randomUUID(), planId: plans[plan], startsOn: day(0), discount: 0, expectedTotal: total, payments: [{ method: i % 2 ? "card" : "cash", tendered: total }] });
    await send(page, "/test/past", { memberId: id, days: daysAgo, visits: Array.from({ length: came }, (_, n) => ({ daysAgo: n + 1, time: hours[(n * (i + 2) + i) % hours.length] })) });
  }
  const trainers = await read<{ id: string; name: string }[]>(page, "/trainers");
  const trainer = (name: string) => trainers.find((x) => x.name === name)!.id;
  for (const [name, weekday, startsAt, who, room, places] of [["Yoga", 1, "07:00", "Sadia", "Studio", 12], ["Spin", 1, "18:30", "Imran", "Cycle room", 10], ["Boxing", 2, "19:00", "Imran", "Ring", 8], ["Zumba", 3, "17:00", "Sadia", "Studio", 20],
    ["Yoga", 4, "07:00", "Sadia", "Studio", 12], ["Strength", 5, "18:00", "Imran", "Main floor", 10], ["Boxing", 6, "11:00", "Imran", "Ring", 8], ["Stretch", 7, "09:00", "Sadia", "Studio", 15]] as const) {
    await send(page, "/classes", { id: randomUUID(), name, weekday, startsAt, minutes: 60, trainerId: trainer(who), room, places });
  }
  // Members 1, 5 and 8 have weeks left, so they can be booked on any of these days.
  for (const [i, c] of (await read<{ id: string; day: string }[]>(page, `/classes?from=${day(1)}`)).entries()) {
    for (const n of [0, 4, 7].slice(0, 1 + (i * 2) % 3)) await send(page, `/classes/${c.id}/bookings`, { id: randomUUID(), memberId: ids[n], day: c.day });
  }
  // One today with a single place, so it can fill up.
  await send(page, "/classes", { id: randomUUID(), name: "Private boxing", weekday: new Date(`${day(0)}T00:00:00Z`).getUTCDay() || 7, startsAt: "20:00", minutes: 45, trainerId: trainer("Imran"), room: "Ring", places: 1 });
  for (const [name, price, alias] of [["Mineral water 500ml", 6_000, "pani"], ["Whey protein, 1 scoop", 35_000, ""], ["Gym towel", 90_000, "tolia"], ["Shaker bottle", 120_000, ""]] as const) {
    await send(page, "/items", { name, alias, price, category: price < 40_000 ? "Drinks" : "Gear", barcode: null, unit: "pc", cost: 0, taxRate: 0, reorderLevel: 0, stock: 50_000 });
  }
  await page.close();
});

test("a day at the front desk", async ({ page }) => {
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/40[1349]/.test(m.text())) problems.push(m.text()); });
  await page.setViewportSize({ width: 1280, height: 800 });
  const dialog = page.getByRole("dialog");
  const answer = page.locator(".answer");

  await test.step("a member scans in", async () => {
    await signIn(page, "nadia");
    await expect(page.getByRole("navigation").getByRole("link")).toHaveText(["Check-in", "Members", "Classes", "Shop", "Sales", "Drawer"]);
    await expect(page.getByText("Nobody has come in yet today.")).toBeVisible();
    await accessible(page);
    await scan(page, "Zainab Noor");
    await expect(answer).toContainText("Welcome");
    await expect(answer).toContainText("Zainab Noor");
    await expect(answer).toContainText(/\d+ days left/);
    await expect(page.getByRole("row", { name: /Zainab Noor/ })).toHaveCount(1);
    await scan(page, "Zainab Noor");
    await expect(answer).toContainText("Already checked in");
    await expect(page.getByRole("row", { name: /Zainab Noor/ })).toHaveCount(1);
    await accessible(page);
    for (const name of ["Danish Iqbal", "Areeba Shah", "Hira Saleem"]) { await scan(page, name); await expect(answer).toContainText(name); }
    await scan(page, "Bilal Aslam");
    await expect(answer).toContainText("Bilal Aslam");
    await shot(page, "1-welcome");
  });

  await test.step("someone new joins, pays and comes in", async () => {
    await link(page, "Drawer");
    await page.getByLabel("Starting cash").fill("5000");
    await page.getByRole("button", { name: "Open drawer" }).click();
    await expect(page.getByRole("button", { name: "Close drawer" })).toBeVisible();
    await link(page, "Members");
    await accessible(page);
    await shot(page, "2-members");
    await page.getByRole("button", { name: "Add member" }).click();
    await dialog.getByLabel("Name", { exact: true }).fill("Hamza Tariq");
    await dialog.getByLabel("Phone", { exact: true }).fill("0321 5550142");
    await dialog.getByLabel("Birth date").fill("1998-04-12");
    await dialog.getByLabel("Sex").selectOption("male");
    await dialog.getByLabel("Emergency contact").fill("Tariq, father");
    await dialog.getByLabel("Their phone").fill("0321 5550100");
    await accessible(page);
    await shot(page, "3-new-member");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("heading", { name: /Hamza Tariq/ })).toContainText("No membership");
    numbers["Hamza Tariq"] = Number(/#(\d+)/.exec(await page.getByRole("heading", { name: /Hamza Tariq/ }).innerText())![1]);
    await expect(page.getByText("Health note")).toHaveCount(0);
    await page.getByRole("button", { name: "Sell a plan" }).click();
    await dialog.getByLabel("Plan").selectOption({ label: "Monthly, Rs 6,000" });
    await expect(dialog.locator(".grand")).toContainText("Rs 8,000");
    await dialog.getByLabel("Discount").fill("1000");
    await expect(dialog.getByRole("alert")).toContainText("needs a manager");
    await dialog.getByLabel("Discount").fill("500");
    await expect(dialog.locator(".grand")).toContainText("Rs 7,500");
    await accessible(page);
    await shot(page, "4-sell");
    await dialog.getByRole("button", { name: "Take payment" }).click();
    const pay = dialog.last();
    await pay.getByLabel("Cash received").fill("8000");
    await accessible(page);
    await pay.getByRole("button", { name: "Finish sale" }).click();
    await expect(pay).toContainText("Give change Rs 500");
    await expect(pay).toContainText("Joining fee");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("heading", { name: /Hamza Tariq/ })).toContainText("Active");
    await accessible(page);
    await shot(page, "5-member");
    await link(page, "Check-in");
    await scan(page, "Hamza Tariq");
    await expect(answer).toContainText("Welcome");
  });

  await test.step("an expired member is stopped, renews and is let in", async () => {
    await scan(page, "Kashif Raza");
    await expect(answer).toContainText("Ended on");
    await expect(page.getByRole("button", { name: "Let in anyway" })).toHaveCount(0);
    await expect(page.getByText("A manager can let them in anyway.")).toBeVisible();
    await accessible(page);
    await shot(page, "6-expired");
    await page.getByRole("button", { name: "Renew" }).click();
    await expect(dialog.getByLabel("Starts on")).toHaveValue(day(0));
    await expect(dialog.locator(".grand")).toContainText("Rs 6,000");
    await dialog.getByRole("button", { name: "Take payment" }).click();
    await dialog.last().getByRole("button", { name: "Finish sale" }).click();
    await expect(dialog.last()).toContainText("Payment taken");
    await page.keyboard.press("Escape");
    await expect(answer).toContainText("Welcome");
    await expect(page.getByRole("searchbox")).toBeFocused();
  });

  await test.step("a search by name waits for its own answer", async () => {
    await page.getByRole("searchbox").fill("mehwish");
    await page.keyboard.press("Enter");
    await expect(answer).toContainText("Mehwish Anwar");
    await page.getByRole("searchbox").fill("a");
    await expect(page.locator(".matches li")).not.toHaveCount(0);
    await accessible(page);
    await shot(page, "7-search");
    await page.getByRole("searchbox").fill("");
  });

  await test.step("a membership is paused", async () => {
    await link(page, "Members");
    await page.getByRole("button", { name: "Hira Saleem" }).click();
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    await expect(dialog.getByLabel("First day away")).toHaveValue(day(1));
    await dialog.getByLabel("How many days").fill("20");
    await expect(dialog).toContainText("The plan allows 15 more days");
    await accessible(page);
    await dialog.getByRole("button", { name: "Pause" }).click();
    await expect(dialog.getByRole("alert")).toContainText("A manager can allow it");
    await dialog.getByLabel("How many days").fill("10");
    await dialog.getByLabel("Reason").fill("Travelling to Karachi");
    await shot(page, "8-pause");
    await dialog.getByRole("button", { name: "Pause" }).click();
    await expect(page.getByRole("row", { name: /Three months/ })).toContainText("Travelling to Karachi");
    await expect(page.getByRole("button", { name: "Cancel Three months, every branch" })).toHaveCount(0);
  });

  await test.step("a class fills up", async () => {
    await link(page, "Classes");
    await expect(page.getByRole("heading", { name: /^Today/ })).toBeVisible();
    await accessible(page);
    await expect(page.getByText("Paused", { exact: true })).toHaveCount(0);
    await shot(page, "9-classes");
    await page.getByRole("button", { name: /Private boxing/ }).first().click();
    await dialog.getByLabel("Book someone in").fill("hamza");
    await dialog.getByRole("button", { name: /Hamza Tariq/ }).click();
    await expect(dialog).toContainText("1 of 1 booked");
    await expect(dialog).toContainText("This class is full");
    await expect(dialog.getByLabel("Book someone in")).toHaveCount(0);
    await dialog.getByRole("button", { name: "Hamza Tariq came" }).click();
    await expect(dialog.getByRole("button", { name: "Hamza Tariq came" })).toHaveAttribute("aria-pressed", "true");
    await accessible(page);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: /Private boxing/ }).first()).toContainText("Full");
  });

  await test.step("the shop sells water", async () => {
    await link(page, "Shop");
    await page.getByRole("button", { name: /Mineral water/ }).click();
    await page.getByRole("button", { name: /Take payment/ }).click();
    await dialog.getByRole("button", { name: "Finish sale" }).click();
    await expect(dialog).toContainText("Payment taken");
    await page.keyboard.press("Escape");
    await signOut(page);
  });
  expect(problems).toEqual([]);
});

test("a trainer sees what they need, and no money or phone numbers", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await signIn(page, "imran");
  await expect(page.getByRole("navigation").getByRole("link")).toHaveText(["Members", "Classes"]);
  await expect(page.getByRole("columnheader")).toHaveText(["Number", "Name", "Plan", "Last day", "Now"]);
  await page.getByRole("button", { name: "Hamza Tariq" }).click();
  await expect(page.getByText("0321 5550100")).toBeVisible();
  await expect(page.getByText("0321 5550142")).toHaveCount(0);
  await expect(page.getByText(/Rs/)).toHaveCount(0);
  await page.getByRole("button", { name: "Add a note" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("What a trainer must know").fill("Bad left knee, no jumping");
  await accessible(page);
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Bad left knee, no jumping")).toBeVisible();
  for (const [when, weight, waist] of [[day(-60), "88.5", "98"], [day(-30), "86", "96.5"], [day(0), "83.2", "93"]] as const) {
    await page.getByRole("button", { name: "Add measurements" }).click();
    await dialog.getByLabel("Date").fill(when);
    await dialog.getByLabel("Weight, kg").fill(weight);
    await dialog.getByLabel("Waist, cm").fill(waist);
    if (when === day(0)) await accessible(page);
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toHaveCount(0);
  }
  await expect(page.getByRole("row", { name: /83\.2/ })).toContainText("−5.3");
  await accessible(page);
  await page.getByRole("heading", { name: "Measurements" }).scrollIntoViewIfNeeded();
  await shot(page, "10-trainer");
  await page.getByRole("button", { name: "Remove" }).last().click();
  await accessible(page);
  await page.keyboard.press("Escape");
  await link(page, "Classes");
  await expect(page.getByRole("button", { name: /Private boxing/ }).first()).toBeVisible();
  await accessible(page);
  await page.getByRole("button", { name: /Private boxing/ }).first().click();
  await expect(dialog).toContainText("Bad left knee, no jumping");
  await accessible(page);
  await shot(page, "11-roster");
});

test("a manager lets someone in, chases renewals and cancels", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signIn(page, "farhan");
  await scan(page, "Saad Mirza");
  await expect(page.locator(".answer")).toContainText("Ended on");
  await page.getByRole("button", { name: "Let in anyway" }).click();
  await expect(page.locator(".answer-word")).toHaveText("Let in");
  await expect(page.getByRole("row", { name: /Saad Mirza/ })).toContainText("Let in by Farhan");

  await link(page, "Members");
  await page.getByRole("button", { name: "Lapsed" }).click();
  await expect(page.getByRole("row", { name: /Saad Mirza/ })).toBeVisible();
  await page.getByRole("button", { name: "Ending soon" }).click();
  await expect(page.getByRole("row", { name: /Bilal Aslam/ })).toBeVisible();
  await accessible(page);
  await shot(page, "12-soon");
  await page.evaluate(() => { document.addEventListener("copy", () => { (window as unknown as { copied: string }).copied = (document.activeElement as HTMLTextAreaElement).value; }); Object.defineProperty(navigator, "clipboard", { value: undefined }); });
  await page.getByRole("button", { name: "Copy a message for Bilal Aslam" }).click();
  await expect(page.getByText("Copied.")).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { copied: string }).copied)).toMatch(/^Assalam-o-Alaikum Bilal Aslam, your Monthly membership at Sehat Gym, Gulberg ends on \d+ \w+ \d{4}\. Renew/);

  await page.getByRole("button", { name: "Not members" }).click();
  await expect(page.getByText("People who buy on account")).toBeVisible();
  await send(page, "/customers", { id: randomUUID(), name: "Waleed Khalid", phone: "0300 5550190" });
  await page.getByLabel("Number, name or phone").fill("waleed");
  await expect(page.getByRole("row", { name: /Waleed Khalid/ })).toBeVisible();
  await accessible(page);
  await page.getByLabel("Number, name or phone").fill("");
  await page.getByRole("button", { name: "All", exact: true }).click();
  await page.getByRole("button", { name: "Danish Iqbal" }).click();
  const dialog = page.getByRole("dialog");
  await page.getByRole("button", { name: "Cancel Three months, every branch" }).click();
  await expect(dialog).toContainText("Nothing is paid back by cancelling");
  await expect(dialog).toContainText(/refund receipt .*#\d+/);
  await accessible(page);
  await shot(page, "13-cancel");
  await dialog.getByLabel("Reason").fill("Moving to Multan");
  await dialog.getByRole("button", { name: "Cancel without a refund" }).click();
  await expect(page.getByRole("row", { name: /Three months/ })).toContainText("Moving to Multan");

  await link(page, "Plans");
  await accessible(page);
  await shot(page, "14-plans");
  await page.getByRole("button", { name: "Monthly, mornings" }).click();
  await expect(dialog.getByLabel("To (optional)")).toHaveValue("12:00");
  await accessible(page);
  await shot(page, "15-plan");
  await page.keyboard.press("Escape");

  await link(page, "Classes");
  await page.getByRole("button", { name: "Add class" }).click();
  await accessible(page);
  await page.keyboard.press("Escape");

  await link(page, "Reports");
  await page.getByLabel("From").last().fill(day(-30));
  await expect(page.locator(".busy .heat4").first()).toBeVisible();
  await accessible(page);
  await shot(page, "16-reports");
  await expect(page.getByText("Cancelled", { exact: true })).toHaveCount(0);
  await page.setViewportSize({ width: 1280, height: 1230 });
  await page.mouse.wheel(0, 5_000);
  await page.getByLabel("From").last().blur();
  await shot(page, "17-busy");

  await link(page, "Activity");
  await expect(page.getByRole("row", { name: /Let someone in anyway/ })).toContainText("Membership ended");
  await expect(page.getByRole("row", { name: /Changed a health note/ })).not.toContainText("knee");
  await accessible(page);
});

test("a renewal paid just before the network drops is charged once", async ({ page, context }) => {
  await signIn(page, "farhan");
  await link(page, "Drawer");
  await page.getByLabel("Starting cash").fill("0");
  await page.getByRole("button", { name: "Open drawer" }).click();
  await expect(page.getByRole("button", { name: "Close drawer" })).toBeVisible();
  await link(page, "Members");
  await page.getByRole("button", { name: "Bilal Aslam" }).click();
  await page.getByRole("button", { name: "Renew" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Already paid up to");
  await context.route("**/memberships", async (route) => { await route.fetch(); await route.abort(); }, { times: 1 });
  await dialog.getByRole("button", { name: "Take payment" }).click();
  await dialog.last().getByRole("button", { name: "Finish sale" }).click();
  await expect(dialog.last().getByRole("alert")).toContainText("Can't reach the shop server");
  await dialog.last().getByRole("button", { name: "Finish sale" }).click();
  await expect(dialog.last()).toContainText("Payment taken");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("row", { name: /Monthly/ })).toHaveCount(2);
});

test("an answer that comes late never replaces the next person's", async ({ page, context }) => {
  await signIn(page, "nadia");
  let release = () => {};
  const held = new Promise<void>((go) => { release = go; });
  await context.route("**/api/checkins", async (route) => { const reply = await route.fetch(); await held; await route.fulfill({ response: reply }); }, { times: 1 });
  await scan(page, "Saad Mirza");
  await expect(page.getByText("Checking")).toBeVisible();
  await scan(page, "Zainab Noor");
  await expect(page.locator(".answer")).toContainText("Zainab Noor");
  release();
  await page.waitForTimeout(300);
  await expect(page.locator(".answer")).toContainText("Zainab Noor");
  await scan(page, "Saad Mirza");
  await expect(page.locator(".answer")).toContainText("Saad Mirza");
});

/** A member with memberships bought through the real routes, as if `days` ago. */
const seed = async (page: Page, name: string, plan: string, over: { days?: number; visits?: number; account?: boolean; next?: number } = {}) => {
  const plans = await read<{ id: string; name: string; price: number; joiningFee: number }[]>(page, "/plans");
  const { id: planId, price, joiningFee } = plans.find((p) => p.name === plan)!;
  const id = randomUUID();
  await send(page, "/members", { id, name, phone: "0300 5550170" });
  numbers[name] = (await read<{ number: number }>(page, `/members/${id}`)).number;
  const sell = (startsOn: string, total: number) => send(page, `/members/${id}/memberships`, { id: randomUUID(), planId, startsOn, discount: 0, expectedTotal: total,
    payments: [{ method: over.account ? "account" : "card", tendered: total }] });
  await sell(day(0), price + joiningFee);
  if (over.next) await sell(day(over.next), price);
  if (over.days || over.visits) await send(page, "/test/past", { memberId: id, days: over.days ?? 0, visits: Array.from({ length: over.visits ?? 0 }, (_, n) => ({ daysAgo: n + 1, time: "09:00" })) });
  return id;
};

test("the desk's answers when a plan is used up, out of hours, owing or just renewed", async ({ page, context }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signIn(page, "owner");
  const answer = page.locator(".answer");
  const dialog = page.getByRole("dialog");
  const hour = (offset: number) => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Karachi", hour: "2-digit", minute: "2-digit" }).format(new Date(Date.now() + offset * 3_600_000));
  const plan = { price: 300_000, joiningFee: 0, taxRate: 0, days: 30, months: null, fromTime: null, toTime: null, visitLimit: null, freezeDays: 0, everyBranch: false };
  await send(page, "/plans", { ...plan, id: randomUUID(), name: "Two visits", visitLimit: 2 });
  await send(page, "/plans", { ...plan, id: randomUUID(), name: "Not now", fromTime: hour(3), toTime: hour(5) });

  await test.step("the next one is already paid, so it starts today instead of a third sale", async () => {
    await seed(page, "Nida Farooq", "Two visits", { days: 5, visits: 2, next: 30 });
    await page.reload();
    await scan(page, "Nida Farooq");
    await expect(answer).toContainText("All 2 visits used");
    await expect(answer).toContainText("Next one is paid, from");
    await expect(page.getByRole("button", { name: "Renew" })).toHaveCount(0);
    await accessible(page);
    await shot(page, "21-used-up");
    await page.getByRole("button", { name: "Start the paid one today" }).click();
    await expect(answer).toContainText("Welcome");
    await expect(answer).toContainText("1 visits left");
  });

  await test.step("used up with nothing paid, and out of hours", async () => {
    await seed(page, "Omar Siddiqui", "Two visits", { days: 5, visits: 2 });
    await scan(page, "Omar Siddiqui");
    await expect(answer).toContainText("All 2 visits used");
    await expect(page.getByRole("button", { name: "Renew" })).toBeVisible();
    await seed(page, "Sana Javed", "Not now");
    await scan(page, "Sana Javed");
    await expect(answer).toContainText(`Only from`);
    await expect(answer).toContainText(hour(3).slice(0, 2));
    await accessible(page);
    await shot(page, "22-hours");
  });

  await test.step("a renewal after they were let in doesn't check them in again", async () => {
    await seed(page, "Usman Tahir", "Monthly", { days: 25 });
    await scan(page, "Usman Tahir");
    await expect(answer).toContainText("Welcome");
    let checkins = 0;
    page.on("request", (r) => { if (r.url().endsWith("/api/checkins")) checkins++; });
    await page.getByRole("button", { name: "Renew" }).click();
    await dialog.getByRole("button", { name: "Take payment" }).click();
    await dialog.last().getByRole("button", { name: "Finish sale" }).click();
    await expect(dialog.last()).toContainText("Payment taken");
    await page.keyboard.press("Escape");
    await expect(answer).toContainText(/3\d days left/);
    await expect(answer).toContainText("Welcome");
    await expect(page.getByRole("button", { name: "Renew" })).toHaveCount(0);
    expect(checkins).toBe(0);
  });

  await test.step("what they owe goes once it is paid", async () => {
    await seed(page, "Faisal Mehmood", "Monthly", { account: true });
    await scan(page, "Faisal Mehmood");
    await expect(answer).toContainText("Owes Rs 8,000");
    await page.getByRole("button", { name: "Take money" }).click();
    await dialog.getByRole("button", { name: "Take money" }).click();
    await dialog.last().getByLabel("Amount").fill("8000");
    await dialog.last().getByRole("button", { name: "Save" }).click();
    await expect(dialog).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(answer).toContainText("Faisal Mehmood");
    await expect(answer).not.toContainText("Owes");
  });

  await test.step("a name that finds many people leaves the scan before it alone", async () => {
    let release = () => {};
    const held = new Promise<void>((go) => { release = go; });
    await context.route("**/api/checkins", async (route) => { const reply = await route.fetch(); await held; await route.fulfill({ response: reply }); }, { times: 1 });
    await scan(page, "Zainab Noor");
    await page.getByRole("searchbox").pressSequentially("a");
    const looked = page.waitForResponse((r) => r.url().includes("/members?q=a"));
    await page.keyboard.press("Enter");
    await looked;
    await expect(page.getByText("More people match.")).toBeVisible();
    await accessible(page);
    release();
    await page.getByRole("searchbox").fill("");
    await expect(answer).toContainText("Zainab Noor");
  });
});

test("saving a form that was open a while keeps what a colleague changed meanwhile", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signIn(page, "owner");
  const dialog = page.getByRole("dialog");
  const patch = async (path: string, data: object) => expect((await page.request.patch(`/api${path}`, { data, headers: { "x-karobar": "1" } })).status()).toBe(200);
  const save = async () => { await dialog.getByRole("button", { name: "Save" }).click(); await expect(dialog).toHaveCount(0); };
  const id = await seed(page, "Rabia Anjum", "Monthly");
  const branch = randomUUID().slice(0, 8);
  const { id: branchId } = await (await page.request.post("/api/branches", { data: { name: `Johar ${branch}` }, headers: { "x-karobar": "1" } })).json() as { id: string };

  await test.step("a member, whose branch has closed", async () => {
    await patch(`/members/${id}`, { branchId });
    await patch(`/branches/${branchId}`, { active: false });
    await link(page, "Members");
    await page.getByLabel("Number, name or phone").fill("Rabia");
    await page.getByRole("button", { name: "Rabia Anjum" }).click();
    await page.getByRole("button", { name: "Edit" }).click();
    await expect(dialog.getByLabel("Branch")).toHaveValue(branchId);
    await patch(`/members/${id}`, { phone: "0333 5550111" });
    await dialog.getByLabel("Address").fill("Model Town");
    await save();
    expect(await read(page, `/members/${id}`)).toMatchObject({ phone: "0333 5550111", address: "Model Town", branchId });
  });

  await test.step("a health note, where both are kept", async () => {
    await page.getByRole("button", { name: "Add a note" }).click();
    await page.request.put(`/api/members/${id}/health`, { data: { healthNote: "Asthma", was: "" }, headers: { "x-karobar": "1" } });
    const note = dialog.getByLabel("What a trainer must know");
    await note.fill("Bad back");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog.getByRole("alert")).toContainText("Someone else changed this note");
    await expect(dialog.locator(".note")).toHaveText("Asthma");
    await expect(note).toHaveValue("Bad back");
    await accessible(page);
    await note.fill("Asthma. Bad back");
    await save();
    await expect(page.locator(".note")).toHaveText("Asthma. Bad back");
  });

  await test.step("a plan", async () => {
    const plan = (await read<{ id: string; name: string }[]>(page, "/plans")).find((p) => p.name === "Two visits")!;
    await link(page, "Plans");
    await page.getByRole("button", { name: "Two visits" }).click();
    await patch(`/plans/${plan.id}`, { price: 350_000 });
    await dialog.getByLabel("Pause days").fill("4");
    await save();
    expect((await read<{ id: string }[]>(page, "/plans")).find((p) => p.id === plan.id)).toMatchObject({ price: 350_000, freezeDays: 4 });
  });

  await test.step("a class, whose trainer has left", async () => {
    const find = async () => (await read<{ id: string; name: string; day: string; trainerId: string }[]>(page, `/classes?from=${day(0)}`)).find((c) => c.name === "Stretch")!;
    const { id: classId, trainerId } = await find();
    await patch(`/staff/${trainerId}`, { active: false });
    await link(page, "Classes");
    await page.getByRole("button", { name: /Stretch/ }).click();
    await dialog.getByRole("button", { name: "Change this class" }).click();
    await expect(dialog.getByLabel("Trainer")).toHaveValue(trainerId);
    await patch(`/classes/${classId}`, { places: 9 });
    await dialog.getByLabel("Room (optional)").fill("Roof");
    await save();
    expect(await find()).toMatchObject({ places: 9, room: "Roof", trainerId });
    await patch(`/staff/${trainerId}`, { active: true });
  });
});

test("a member removed by mistake can be brought back", async ({ page }) => {
  await signIn(page, "farhan");
  const id = await seed(page, "Tariq Jamil", "Day pass");
  const { memberships: [pass] } = await read<{ memberships: { id: string }[] }>(page, `/members/${id}`);
  const dialog = page.getByRole("dialog");
  await link(page, "Members");
  await page.getByRole("button", { name: "Tariq Jamil" }).click();
  const remove = async () => {
    await page.getByRole("button", { name: "Account" }).click();
    await dialog.getByRole("button", { name: "Edit" }).click();
    await dialog.last().getByLabel("Active").uncheck();
    await dialog.last().getByRole("button", { name: "Save" }).click();
  };
  await remove();
  await expect(dialog.last().getByRole("alert")).toContainText("Cancel it before you remove them");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await send(page, `/memberships/${pass!.id}/cancel`, { reason: "Test" });
  await remove();
  await expect(dialog).toHaveCount(1);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page.getByRole("button", { name: "Hamza Tariq" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Tariq Jamil" })).toHaveCount(0);
  await page.getByRole("button", { name: "Removed members" }).click();
  await accessible(page);
  await page.getByRole("button", { name: "Bring Tariq Jamil back" }).click();
  await expect(page.getByText("Nobody was removed.")).toBeVisible();
  await page.getByRole("button", { name: "All", exact: true }).click();
  await expect(page.getByRole("button", { name: "Tariq Jamil" })).toBeVisible();
});

test("works in Urdu on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "nadia");
  await page.getByRole("button", { name: "اردو" }).click();
  await scan(page, "Zainab Noor");
  await expect(page.locator(".answer")).toContainText("Zainab Noor");
  await accessible(page);
  await shot(page, "18-urdu-desk");
  await page.getByRole("navigation").getByRole("link", { name: "ممبر" }).click();
  await page.getByRole("button", { name: "Hamza Tariq" }).click();
  await expect(page.getByRole("heading", { name: /Hamza Tariq/ })).toBeVisible();
  await accessible(page);
  await shot(page, "19-urdu-member");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole("navigation").getByRole("link", { name: "کلاسیں" }).click();
  await expect(page.getByRole("heading", { name: /^آج/ })).toBeVisible();
  await accessible(page);
  await shot(page, "20-urdu-classes");
});

test("fits a phone on every page, in both languages", async ({ page }) => {
  await signIn(page, "owner");
  await fitsPhone(page);
  await page.getByRole("button", { name: "اردو" }).click();
  await fitsPhone(page);
});
