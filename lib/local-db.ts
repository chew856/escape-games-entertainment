// The app's data store: local and file-backed — this is a demo, so there is no
// real database. It speaks the handful of PostgREST-style query patterns the
// data modules (db.ts, experiences.ts, settings.ts, taxes.ts, hours.ts) use.
// Data is seeded on first use and persisted to a gitignored JSON file at the
// project root, so bookings and edits survive restarts.
//
// Not a real database: no schema enforcement, no concurrency control, no
// backups. Delete .local-data.json to reset to the seed data below.
import { randomUUID } from "crypto";
import fs from "fs";
import path from "path";

type Row = Record<string, unknown>;
type Store = Record<string, Row[]>;

const DATA_FILE = path.join(process.cwd(), ".local-data.json");

// Primary key per table — used to resolve upserts (merge-duplicates / on_conflict).
const PK: Record<string, string> = {
  bookings: "id",
  promo_codes: "code",
  staff_notes: "id",
  activity_log: "id",
  experiences: "id",
  taxes: "id",
  settings: "key",
  location_hours: "location",
  feedback: "reference", // one survey response per booking; resubmit overwrites
  customers: "email", // manually added customers; re-adding an email updates it
  booking_requests: "id", // sub-4h booking requests awaiting manager approval
};

// Query-string keys that are PostgREST directives, not column filters.
const RESERVED = new Set(["select", "order", "limit", "offset", "on_conflict", "columns"]);

let store: Store | null = null;
let loadedMtime = 0; // mtime of the file our in-memory copy came from

function nowISO(): string {
  return new Date().toISOString();
}

// Next.js dev gives each route its own instance of this module, so several
// in-memory copies of the store coexist. The file is the source of truth:
// re-read it whenever another instance has written a newer version (cheap
// stat per query — fine for a dev store).
function load(): Store {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const mtime = fs.statSync(DATA_FILE).mtimeMs;
      if (!store || mtime !== loadedMtime) {
        store = JSON.parse(fs.readFileSync(DATA_FILE, "utf8")) as Store;
        loadedMtime = mtime;
        // Make sure every known table exists so inserts/upserts always have a home.
        for (const table of Object.keys(PK)) if (!store[table]) store[table] = [];
      }
      return store;
    }
  } catch (err) {
    console.error("local-db: could not read", DATA_FILE, "— reseeding.", err);
  }
  if (!store) store = seed();
  persist();
  return store;
}

function persist(): void {
  if (!store) return;
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify(store, null, 2));
    loadedMtime = fs.statSync(DATA_FILE).mtimeMs; // don't re-read our own write
  } catch (err) {
    console.error("local-db: could not write", DATA_FILE, err);
  }
}

// ---------- PostgREST-style request handling ----------

// Entry point for every data module. Mirrors the shape of a fetch() Response
// so callers can use res.ok / res.status / res.json() / res.text() unchanged.
export async function rest(reqPath: string, init?: RequestInit): Promise<Response> {
  const db = load();
  const [tableName, qs] = reqPath.split("?");
  const table = tableName.trim();
  const params = new URLSearchParams(qs ?? "");
  const method = (init?.method ?? "GET").toUpperCase();

  if (!(table in PK)) return json([], 404); // unknown table → behave like "not created yet"
  const rows = db[table] ?? (db[table] = []);

  if (method === "GET") {
    let result = rows.filter((r) => matchesFilters(r, params));
    result = applyOrder(result, params.get("order"));
    const limit = params.get("limit");
    if (limit) result = result.slice(0, Number(limit));
    return json(result, 200);
  }

  if (method === "POST") {
    const body = parseBody(init);
    const items = Array.isArray(body) ? body : [body];
    const upsert = /merge-duplicates/.test(preferHeader(init)) || params.has("on_conflict");
    const pk = params.get("on_conflict") ?? PK[table];
    for (const raw of items) {
      const item = { ...(raw as Row) };
      if (upsert) {
        const idx = rows.findIndex((r) => r[pk] === item[pk]);
        if (idx >= 0) {
          rows[idx] = { ...rows[idx], ...item };
          continue;
        }
      }
      if (item.created_at == null) item.created_at = nowISO(); // mimic DB default now()
      rows.push(item);
    }
    persist();
    return json(null, 201);
  }

  if (method === "PATCH") {
    const patch = parseBody(init) as Row;
    for (const r of rows) if (matchesFilters(r, params)) Object.assign(r, patch);
    persist();
    return json(null, 204);
  }

  if (method === "DELETE") {
    db[table] = rows.filter((r) => !matchesFilters(r, params));
    persist();
    return json(null, 204);
  }

  return json({ error: `Unsupported method ${method}` }, 405);
}

// Every non-directive query param is a column filter (col=op.value); a row must
// satisfy all of them.
function matchesFilters(row: Row, params: URLSearchParams): boolean {
  for (const [key, expr] of params.entries()) {
    if (RESERVED.has(key)) continue;
    if (!matchOne(row, key, expr)) return false;
  }
  return true;
}

function matchOne(row: Row, col: string, expr: string): boolean {
  const dot = expr.indexOf(".");
  const op = expr.slice(0, dot);
  const val = expr.slice(dot + 1);
  const cur = row[col];
  switch (op) {
    case "eq":
      return String(cur) === val;
    case "is":
      if (val === "true") return cur === true;
      if (val === "false") return cur === false;
      if (val === "null") return cur == null;
      return false;
    case "cs": {
      // jsonb "contains": the row's array holds an element matching each wanted
      // object. Only used for "bookings whose items include this date".
      let want: unknown;
      try {
        want = JSON.parse(val);
      } catch {
        return false;
      }
      if (!Array.isArray(cur)) return false;
      const wants = Array.isArray(want) ? want : [want];
      return wants.every((w) => (cur as unknown[]).some((el) => contains(el, w)));
    }
    default:
      return false;
  }
}

// Postgres jsonb containment: `want` is contained in `el` (recursively for objects).
function contains(el: unknown, want: unknown): boolean {
  if (want && typeof want === "object" && !Array.isArray(want)) {
    if (!el || typeof el !== "object") return false;
    return Object.keys(want as Row).every((k) => contains((el as Row)[k], (want as Row)[k]));
  }
  return el === want;
}

// order=col.asc,col2.desc — stable multi-key sort.
function applyOrder(rows: Row[], order: string | null): Row[] {
  if (!order) return rows;
  const keys = order.split(",").map((s) => {
    const [col, dir] = s.split(".");
    return { col, desc: dir === "desc" };
  });
  return [...rows].sort((a, b) => {
    for (const { col, desc } of keys) {
      const av = a[col];
      const bv = b[col];
      if (av === bv) continue;
      const cmp =
        typeof av === "number" && typeof bv === "number" ? av - bv : String(av).localeCompare(String(bv));
      return desc ? -cmp : cmp;
    }
    return 0;
  });
}

export async function restError(res: Response, doing: string): Promise<Error> {
  const body = await res.text().catch(() => "");
  return new Error(`${doing} failed (${res.status}): ${body.slice(0, 300)}`);
}

function json(data: unknown, status: number): Response {
  if (data === null) return new Response(null, { status });
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}

function preferHeader(init?: RequestInit): string {
  const h = init?.headers as Record<string, string> | undefined;
  if (!h) return "";
  for (const k of Object.keys(h)) if (k.toLowerCase() === "prefer") return h[k];
  return "";
}

function parseBody(init?: RequestInit): unknown {
  if (!init?.body || typeof init.body !== "string") return {};
  try {
    return JSON.parse(init.body);
  } catch {
    return {};
  }
}

// ---------- seed data ----------
// Rows are stored in snake_case shape, exactly as the data modules expect
// them. Edit freely — delete .local-data.json afterwards to re-seed.

function allWeek<T>(value: T): Record<string, T> {
  return Object.fromEntries(["0", "1", "2", "3", "4", "5", "6"].map((d) => [d, value]));
}

function isoDateFromToday(offsetDays: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

// The Escape Game Entertainment header logo, shipped in the repo and inlined
// as a data URL — the same format uploaded images use (lib/storage.ts).
function logoDataUrl(): string | null {
  try {
    const bytes = fs.readFileSync(path.join(process.cwd(), "data", "ege-logo.png"));
    return `data:image/png;base64,${bytes.toString("base64")}`;
  } catch {
    return null; // header falls back to the text brand
  }
}

function seed(): Store {
  // Escape Game Entertainment's real Waterloo rooms (escapegameentertainment.com):
  // all 2-8 players, 60 minutes, private bookings.
  const experiences: Row[] = [
    {
      id: "hall-of-heroes",
      name: "Hall of Heroes",
      location: "Waterloo",
      tagline: "Take your place among the legends",
      description:
        "The Hall of Heroes is searching for its next champion. Face trials of courage, wit and teamwork to earn your place on its walls. Our newest adventure.",
      duration_minutes: 60,
      capacity: 8,
      price_cents: 3000,
      min_party: 2,
      max_party: 8,
      private: true,
      deposit_percent: 25,
      schedule_mode: "times",
      times: ["10:30", "12:15", "14:00", "15:45", "17:30", "19:15", "21:00"],
      interval_minutes: 105,
      windows: {},
      badge_bg: "#1e3a8a",
      badge_fg: "#ffffff",
      image_url: null,
      active: true,
      sort: 1,
    },
    {
      id: "haunted-heirloom",
      name: "Haunted Heirloom",
      location: "Waterloo",
      tagline: "Every family keeps its secrets — the Hawthornes locked theirs away",
      description:
        "Explore mysterious Hawthorne Manor and unravel the family's past to claim the heirloom before the house claims you. Spooky fun, not scary — great for families.",
      duration_minutes: 60,
      capacity: 8,
      price_cents: 3000,
      min_party: 2,
      max_party: 8,
      private: true,
      deposit_percent: 25,
      schedule_mode: "times",
      times: ["10:00", "11:45", "13:30", "15:15", "17:00", "18:45", "20:30"],
      interval_minutes: 105,
      windows: {},
      badge_bg: "#4a3728",
      badge_fg: "#ffffff",
      image_url: null,
      active: true,
      sort: 2,
    },
    {
      id: "jays-80s-room",
      name: "Jay's 80s Room",
      location: "Waterloo",
      tagline: "Totally rad puzzles straight out of the 1980s",
      description:
        "Big hair, neon lights and a mixtape of puzzles. Our easiest room — perfect for first-timers and birthday parties.",
      duration_minutes: 60,
      capacity: 8,
      price_cents: 3000,
      min_party: 2,
      max_party: 8,
      private: true,
      deposit_percent: 25,
      schedule_mode: "times",
      times: ["10:15", "12:00", "13:45", "15:30", "17:15", "19:00", "20:45"],
      interval_minutes: 105,
      windows: {},
      badge_bg: "#c2187e",
      badge_fg: "#ffffff",
      image_url: null,
      active: true,
      sort: 3,
    },
    {
      id: "kidnapped",
      name: "Kidnapped",
      location: "Waterloo",
      tagline: "Sixty minutes before your captor returns",
      description:
        "You wake up locked in a stranger's hideout. Work together, find a way out and escape before time runs out. Medium difficulty.",
      duration_minutes: 60,
      capacity: 8,
      price_cents: 3000,
      min_party: 2,
      max_party: 8,
      private: true,
      deposit_percent: 25,
      schedule_mode: "times",
      times: ["10:45", "12:30", "14:15", "16:00", "17:45", "19:30", "21:15"],
      interval_minutes: 105,
      windows: {},
      badge_bg: "#1f2225",
      badge_fg: "#ffffff",
      image_url: null,
      active: true,
      sort: 4,
    },
    {
      id: "witches-coven",
      name: "The Witches Coven",
      location: "Waterloo",
      tagline: "Prove your worth and join the ancient order",
      description:
        "The coven gathers tonight and there is one seat left at the table. Pass the witches' trials to earn your place. Medium difficulty.",
      duration_minutes: 60,
      capacity: 8,
      price_cents: 3000,
      min_party: 2,
      max_party: 8,
      private: true,
      deposit_percent: 25,
      schedule_mode: "times",
      times: ["11:00", "12:45", "14:30", "16:15", "18:00", "19:45", "21:30"],
      interval_minutes: 105,
      windows: {},
      badge_bg: "#2f4d3a",
      badge_fg: "#ffffff",
      image_url: null,
      active: true,
      sort: 5,
    },
  ];

  const demoBooking: Row = {
    id: randomUUID(),
    reference: "VB-DEMO01",
    created_at: nowISO(),
    customer: { firstName: "Alex", lastName: "Rivera", email: "alex@example.com", phone: "555-0100", subscribe: false },
    items: [
      {
        roomId: "haunted-heirloom",
        roomName: "Haunted Heirloom",
        location: "Waterloo",
        date: isoDateFromToday(3),
        time: "13:30",
        quantity: 4,
        priceCents: 3000,
        durationMinutes: 60,
        depositPercent: 25,
        badgeBg: "#4a3728",
        badgeFg: "#ffffff",
      },
    ],
    promo_code: null,
    payment_option: "full",
    pricing: { subtotalCents: 12000, discountCents: 0, gstCents: 1560, totalCents: 13560, paidCents: 13560, balanceCents: 0 },
    source: "online",
    no_show: false,
  };

  return {
    experiences,
    bookings: [demoBooking],
    promo_codes: [{ code: "WELCOME10", percent_off: 10, active: true }],
    taxes: [{ id: "tax-hst", name: "HST", percent: 13, active: true, sort: 1 }],
    location_hours: [{ location: "Waterloo", hours: allWeek({ open: "10:00", close: "22:00", closed: false }) }],
    settings: [
      {
        key: "business_details",
        value: {
          companyName: "Escape Game Entertainment",
          phone: "1-888-794-4555",
          cell: "",
          email: "contact@escapegameentertainment.com",
          website: "https://escapegameentertainment.com",
          taxLabel: "HST",
          taxNumber: "",
        },
        updated_at: nowISO(),
      },
      {
        // Partial is fine: getSiteSettings() fills the rest with defaults.
        key: "booking_site",
        value: { brandColor: "#8444ea", buttonBg: "#8444ea", buttonText: "#ffffff", logoUrl: logoDataUrl() },
        updated_at: nowISO(),
      },
    ],
    staff_notes: [{ id: randomUUID(), note: "Reset the props in Kidnapped after every game.", created_at: nowISO() }],
    activity_log: [{ id: randomUUID(), action: "Booking created", detail: "VB-DEMO01 · Haunted Heirloom", created_at: nowISO() }],
  };
}
