# Voltris Booking — Escape Game Entertainment

Escape-room booking web app, branded as **Escape Game Entertainment**
(escapegameentertainment.com, Waterloo ON): browse availability → select slot & quantity → cart with 15-minute
hold → contact details → payment (full or 25% deposit) → confirmation. Plus a staff manager
portal at `/manager` (Dashboard, Calendar, Bookings, Customers, Experiences, Promo codes,
Reports, Help). The manager portal has NO login yet — do not share the URL publicly; it is
noindexed. Adding auth is the top follow-up task.

Stack: Next.js (App Router) + TypeScript + React. This is a demo, so there is no external
database: all data (`bookings`, `experiences`, `promo_codes`, settings, …) lives in a local
file-backed store (`lib/local-db.ts`) that speaks PostgREST-style queries and persists to
`.local-data.json` at the project root (gitignored). It seeds itself on first run with Escape
Game Entertainment's five real Waterloo rooms (Hall of Heroes, Haunted Heirloom, Jay's 80s
Room, Kidnapped, The Witches Coven — all 2-8 players, 60 min), a promo code (`WELCOME10`),
Ontario HST and one demo booking — delete `.local-data.json` to reset to the seed. Route groups: `app/(site)` is the customer flow (own layout with cart
header), `app/manager` is the portal (own layout, top-tab nav).

## Run locally

```
npm install
npm run dev
```

Then open http://localhost:3000. No environment variables are required (optional Stripe/Twilio
keys go in gitignored `.env.local` if used).

Note: on serverless hosting (e.g. Vercel) the filesystem is ephemeral, so the store falls back
to in-memory seed data per instance — bookings made there don't persist. Fine for a demo.

## How it works

- Experiences (rooms, prices, daily times, colors) live in the `experiences` table, managed
  from `/manager/experiences`. Promo codes live in `promo_codes`, managed from
  `/manager/promos`. Both editable without deploys.
- Availability is served by `GET /api/availability?date=YYYY-MM-DD` from real bookings only
  (the old fake "seeded" availability was removed when the portal arrived — new slots start
  fully open).
- Bookings are created via `POST /api/bookings`, which revalidates availability, the promo
  code, and all prices server-side (client totals are never trusted). Minimum party size is 3
  (`MIN_PARTY_SIZE`).
- All data access is server-side only, through `rest()` in `lib/local-db.ts`; the browser never
  touches the store directly.
- Manager write APIs live under `/api/manager/*` — currently unauthenticated (owner's choice
  for now); they validate all input.
- Payment: simulated by default (card validated in the browser, nobody charged). With
  `STRIPE_SECRET_KEY` (+ `STRIPE_WEBHOOK_SECRET`) in the environment, checkout switches to
  Stripe-hosted Checkout Sessions: the booking is saved as `status: "pending"` (holds its spots
  for 30 min, then stops counting), and is finalized to `paid` on the redirect return AND by the
  `/api/stripe/webhook` endpoint (`checkout.session.completed`), idempotently. Stripe keys are
  env-only — never stored via the portal (no auth yet). Promo code `WELCOME10` gives 10% off.
- Partner API (keys under settings key `partner_api_keys`, managed on Settings → Marketing &
  tracking, `lib/api-keys.ts`): `GET /api/partner/availability?date=…` serves live slots +
  booking deep links (e.g. Morty); `GET /api/partner/bookings?date=…` serves played sessions for
  photo partners (e.g. Fotaflo) — deliberately PII-free (no emails/phones) until portal auth
  exists. A business-wide virtual-game meeting link (integrations `zoomUrl`) shows on
  confirmations when enabled.
- Customers: the Customers tab merges booking-derived people with manually added ones
  (`+ Add customer`, stored in a `customers` table keyed by email, `lib/customers.ts`; also
  suggested in the walk-in lookup).
- Booking requests: sessions starting within 4 hours (`REQUEST_WINDOW_MINUTES`, lib/format.ts)
  aren't self-serve — the site collects a request (name + phone, no payment) into
  `booking_requests`; managers accept/decline on `/manager/requests` (accept texts a completion
  link `/request/<token>` that seeds the cart and passes `requestToken` through checkout, which
  create-booking requires for sub-4h slots; walk-ins exempt). Requests expire at session start.
- Checklists: daily staff task lists at `/manager/checklists` (definitions + today's ticks in
  settings keys `checklists` / `checklist_state`; ticks reset at date rollover).
- Surveys: public post-game form at `/feedback` (linked with the reference from every
  confirmation), one response per booking (`feedback` table), shown under Reports → Surveys.
- Game results: staff log each session's outcome (escaped, minutes left, hints) on the manager
  booking page (`game_result` field); Reports → Games shows per-room escape rates.
- Experience images are stored inline as `data:` URLs (no cloud storage), capped at 5 MB
  (`lib/storage.ts`).
- Marketing integrations (Meta Pixel, Google Tag Manager) are configured in Settings →
  Marketing & tracking (settings key `integrations`, ID fields only — never raw scripts). The
  customer site layout injects the snippets only when a validated ID is enabled, and the funnel
  fires AddToCart / InitiateCheckout / Purchase to the Pixel and the GTM dataLayer
  (`lib/tracking.ts`). The manager portal is never tracked.
- Cart state (items, customer info, hold timer) lives in React context persisted to
  localStorage (`lib/cart.tsx`).

## Design rules

- Matches escapegameentertainment.com: white background, sharp corners (no border-radius
  anywhere), Escape Game Entertainment purple accent (`--accent: #8444ea`, from their logo)
  with dark ink text (`#1f2225`), Montserrat typeface. Tokens live in `app/globals.css`.
  The header logo (`data/ege-logo.png`) is seeded into the `booking_site` setting as a
  data URL.
