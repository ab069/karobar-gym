-- Lets a rule say "not the same member on overlapping days". Part of PostgreSQL's own contrib set, in the postgres:18 image too.
create extension if not exists btree_gist;

-- The day it is in the shop, which is not always the server's.
create function shop_today() returns date language sql stable as
  'select (now() at time zone timezone)::date from settings';

-- A member is a core customer, so bills, accounts and advances work. This holds what only a gym needs to know.
create table members (
  id              uuid primary key references customers (id),
  number          int generated always as identity (start 1001) unique, -- typed at the desk, or printed on a card as a barcode
  branch_id       uuid not null references branches (id), -- where they train unless their plan covers every branch
  birth_date      date check (birth_date >= '1900-01-01'),
  sex             text not null default '' check (sex in ('', 'female', 'male', 'other')),
  emergency_name  text not null default '',
  emergency_phone text not null default '',
  health_note     text not null default '',
  joined_on       date not null default shop_today()
);
create index on members (branch_id);

create table plans (
  id           uuid primary key, -- made by the browser
  name         text not null unique check (name <> ''),
  price        bigint not null check (price >= 0),
  joining_fee  bigint not null default 0 check (joining_fee >= 0), -- charged once, unless it was refunded
  tax_rate     int not null default 0 check (tax_rate between 0 and 100000), -- thousandths of a percent
  days         int check (days between 1 and 1000),
  months       int check (months between 1 and 36),
  from_time    time, -- the hours it may be used, or null for all day; "from" may be later than "to", past midnight
  to_time      time check (to_time <> from_time),
  visit_limit  int check (visit_limit between 1 and 1000),
  freeze_days  int not null default 0 check (freeze_days between 0 and 365), -- the most it can be paused, without a manager
  every_branch boolean not null default false,
  active       boolean not null default true,
  check (num_nonnulls(days, months) = 1),
  check (num_nonnulls(from_time, to_time) <> 1)
);

create table memberships (
  id            uuid primary key references sales (id), -- the bill that paid for it, so one payment can't buy two
  member_id     uuid not null references members (id),
  plan_id       uuid not null references plans (id),
  -- What was agreed when it was sold. A plan changed later leaves these alone.
  plan_name     text not null,
  price         bigint not null,
  from_time     time,
  to_time       time,
  visit_limit   int,
  freeze_days   int not null,
  every_branch  boolean not null,
  starts_on     date not null,
  ends_on       date not null, -- the last day it can be used; moves when it is paused
  cancelled_at  timestamptz,
  cancel_reason text not null default '',
  check (ends_on >= starts_on),
  check (cancelled_at is null or cancel_reason <> ''),
  constraint one_membership_at_a_time exclude using gist (member_id with =, daterange(starts_on, ends_on, '[]') with &&)
    where (cancelled_at is null)
);
create index on memberships (ends_on) where cancelled_at is null;

create table freezes (
  id            uuid primary key, -- made by the browser
  membership_id uuid not null references memberships (id),
  starts_on     date not null,
  ends_on       date not null,
  reason        text not null default '',
  staff_id      uuid not null references staff (id),
  at            timestamptz not null default now(),
  check (ends_on >= starts_on),
  constraint one_pause_at_a_time exclude using gist (membership_id with =, daterange(starts_on, ends_on, '[]') with &&)
);

create table visits (
  id            uuid primary key default uuidv7(),
  member_id     uuid not null references members (id),
  branch_id     uuid not null references branches (id),
  membership_id uuid references memberships (id), -- null when they were let in without one
  staff_id      uuid not null references staff (id),
  let_in        boolean not null default false, -- a manager let them in although the desk said no
  at            timestamptz not null default now(),
  same_until    timestamptz not null, -- scanning the card again before this is the same visit
  constraint one_visit_per_arrival exclude using gist (member_id with =, tstzrange(at, same_until) with &&)
);
create index on visits (branch_id, at desc);
create index on visits (membership_id);

create table classes (
  id         uuid primary key, -- made by the browser
  branch_id  uuid not null references branches (id),
  name       text not null check (name <> ''),
  weekday    int not null check (weekday between 1 and 7), -- Monday is 1
  starts_at  time not null,
  minutes    int not null check (minutes between 5 and 600),
  trainer_id uuid not null references staff (id),
  room       text not null default '',
  places     int not null check (places between 1 and 500),
  active     boolean not null default true,
  since      date not null default shop_today() -- the first day it was held as it is now
);
create index on classes (branch_id, weekday);

-- What a class was before it was changed or closed, so the weeks gone by keep showing what was true.
create table past_classes (
  class_id   uuid not null references classes (id),
  since      date not null,
  until      date not null,
  name       text not null,
  weekday    int not null,
  starts_at  time not null,
  minutes    int not null,
  trainer_id uuid not null references staff (id),
  room       text not null,
  places     int not null,
  primary key (class_id, since),
  check (until >= since)
);
create view timetable as
  select id, branch_id, name, weekday, starts_at, minutes, trainer_id, room, places, active, since, null::date as until from classes where active
  union all
  select p.class_id, k.branch_id, p.name, p.weekday, p.starts_at, p.minutes, p.trainer_id, p.room, p.places, true, p.since, p.until
    from past_classes p join classes k on k.id = p.class_id;

create table bookings (
  id           uuid primary key, -- made by the browser
  class_id     uuid not null references classes (id),
  held_on      date not null,
  member_id    uuid not null references members (id),
  place        int not null check (place > 0),
  staff_id     uuid not null references staff (id),
  at           timestamptz not null default now(),
  came_at      timestamptz,
  cancelled_at timestamptz,
  check (came_at is null or cancelled_at is null)
);
create unique index one_booking_per_member on bookings (class_id, held_on, member_id) where cancelled_at is null;
-- Two desks can't both sell the last place, because a place has a number.
create unique index one_member_per_place on bookings (class_id, held_on, place) where cancelled_at is null;
create index on bookings (member_id, held_on) where cancelled_at is null;

create table measurements (
  id        uuid primary key, -- made by the browser
  member_id uuid not null references members (id),
  taken_on  date not null default shop_today(),
  staff_id  uuid not null references staff (id),
  -- Thousandths, like every quantity: kilograms, centimetres and percent.
  weight    bigint check (weight > 0),
  body_fat  bigint check (body_fat > 0),
  chest     bigint check (chest > 0),
  waist     bigint check (waist > 0),
  hips      bigint check (hips > 0),
  arm       bigint check (arm > 0),
  thigh     bigint check (thigh > 0),
  note      text not null default '',
  check (num_nonnulls(weight, body_fat, chest, waist, hips, arm, thigh) > 0)
);
create index on measurements (member_id, taken_on);

-- The core's customer form can remove anyone. Someone who has paid would then be a stranger at the desk.
create function keep_paid_member() returns trigger language plpgsql as $$
begin
  if exists (select from memberships where member_id = new.id and cancelled_at is null and ends_on >= shop_today()) then
    raise exception 'This member has a membership that has not ended. Cancel it before you remove them.' using errcode = 'KB409';
  end if;
  return new;
end $$;
create trigger keep_paid_member before update of active on customers for each row
  when (old.active and not new.active) execute function keep_paid_member();

create trigger append_only before update or delete or truncate on visits for each statement execute function forbid_change();
create trigger append_only before update or delete or truncate on past_classes for each statement execute function forbid_change();
create trigger append_only before update or delete or truncate on freezes for each statement execute function forbid_change();
