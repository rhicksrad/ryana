# Ryana

Ryan & Ana's shared home base: budget first, then shopping lists, to-dos, and more.

Everything runs on Cloudflare:

- **Website:** static files in `docs/`.
- **Backend:** one Worker in `worker/` (everything under `/api`), with the data in a D1 database and the
  photos in an R2 bucket.
- **Sign-in:** Cloudflare Access emails a one-time code to the two allowed addresses. No passwords.
- **Privacy:** the Worker checks the Access sign-in on every request, and only emails listed in the `members`
  table can read or change anything. The site's code can be public; your data never is.
- **Live:** when one of you changes something, the other's screen updates within a few seconds.

## One-time setup

1. **Cloudflare project:** Workers & Pages → Create → connect this GitHub repo. `wrangler.jsonc` does the rest:
   it serves `docs/`, runs the Worker, and creates the `ryana` D1 database and `ryana-photos` R2 bucket on the
   first deploy. The Worker creates its own tables. Every push to `main` redeploys.
2. **Sign-in:** in Zero Trust → Access, add a self-hosted application for the site's address with a policy that
   allows just your two emails (one-time PIN). Put the team domain and the application's audience tag in
   `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` in `wrangler.jsonc`. Until both are set, the API refuses everything.
3. **Members:** the `members` table (email + name) says who you are to the app. It was filled by the one-time
   import from the old database; to change it, use the D1 console in the Cloudflare dashboard.

### Put it on your phone
Ryana installs like an app, with its own icon, full screen and no browser bar.
- **iPhone:** open the site in Safari → **Share** → **Add to Home Screen**.
- **Android:** open it in Chrome → **⋮** → **Add to Home screen** (or **Install app**).

The installed app keeps its own sign-in, separate from the browser, so sign in once inside it.

## Budget page

- **Bills** repeat monthly from the month they're added. Tick the box when one's paid; the app records who paid it.
  Edits and removals apply from the month you're viewing onward. Earlier months keep their history.
- **Split a bill** when you each put money toward it: tap **Split** on the bill and enter what each of you paid
  (say Ana $1,000 of the mortgage; Ryan's box fills in with the rest). Leave one blank if that part isn't paid yet.
  The bill then shows what's left, and whoever ticks the box pays the remainder. "Who paid" counts each share.
- **Income** can repeat monthly or count for one month only.
- **Spending** covers everything that isn't a bill: groceries, eating out, gas, and so on.
  Tap **+ Groceries**, **+ Dining out**, **+ Gas** or **+ Household** and just enter the amount. The description is
  optional, and past ones autocomplete. With **+ Add spending**, picking a past place (say "Chipotle") fills in its category.
- **Transfers** record money one of you sent the other (e.g. paying back your half). They count toward the
  even-split line in "Who paid", not toward spending. **Record payment** on that line fills in the amount that squares you up.
- **Left over** = income − bills − spending for the month.

## Shopping

- Multiple shared lists (Groceries, Costco, …). Type "2 avocados" or "milk x2" and the quantity fills itself in.
- Check items off as they go in the cart (shows who got it); "Clear checked" empties the cart section.

## To-dos

- Optional due date and who's doing it (Ryan, Ana, or either of you). Notes for the details.
- Grouped Overdue / Today / Next 7 days / Later / No date; filter to one person; recent done items below.

## Calendar

- One shared family calendar: tap a day, then **+ Add event**. Events can be for Ryan, Ana or both of you,
  timed or all-day (with a last day for trips). Dots on the month grid are events, colored by person.
- **Work shows up automatically.** Under **Work schedules**, each of you sets either regular hours
  (Ryan: Mon–Fri 7:30–4:30) or pastes the calendar link from a scheduling app (Amion, QGenda, Outlook…
  look for "Subscribe", "iCal" or "Sync calendar"). The Worker fetches that link itself, every hour
  and whenever the calendar opens, so new shifts appear without anyone re-entering them.
  Work shows as thin bars under each day.
- **Special days show up too:** the big six holidays (New Year's, Memorial Day, July 4th, Labor Day, Thanksgiving,
  Christmas), both birthdays, and your anniversaries (monthly, if you celebrate them) from the Wishlist's **Edit dates**.
  One-off stretches like trips live in `SPECIAL_DATES` at the top of the holiday code in
  [`docs/assets/calendar.js`](docs/assets/calendar.js) (Ryan and Ana Vancouver, Dec 10–20, 2026). Add `off: true` to one and no work shows on those days.
- Ana's shifts come from **PEVS**: her Teamup schedule, read through the PEVS Worker
  (`pevs.hicksrch.workers.dev`, sub-calendar "Ana Aghili"), synced the same way.

## Wishlist

- Each of you keeps a list of things you'd like, with a link to the exact item, a rough price, details like size or
  color, and the occasion (Christmas, birthday, anniversary, or any). Star the ones you really want.
- On the other person's list, tap **I'll get this**. The server hides claims from the person the gift is for, so
  it stays a surprise. **I'm getting** is your private shopping list; tick things off once they're bought.
- At the top: days together, days until your next yearly anniversary, the next monthly one, and countdowns to
  Christmas and both birthdays. Set them with **Edit dates** (each of you sets your own birthday).

## Photos

Signed-in pages show a rotating banner of your photos, kept in a private Cloudflare R2 bucket.
Add them with "+ Add photos". Never put photos in this repo, because it's public.

## Layout

```
docs/                  the website (served as static files)
  index.html           opens the budget
  budget.html, calendar.html, shopping.html, todos.html, wishlist.html
  assets/client.js     talks to /api; the small query helper the pages use
  assets/shell.js      sign-in gate, header, form dialog, live updates (shared by every page)
  assets/budget.js, calendar.js, shopping.js, todos.js, wishlist.js   one script per page
  assets/photos.js     private photo banner
  assets/art/          illustrations (page art, banner shown until photos are added)
  manifest.webmanifest, sw.js   home-screen app: name, icons, offline fallback
worker/                the backend (Cloudflare Worker)
  index.js             /api routes, table access, photos
  tables.js            what the pages may do to each table (who can read or change what)
  rpc.js               bill and income edits that keep history; splitting a bill
  feeds.js             calendar-link sync (.ics and PEVS/Teamup), hourly
  auth.js              checks the Cloudflare Access sign-in
  schema.js            the database tables; applied automatically
wrangler.jsonc         Cloudflare configuration
```

Shipping CSS/JS changes: run `./bump.sh` before committing. It stamps a fresh `?v=` on every
stylesheet, script and import so phones never mix new pages with cached old files.

Local preview: put `DEV_USER=you@example.com` in a file named `.dev.vars` (it turns sign-in off locally and is
never committed), then run `npx wrangler dev`. It uses a local database and photo folder, not the real ones.
