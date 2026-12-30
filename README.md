# Karobar Gym

Memberships and front desk for a gym or fitness club. It runs on one computer in the building and keeps working when the internet is down.

![The front desk: Kashif Raza's membership ended on 19 December, with Renew one press away](docs/check-in.png)

- **Check-in in a second**: scan a card or type a name, and read the answer from across the desk: welcome with the days left, or why not
- **Plans your way**: by days or calendar months, a joining fee, mornings only, a number of visits, one branch or every branch
- **Renewals that can't overlap**: one bought early starts the day after the current one ends, even when two desks sell it at once
- **Pauses** that move the last day, within the limit you set for each plan
- **Who is ending soon and who has left**, with a message ready to paste into WhatsApp
- **Classes** by the week, with a trainer, a room and places that never overbook
- **For trainers**: health notes and body measurements over time, and no money or members' phone numbers
- **Everything a till needs**: a shop for water and supplements, cash drawer, refunds, members on account, branches, reports, receipt printing
- **English and Urdu**, on a computer, tablet or phone

| The week's classes | Who comes, and when |
|---|---|
| <img src="docs/classes.png" width="420" alt="Seven days of classes with trainer, room and places booked"> | <img src="docs/reports.png" width="420" alt="New, renewed and lapsed members, income by plan, and visits by hour and weekday"> |

> **Early version (0.1).** Try it alongside your current system before you rely on it. Not here yet: turnstiles, door locks and fingerprint readers, automatic card payments, sending messages by itself, an app for members, photos, printed member cards (any barcode of the member's number works), family and company plans, personal training sessions sold in packs, moving one class to another day, ending a pause early, and undoing a check-in made by mistake. The Urdu needs a native reader's review.

## Install

You need [Docker](https://docs.docker.com/get-docker/).

```sh
git clone https://github.com/ab069/karobar-gym.git
cd karobar-gym
cp .env.example .env        # then set DB_PASSWORD in it
docker compose up -d --build
docker compose exec app node src/create-owner.ts
```

Open <http://localhost:3000> and sign in with the staff code and PIN you just chose. Add your plans first, then your members. For someone who has already paid on paper, sell the plan with its real first day.

**Tablets and other computers** on the gym's network need the two settings explained in `.env`. Keep members on a separate Wi-Fi.

**To update**, run `git pull` and then `docker compose up -d --build`. Your data stays.

**Backups** are made every hour the computer is on, one file for each day, into the `backups` folder. They are kept for 30 days. Set `BACKUP_DIR` in `.env` to a folder that Google Drive or OneDrive syncs, so a fire or a theft doesn't take them too. They hold health notes, so share that folder with nobody. The number at the end of a file's name belongs to one installation. To bring a backup into a new, empty installation, use the name of your file here:

```sh
docker compose stop app backup
docker compose exec -T db dropdb -U karobar karobar
docker compose exec -T db createdb -U karobar karobar
docker compose exec -T db pg_restore -U karobar -d karobar --single-transaction < backups/karobar-2026-12-31-123456.dump
docker compose start app backup
```

## The rules it follows

- **A month** ends the day before the same date of the next month: 10 March to 9 April. From 31 January it ends on the last day of February.
- **The price and terms** are fixed when a plan is sold. Changing a plan changes only what is sold after.
- **The joining fee** is paid once. It is not asked for again after a membership ends or is cancelled, unless the fee itself was refunded.
- **A visit** counts once, however often the card is scanned within 10 minutes. Coming back later the same day is another visit.
- **Owing money** is a warning at the desk, not a locked door.
- **The next plan, already paid**, can be started early at the desk when the visits on the current one are used up.
- **Booking a class** needs a membership that covers its day and hour, and a visit that no other booked day needs.
- **Changing a class** changes it from today. The weeks before keep the name, time and trainer they had.
- **Cancelling** pays nothing back. To pay back, refund the receipt on the Sales page. A plan is refunded whole, never in part, and that also ends the membership.
- **Removing a member** has to wait until their membership is over or cancelled. A manager can bring them back from "Removed members".
- **Branches**: a member belongs to one branch. Tick "Can be used in every branch" on a plan to let them in everywhere, and the other branches can then find them too. Any other plan is sold only in the member's own branch. People who only buy in the shop are shared by all branches.

## Who can do what

| | Trainer | Front desk | Manager | Owner |
|---|:-:|:-:|:-:|:-:|
| Find members, book classes, mark who came | ✓ | ✓ | ✓ | ✓ |
| Read and write health notes | ✓ | | ✓ | ✓ |
| Body measurements | ✓ | | | ✓ |
| Check in, add members, sell and renew plans, pause within the limit | | ✓ | ✓ | ✓ |
| Members' phone numbers, the shop, cash drawer, accounts | | ✓ | ✓ | ✓ |
| Let in anyway, cancel, longer pauses, refunds, large discounts | | | ✓ | ✓ |
| Plans, timetable, items, reports, activity | | | ✓ | ✓ |
| Staff, branches, settings | | | | ✓ |

## Work on it

Needs Node 24. Tests run against a real PostgreSQL that is downloaded for you, and in a real browser.

```sh
npm install
npx playwright install chromium
npm test                             # rules, access and money
npm run build && npm run test:e2e    # the screens
```

To run it by hand, set `DATABASE_URL` to a PostgreSQL 18 database, then `npm run dev:server` and `npm run dev`.

Sign-in, items, billing, customers, branches and reports live in [karobar-core](https://github.com/ab069/karobar-core), with [a guide to how apps are built on it](https://github.com/ab069/karobar-core/blob/main/docs/BUILDING.md). Security: see [SECURITY.md](SECURITY.md).

## Licence

[AGPL-3.0](LICENSE). You may use, change and sell it. If you let people use a changed version, including over a network, you must offer them its source.
