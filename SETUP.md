# Setup guide — Vigil Fire

© 2026 Sapphorion (vigilfire1@gmail.com). All rights reserved. This codebase
is proprietary — see the copyright notice at the top of index.html,
admin.html, privacy.html, sw.js and functions/index.js. Each of those files
also carries a hidden provenance stamp (`SAPPH-VF-1bcbdcf759acb7e78bbb`) —
index.html's copy is readable in the browser console on load
(`window.__vfBuild`) — usable together with this repository's commit history
to demonstrate authorship and timeline if this code is ever copied without
permission.

One-time setup, roughly 10-15 minutes. You'll need a Google account.

## 1. Create a Firebase project
1. Go to https://console.firebase.google.com
2. Click **Add project**, give it a name (e.g. "Fire Equipment Register")
3. You can disable Google Analytics for this project — not needed
4. Click **Create project**

## 2. Turn on email/password login
1. In the left sidebar: **Build → Authentication**
2. Click **Get started**
3. Click **Email/Password**, toggle it **Enabled**, click **Save**

## 3. Turn on the database
1. Left sidebar: **Build → Firestore Database**
2. Click **Create database**
3. Choose **Start in production mode**
4. Pick a location close to South Africa (e.g. `eur3` / europe-west, or whichever region your console offers that's nearest) — this can't be changed later, but it won't materially affect performance for this app
5. Click **Enable**
6. Once created, click the **Rules** tab, delete the placeholder content, and paste in the contents of `firestore.rules` (included alongside this app). Click **Publish**.

## 4. Turn on photo storage
1. Left sidebar: **Build → Storage**
2. Click **Get started**, accept the defaults, click **Done**
3. Click the **Rules** tab, delete the placeholder content, paste in the contents of `storage.rules`. Click **Publish**.

## 5. Connect the app to your project
1. Click the gear icon (top left, next to "Project Overview") → **Project settings**
2. Scroll to **Your apps**, click the **</>** (Web) icon
3. Give it a nickname (e.g. "Equipment Register Web"), click **Register app** — you don't need Firebase Hosting for this
4. You'll see a code block with a `firebaseConfig` object like:
   ```
   const firebaseConfig = {
     apiKey: "AIza...",
     authDomain: "yourproject.firebaseapp.com",
     projectId: "yourproject",
     ...
   };
   ```
5. Copy that whole object and paste it into `index.html`, replacing the placeholder `firebaseConfig` block near the top of the `<script>` section.

## 6. Create your first administrator account
The app has no public sign-up screen on purpose — only an admin can create logins. So the very first admin account needs to be created manually, once:

1. Firebase Console → **Authentication → Users → Add user**
   Enter your own email and a password. Click **Add user**.
2. Copy the **User UID** shown next to the new user (looks like `aB3xY...`)
3. Firebase Console → **Firestore Database → Data**
4. Click **Start collection**, collection ID: `technicians`
5. For **Document ID**, paste the User UID you copied (don't let it auto-generate one)
6. Add these fields:
   | Field | Type | Value |
   |---|---|---|
   | name | string | Your name |
   | email | string | The email you used above |
   | role | string | `admin` |
   | companyId | string | `default` (any short string — it just needs to be the same value on every document you create for this company; see "Internal admin section" below if you don't need multi-tenancy at all) |
7. Click **Save**

## 7. Open the app
Double-click `index.html` to open it in a browser for a quick look, or — recommended — host it (Netlify, GitHub Pages, your own web server all work fine, since it's just static files). Log in with the email and password from step 6.

**Host it if technicians will use it in the field.** Offline support relies on a service worker (`sw.js`), and browsers only run service workers over `https://` (or `http://localhost`) — not from a `file://` double-click. Deploy all the files together (`index.html`, `sw.js`, `manifest.json`, `.nojekyll`, the two icons) to the same folder/URL. Once a technician has opened the hosted app online at least once, it will load and work with no signal on later visits.

### Hosting on GitHub Pages (free)
1. Create a repository and push these files to it (all at the repo root).
2. Repo **Settings → Pages → Build and deployment → Source: Deploy from a branch**, branch `main`, folder `/ (root)`. Save.
3. After a minute the app is live at `https://<your-username>.github.io/<repo-name>/`. Tick **Enforce HTTPS**.
4. **Add that address to Firebase** — Console → **Authentication → Settings → Authorized domains → Add domain** → `<your-username>.github.io`. Sign-in fails from any domain not on this list.
5. Free GitHub Pages requires a **public repository**, so the code is visible to anyone. That's fine for the `firebaseConfig` block (it's a client identifier, not a secret — all access is controlled by `firestore.rules` / `storage.rules`), but be aware the whole codebase is public.
6. The included empty `.nojekyll` file stops GitHub trying to process the site as a Jekyll blog — leave it in place.

You're now the administrator. From here, use the **Techs** tab to create technician accounts (name, email, a password you set and share with them, SAQCC number) and the **Sites** tab to add sites and tick which technicians are assigned to each one.

## Notes
- Technician passwords are set by the admin when creating the account — there's currently no "forgot password" or self-service reset flow in the app itself. If a technician forgets theirs, you can reset it manually: Firebase Console → Authentication → Users → find them → the "⋮" menu → Reset password.
- The free Firebase tier (Spark plan) comfortably covers this scale of use — you'd need a genuinely high volume of daily records before hitting any limits.
- Technicians' devices cache data locally, so they can keep working with no signal on-site; anything they add or edit syncs automatically once they're back in range. This needs the app to be hosted (see step 7) and opened online once first.
- Removing a technician **deactivates** them: they can no longer sign in and they're dropped from every site, but their past inspection records are kept as compliance history. You can reactivate them later from the same screen. To also delete the underlying login, do it in Firebase Console → Authentication → Users.
- When you change `index.html` or `sw.js`, bump the `CACHE` name near the top of `sw.js` (e.g. `vigil-fire-v1` → `vigil-fire-v2`) and redeploy, so devices pick up the new version instead of serving the old cached one.
- **After updating `firestore.rules`, you must re-publish it** (Firebase Console → Firestore Database → Rules → paste → Publish). The app now stores each inspection as its own record under `equipment/{id}/inspections/{id}`, and the rules that allow technicians to log inspections live in that file.
- Each piece of equipment keeps a full inspection history. Logging a new inspection never overwrites an older one. Technicians can add inspections for their assigned sites; only an administrator can edit or delete a saved inspection, or delete a piece of equipment. Older records created before this change are migrated automatically the first time someone opens that equipment.
- Sites can be given a category (Survey / Servicing). **Complete this site** does two things at once: it flips a workflow lock that unlocks the certificate, and it stamps a dated sign-off ("Signed off <date> by <name>", shown on the site list). Reopening clears the lock but keeps the last sign-off date as history. Equipment can be added or edited whether the site is complete or not.
- The **Due** tab (bottom bar, everyone) lists equipment across your sites that is overdue or falls due within 30 days — never inspected, service or pressure-test date approaching, or flagged non-compliant / needs attention. Tap an item to jump straight to it.
- On a site with six or more items, the equipment list gains a search box and filter chips (Overdue / Not inspected / Failed).
- **Service run** (button on the site detail) opens the inspection form for every item in turn — save moves you straight to the next one, with Skip and End run always available — so a technician can walk a site without returning to the list between items.
- Admins have a **Company profile** tab (bottom bar): logo upload plus company name, registration no., address, phone and email. These are the letterhead on generated certificates and the printable site register, and they head the CSV export. Stored in `settings/{companyId}` — one document per tenant, keyed by the signed-in admin's own company; the rules file grants an admin write access only to their own company's document. The logo is held inline in that document (resized to 400px wide on upload), so no Storage rules change is needed; keep logos simple so the document stays well under Firestore's 1 MiB limit.
- Once a site is complete, an admin can **Generate certificate** — a printable SANS 1475 service certificate. Set up the Company profile first for the letterhead.
- **Printable register** (button on any site, admin or assigned technician) produces a branded, printable list of every item at the site with its latest inspection — a companion to the certificate that can be left on site.
- **Service type** (site form, admin only): tag a site as *Minor service*, *Annual service* or *Installation only*. It shows as a pill on the site for the technician and prints on the register and certificate. It is a label only — it changes no dates the app calculates, and it stays set until an admin changes it.
- **Site email / contact person / contact phone** (site form): used by the "Email to site" feature below. Contact fields also show to the technician on the site.
- **Trainees** (bottom nav, admin only): SAQCC (Fire) registered trainees complete 6 months of supervised field training under a registered technician before qualifying. Create a trainee the same way as a technician (Trainees → + Add trainee, using their trainee registration number, e.g. `TR1042`, as the login number), then set their supervising technician and training period — the end date auto-fills to 6 months after the start and the supervisor can be changed at any time without resetting it.
- **Trainee logbook**: a trainee signs in with their number and lands on "My training" — their status, plus their own logbook (digitising the SAQCC daily logbook). They log an entry (date, workshop/on-the-job, site or client initials, work performed) and name the registered technician who witnessed it — any technician, not only their assigned supervisor, since that's who the paper form actually requires to sign. That technician sees it on their own **Sign-offs** tab (every technician gets this tab — anyone could be tagged as a witness), adds comments, and signs, which locks the entry permanently; nobody but an admin can edit a signed entry.
- **Trainee competency checklist**: the 33-item "aspects to practice on-the-job" from the SAQCC logbook. The trainee sees their own progress (read-only) on "My training"; their current supervisor marks items achieved from their own **Trainees** tab (technician nav), and admin can too from a trainee's detail screen (Trainees tab → tap a trainee).
- **Trainee logbook export**: from a trainee's detail screen, admin can **Print logbook** — a letterheaded document with the full daily log and the competency checklist, for the trainee's SAQCC Portfolio of Evidence. It's print-only for now (not emailable like the site register/certificate) — extending the email Cloud Function to non-site documents is a small follow-up, deliberately not bundled into this change to avoid touching the working email feature unnecessarily.
- **Qualifying a trainee**: from their detail screen, **Qualify — end training** flips their role to technician and drops the "TR" from their login number (you're prompted for the new number) — same account, same history. Add their proper SAQCC registration number afterwards from the Technicians tab.
- This all needs `firestore.rules` re-published — it adds `traineeAssignments`, `logbookEntries` and `traineeCompetencies`, and widens the existing `technicians` rule so any signed-in user can see the roster of registered technicians (needed for the witness/supervisor pickers; `technicianLookup` was already world-readable, so this is a narrower exposure, not a new one). See the note above.

## Competent Person role (SANS 10105-1 monthly checks)

Monthly site-control checks are now performed by a separate **Competent Person** role, not by maintenance technicians — kept completely apart from the SANS 1475 maintenance/equipment side of the app:

- **Same account system as a technician** (Techs tab → Role: "Competent Person" when creating), just tagged with a different role. They sign in the same way as everyone else.
- **Their entire app is one screen**: "My sites" → tap a site → the monthly check form. There is no equipment list, no register, no certificate, and no maintenance form anywhere in their session — `setupRoleUI()` hides the bottom nav entirely for this role, same treatment as a trainee.
- **Assigned per site**, separately from maintenance technicians — a site form now has two independent checklists, "Assign technicians" and "Assign competent persons" (`assignedTo` vs `assignedCompetentPersons` on the site doc). One person can never see the other group's sites through this mechanism.
- The Technicians tab manages both roles together (chips: Technicians / Competent persons, each with their own Active/Deactivated sub-filter) — reuses the same list/form/deactivate/reactivate code, just with a role selector on the create form.
- `firestore.rules`: `equipment` grants Competent Persons **read-only** access (they need to know what units exist to build the monthly checklist) — never create/update/delete. `monthlyChecks` access now requires `assignedCompetentPersons`, not the old `assignedTo`-based check, so a regular technician can no longer read or write monthly checks at all.
- A new composite index (`sites`: `assignedCompetentPersons` array-contains + `companyId`) is required for their site list to load — already in `firestore.indexes.json` and deployed, but a fresh index can take a few minutes to finish building after first deploy.
- **Same self-service profile completion + device/IP fraud tracking as technicians/trainees** — a Competent Person can't save a monthly check until they've completed their own profile (ID number, cell, email, profile photo) on their device. In place of a SAQCC card (technician) or training certificate (trainee), their required second document is a **photo of their appointment letter** — the letter from their employer/HR appointing them as the responsible person for monthly checks under SANS 10105-1. `completeMyProfile` validates this per role. Saving a monthly check itself is no longer a plain client Firestore write for this role: `monthlyChecks` create/update now requires company-admin in `firestore.rules`, and Competent Persons go through the new `saveMonthlyCheck` Cloud Function instead, which checks profile completion and site assignment server-side and stamps the same `savedIp`/`savedDeviceId`/`savedUserAgent` fields the logbook callables use.

## Audit tab (workshop / auditor records — paid add-on)

A separate **Audit** tab (its own bottom-nav icon, admin-only) holds the servicing business's own compliance evidence for a SAQCC / SABS audit — as distinct from the client-facing site registers and certificates on the Reports tab, and never sent to a client. It has six chip sub-tabs:

- **Company Documents** — SABS 1475 Mark Permit, SAQCC/CIPC registration, tax clearance, public liability insurance, COIDA letter of good standing, B-BBEE certificate, etc. Each has a type, reference number, issue/expiry dates and an attached file (PDF or photo). New `companyDocuments` collection.
- **Employees** — a compliance view over the people already in Technicians / Trainees (all roles), not a second list. Adds `branchId`, `saqccRegExpiry`, `medicalCertExpiry`, and admin-uploaded `idDocumentPhotoURL` / `medicalCertPhotoURL` / `employmentContractFileURL` **onto the existing `technicians` doc** (no new collection, no rules change — the existing admin-update rule already covers it). The self-service SAQCC card / training certificate / appointment letter are still captured by the employee in "Complete your profile" and shown on Trainees → Sign-off verification.
- **Vehicles** — one record per service vehicle: registration, description, assigned branch + technician, licence-disk expiry, SABS mobile-workshop approval ref/expiry, roadworthy date, carried extinguisher, and document uploads. New `vehicles` collection.
- **Workshops** — one record per branch, each holding **its own** SABS 1475 Mark Permit (number, issue/expiry, file) — a single permit can't cover more than one premises. Vehicles and employees are assigned to a workshop. New `branches` collection.
- **Calibration** — the **annual** calibration of the workshop's reference instruments (master gauge, test weights) by a **SANAS-accredited laboratory**. The lab (name, SANAS accreditation no., contact) is stored once on `settings/{companyId}` (`calibrationLabName` / `calibrationLabAccreditationNo` / `calibrationLabContact`); each certificate record (`calibrationCertificates` collection) holds the instrument, calibration date, certificate number, next-due date, and an upload of the certificate page. This is distinct from the **weekly verification** log on the Verify tab (see below).
- **Tools** — a register of workshop tools and each technician's issued kit, tagged by who holds them (`tools.ownerType`: `workshop` or `technician`, same "who's assigned" idea as Vehicles). A "Log a check" card at the top writes a flat, append-only check history (`toolChecks` collection — pass/fail + notes, no due-date/recurrence, unlike Calibration or Mandatory Training) against whichever tool is picked. New `tools` and `toolChecks` collections. A **shared workshop tool** can also carry a `responsibleTechnicianId` — "the technician in charge" — without becoming their personal kit (that's what `ownerType: 'technician'` + `assignedTechnicianId` means instead). Set via a dedicated **"Assign to technician"** quick action on each workshop tool's card (`view-tool-assign`) rather than the full edit form, since it's meant to be a fast, single-purpose action — no new collection or rules change, just one more field on the existing `tools` doc.

An **expiry banner** on the tab (and the badge on the Company Documents chip) rolls up everything expired or expiring within 60 days across all five sections. Two letterheaded reports live **inside the Audit tab itself** (not on Reports, since they're never sent to a client): "Print compliance pack" (all five sections + expiry summary, one document) and, inside the Calibration chip, "Print calibration register" (the SANAS lab + certificate table).

### It's an add-on, not a given

The whole Audit tab is gated behind a per-company **`audit` add-on**, off by default for every company (existing ones included) until a superadmin switches it on:

- New `companyAddons/{companyId}` collection — one boolean/number field per add-on (e.g. `audit: true`), plus an optional `${key}Price` override per add-on, `updatedAt`. Kept **separate from `companies/{companyId}`** on purpose: that doc also carries the superadmin's private notes and usage figures, and Firestore grants read access per document, not per field, so letting a company's own admin read `companies` to check an add-on flag would hand them those private fields too. `firestore.rules`: read = superadmin or that company's own admin; write = superadmin only.
- `admin.html` → a company's detail view has a generic **Add-ons** card, data-driven off an `ADDONS` catalog (`{key, label, description, kind: 'boolean'|'quantity', price, unit, includedByPlan}`, defined next to `PLAN_MONTHLY_PRICE`, prices kept in sync with vigilfire.github.io's pricing page) — one row per entry (a checkbox for `boolean`, a quantity + per-unit price for `quantity`), rendered by `renderAddonsCard()` and saved by a single generic `onAddonChange(key)` (same direct-Firestore-write-then-toast pattern as Plan/Status). Each company can override an add-on's default price via its own `${key}Price` field (a negotiated rate). A `quantity` add-on can also carry `includedByPlan` (a per-plan free count, e.g. Business includes 2 trainees free, Pro includes 5 — Basic/Growth include none) — the stored quantity is always the company's real total; `billableQuantity()` subtracts what that plan includes before pricing kicks in, and the card shows the included/billable breakdown live. A future add-on is just one more `ADDONS` entry — it appears in every company's detail view, the Monthly column, and the MRR stat automatically; no other admin.html change needed for the billing side. **The feature side is separate and must still be built per add-on/plan bucket** — `audit` and the four-tier plan (below) are enforced; `removeBranding`, `extraTechnicians` and `extraAdminLogins` are still billing-tracking only, nothing in `index.html` checks them yet.
- The companies **list** now has a **Monthly** column (plan price + that company's add-on total) and the **MRR** stat includes add-on revenue for active/past-due companies — both fed by a second collection-wide listener, `startCompanyAddonsListener()` (superadmin can list the whole `companyAddons` collection unfiltered, same as `companies`), cached in `companyAddonsCache` keyed by companyId. `addonMonthlyCharge(addons, plan)` is the one function that turns a company's `companyAddons` doc into a Rand figure (the `plan` argument only matters for an `includedByPlan` add-on) — used by the detail view, the list, and the MRR stat alike. Changing a company's plan (`onDetailPlanChange`) re-renders its Add-ons card, since that can change how many of a quantity add-on come included free.
- **Future**: a Zoho Books (or similar) sync is expected to read this pricing data eventually — `addonMonthlyCharge()` plus `PLAN_MONTHLY_PRICE[company.plan]` is the intended source of truth for what to invoice a company each month.
- The main app fetches `companyAddons/{currentCompanyId}` once at login (any signed-in user of that company, not just its admin — see "Four-tier plan gating" below for why that read was widened) into `currentCompanyAddons`; `setupRoleUI()` uses it to show/hide the Audit nav button, and `showView()` has a belt-and-suspenders redirect if the Audit views are reached while neither the add-on nor the Business/Pro plan applies.
- **Enforced server-side, not just hidden in the UI**: a `hasAuditAddon(companyId)` rule helper is ANDed onto every verb of `branches`, `vehicles`, `companyDocuments`, `calibrationCertificates`, `tools` and `toolChecks`, and onto the `company-files/{companyId}/{path=**}` Storage write rule — so a company without the add-on (and below Business plan) can't write to any of these even via a direct API call. Read of files already uploaded stays available if the add-on is later switched off, so historical evidence doesn't go dark.

### "Calibration" renamed to "Weekly verification"

The bottom-nav **Calib.** tab is now **Verify**, and the "Calibration register" it holds is now the **"Weekly Verification Register (SANS 1475 Annex A)"** — it always recorded the weekly checks of scales/gauges against reference instruments, which is *verification*, not calibration. This is a **UI-only rename**, not part of the Audit add-on: the `calibrations` Firestore collection and the `canCalibrate` technician permission field are unchanged, so there is no data migration, and every company keeps it regardless of the Audit add-on. The real (annual, external, SANAS) calibration register is the **Calibration** chip on the Audit tab above.

### Deploying it

- `firestore.rules`: `companyAddons` match block + `hasAuditAddon` helper, plus that helper ANDed onto `branches`/`vehicles`/`companyDocuments`/`calibrationCertificates`. Client `list` queries on those four still filter `where('companyId','==', <own>)` as before. **Re-publish `firestore.rules`.**
- `storage.rules`: `company-files/{companyId}/{path=**}` write condition gained the same `hasAuditAddon`-equivalent check via `firestore.get()` on `companyAddons/{companyId}`. **Re-publish `storage.rules`** (`firebase deploy --only storage`).
- `firestore.indexes.json`: no change.
- `functions/index.js`: no change this round (the `ACTIVITY_COLLECTIONS` additions for `branches`/`vehicles`/`companyDocuments`/`calibrationCertificates` were already deployed).
- No backfill needed — every company (new or existing) has no `companyAddons` doc until a superadmin ticks the checkbox for them, and a missing doc means "off."

## Vigil Core + module pricing (Trainee / Workshop / Auditing)

There's no named-plan tier any more — every company is on **Vigil Core**
(seats + core servicing, described below) and independently buys whichever
of 3 feature modules it needs. `functions/pricing.js` (mirrored inline in
`admin.html`, same "no shared build step" reasoning as everywhere else this
pattern is used) is the source of truth, and the marketing site's #pricing
section publishes the same figures — change all three together. All prices
exclude VAT.

**Vigil Core — R2,499/mo, included with every company:**
1 admin login, 3 technician logins, unlimited sites, maintenance forms, the
printable site register, and the client reports: Certificate of
Maintenance, Pressure Test Report, Recharge Report, Condemned Unit report
(incl. the 7-day client response flow), and emailing any of these direct to
a client. (Those reports were a separate R1,599 Client Module until it was
folded into Core.)

**The 3 modules, each an independent flat monthly add-on:**

| Module | Price | Unlocks |
|---|---|---|
| **Trainee** | R1,449/mo | Trainee logbook and competency tracking. Includes 2 trainee logins. |
| **Workshop** | R1,899/mo | Weekly verification, toolbox talks, and mandatory training — functions and reports. |
| **Auditing** | R1,999/mo | Everything under the Audit tab: Company Documents, Employees, Vehicles, Workshops, Calibration register, and technician/workshop tool registers. Includes 1 workshop. |

The Competent Person role isn't part of this pricing model at all —
account creation is completely ungated, same as before any pricing work
touched this codebase (it predates the module
split and doesn't map cleanly onto any one module).

Add-ons stack on top of Core and, where relevant, their module:

- **Extra technician** — R249/mo each, beyond Core's 3 included.
- **Extra admin** — R149/mo each, beyond Core's 1 included.
- **Extra trainee** — R149/mo each, beyond the Trainee Module's 2 included
  (only meaningful once that module is bought).
- **Extra workshop** — R1,279/mo each, beyond the Auditing Module's 1
  included (only meaningful once that module is bought).

### Where the modules/add-ons actually live

`companies/{companyId}.modules`/`.addOns` are the superadmin's own fields
(set in admin.html's company detail view) but **that doc stays
superadmin-read-only** — a company's own admin, let alone a technician or
trainee, can never read it (it also carries private notes/usage, and
Firestore grants read access per document, not per field). So `{modules,
addOns}` is *mirrored* onto `companyAddons/{companyId}` — a lighter, safe-
to-read doc — every time either changes:

- `onAddOnsChange()` (admin.html) writes both onto `companies/{id}` and
  mirrors both onto `companyAddons/{id}` in one go.
- `createCompany` (functions/index.js) writes both at creation too (every
  module off, every add-on at 0 — Core only), so a brand-new company is
  gated correctly from day one.
- `firestore.rules` and Cloud Functions never need the mirror — a rule's
  `get()`/`exists()` isn't subject to the target document's own read rule
  (the same trick `isCompanyAdmin()`/`myCompanyId()` already rely on), and
  Cloud Functions use the Admin SDK, which skips rules entirely — so both
  read `companies/{companyId}` directly. Only `index.html`'s browser-side
  reads are actually blocked by that rule, which is the one place the
  mirror matters. `firestore.rules`' `companyAddons` read rule is any
  signed-in member of that company, not just its admin, since a
  technician's/trainee's own client also needs it.

### Grandfathering existing companies

Every company that existed before this pricing model shipped has no
`modules` field at all yet, and every enforcement point (Cloud Functions'
`requireCompanyModule()`/`requireAddOnCapacity()`, `firestore.rules`'
`hasTraineeModule()`/`hasWorkshopModule()`/`hasAuditAddon()`) would otherwise read that as every module off. Rather
than lock existing customers out, `scripts/migrate-to-addons-pricing.js`
backfills every such company with all 4 modules on and a deliberately
generous `addOns` object (50 extra technicians, 10 extra admins, 50 extra
trainees, 20 extra workshops) — a one-time grandfathering gesture, not a
real plan — and mirrors the same onto `companyAddons/{id}`. It also removes
the old `plan`/`billingCycle`/`seatLimit` fields from the two previous
pricing models this project went through before landing here. Safe to
re-run; it only touches companies still missing `modules`.

### Enforced in two places, not just hidden in the UI

- **`functions/index.js`**: seat/trainee/workshop counts can't be checked
  reliably by a Firestore rule (it can restrict one write, not count how
  many documents already match a query), so a shared
  `requireAddOnCapacity(db, companyId, role)` — reused by `createTechnician`
  and `reactivateTechnician` — counts active accounts of that role and
  throws `resource-exhausted` if adding one more would exceed Core's
  allowance plus add-ons (and, for trainees, requires the Trainee Module to
  be on at all). `inviteAdmin` uses the same helper for the admin role.
  `addWorkshop` does the equivalent count against the Auditing Module's
  workshop allowance before creating a `branches` doc. A separate
  `requireCompanyModule(db, companyId, moduleKey, label)` helper is the live,
  ongoing gate for each module's Cloud-Function-mediated actions
  (`createLogbookEntry`/
  `signLogbookEntry` need the Trainee Module; `signToolboxTalk` needs the
  Workshop Module) — a company that switches a module off loses that action
  immediately, not just at the next seat check.
- **`firestore.rules`**: `hasTraineeModule()`/`hasWorkshopModule()` each gate their collections' read *and* write
  (`traineeAssignments`/`traineeCompetencies`/`logbookEntries` for Trainee;
  `calibrations`/`toolboxTalks`/`mandatoryTopics` for Workshop).
  `hasAuditAddon(companyId)` now checks `companyModules(companyId
  ).auditingModule == true` and still gates every Audit-tab collection
  (including Tools — it stayed put rather than moving to the Workshop
  Module, a deliberate call to avoid splitting the Audit tab's UI across
  two module flags). Monthly checks (Competent Person) stay fully ungated,
  consistent with that role sitting outside this pricing model entirely.
- **`index.html`**: `hasTraineeModule()`/`hasWorkshopModule()`/
  `hasAuditPack()` each read the `companyAddons` mirror. The client reports
  (`openCertificate`/`openPressureTestReport`/`openRechargeReport`/
  `openCondemnedReport`/`openEmailSite`, and `emailSiteDocuments`
  server-side) were a separate Client Module; that was folded into Vigil
  Core (still R2,499/month), so they're ungated. A leftover
  `modules.clientModule` flag on older company docs is simply ignored. The
  Trainee/Workshop Modules
  gate their nav tabs and a `TRAINEE_VIEWS`/`WORKSHOP_VIEWS` navigation
  guard in `showView()`, same pattern as `AUDIT_VIEWS`.

### Inviting a second admin

This codebase had no way to add a second admin to an existing company
before a previous pricing round (only the very first admin, created
alongside the company itself, via `createCompany`) — `inviteAdmin`
(functions/index.js) mirrors `createCompany`'s own admin-creation sub-flow
(temp password + a password-reset link emailed to them, never returned to
the caller) but for an existing company, gated by Core's included admin
count (1) plus `addOns.extraAdmins`. Entry point: a "+ Invite admin" button
on the Technicians screen (`view-invite-admin`, admin-only, name + email
only — no technician number, since admins log in by email).

### Deploying it

This touches both `firestore.rules` **and** `functions/index.js`, so it
needs `firebase deploy --only firestore:rules,functions` in addition to the
usual static-file push (`index.html`/`admin.html`/`sw.js` via GitHub
Desktop). Run `scripts/migrate-to-addons-pricing.js` once, right after that
deploy, so there's no window where an existing company is live against the
new rules/functions without its backfilled `modules`/`addOns` yet.
`firestore.indexes.json` and `storage.rules` are unchanged.

## Condemned units — client notice, response tracking, medium-replacement due

When a technician condemns a unit (Equipment form → "Remove from service / condemn"), three things follow on from that, none of which needed a new top-level feature — they build on the condemn workflow, the register/certificate email pipeline, and the Due dashboard that already existed:

- **Client notice with a 7-day response requirement.** A site with any condemned unit that has no recorded action plan yet gets a **"Condemned units notice"** button on Site Detail (admin only, next to the register button) and a matching checkbox on Site → Email (alongside the register/certificate checkboxes). The letterheaded document lists every unresolved condemned unit (type, serial, location, condemned date, reason — reusing the existing `condemnedReason` free text and the `condemnedCriteria` SANS 1475 clause 5.2.6 checklist, no new "reason" UI was needed) with a fixed notice that the client must respond within 7 days with their intended action: replacement through the business, or privately. It goes out through the same `emailSiteDocuments` Cloud Function as the register and certificate — that function was already generic (up to 3 arbitrary `{kind, html, filename}` documents), so **no `functions/index.js` change was needed** to add this third document type. Sending it stamps `condemnedReportSentAt` on every included equipment doc, which starts the 7-day clock.
- **Recording the client's decision.** Once sent, the equipment form shows an admin-only "Client response" block (hidden for technicians, but always saved as-is so a technician's save can't blank it — the same UI-only role gating used elsewhere in this app) with a status line ("Awaiting response — N days left" / "Response overdue" / the recorded plan, computed by `condemnedResponseStatus()`), an action-plan dropdown (Not yet decided / Replace via company / Replace privately / Other), notes and a date. Once an action plan is recorded, the unit drops off that site's notice (nothing left to chase) but stays on the audit report below (the permanent record).
- **Audit → "Condemned units summary"** is the company-wide, standalone report (same pattern as the Calibration register) of every condemned unit ever recorded, resolved or not: site, equipment, condemned date/reason, and the same notice/response status text as the equipment form (shared via `condemnedResponseStatus()` so the two can't drift apart). This is the "report was sent, and what the client's action plan was" record for an audit.
- **Extinguishing-medium replacement reminder.** `EQUIPMENT_TYPES` now carries `mediumYears` per type — **10 years for powder/Halon/CO₂, 5 years for water/foam** (SANS 1475-1:2010 clause 4.4.2, Table 1 — not a flat 10 years). `saveEquipment()` silently computes `mediumReplaceDue` (anchored on the recharge date, falling back to the service date) — it is **never a visible/editable form field**, exactly like the user asked for it "kept in the background." It only surfaces on the **Due tab's new "Medium replacement" chip** (a 12-month lookahead, separate from the existing 1-month routine chip, since a 5–10 year interval needs a much longer horizon than routine servicing and would otherwise get buried).
- **No Firestore rules, indexes, or Cloud Functions changes** — every new field lives on the existing `equipment` doc, already writable by an assigned technician/admin under the current rules, and the email pipeline was already document-agnostic.
- **Reconditioning-workshop requirements (SANS 1475-1 Annex A)** were reviewed while building this — they don't need a new feature, they map onto what's already built: a management representative and at least one registered competent person per vehicle/workshop (admin role, Vehicles/Workshops on the Audit tab), production-control equipment verified weekly and recorded in writing (the Verify tab's Weekly Verification Register), and a specific list of required workshop tools (hydrostatic low-pressure tester, an acceptable high-pressure tester, massmeters at 0.1 kg / 1 g accuracy, a 2 mm sieve, drying equipment, an inspection light, calibrated reference masspieces) — worth checking the **Tools** register on the Audit tab has all of these on file if the business runs a reconditioning workshop.

## SACAS auditor feedback (December 2026)

Changes made after the SACAS auditor reviewed the demo. **App files only** (`index.html`, `demo.js`, `demo-data.js`, `sw.js` v49): no Firestore/Storage rules, indexes or Cloud Functions changes, so commit and push only.

- **Register:** new columns "Last charged with new medium" (date and medium, or Outstanding / No record) and "Medium replacement due". Water-type rows show static pressure (kPa) and hose length in the mass column. Pressure-test columns show "n/a" for hydrants and hose reels. Fixed a bug where saving a unit without a new recharge wiped its recharge history.
- **Inspections:** every extinguisher checklist starts with a SANS 1910 instruction-label check (original manufacturer's label, unmodified; otherwise replace, or correct the label for a known brand).
- **Clearer dates:** "Maintained / Next maintenance due" and "Pressure tested / Next pressure test due" on technician lists and the form.
- **Hydrants and hose reels:** no pressure/hydrostatic test; static water pressure in kPa recorded instead. Above-ground and underground hydrants are separate types. Seal and component checks (lip seal washer, O-rings, glands, clack washers, lug/pawl). Hose reel length field (30 m standard, 45 m+ only under a rational design).
- **People:** appointment letters for every employee; service assistants recorded under Employees; Management Representative set in the company profile and named on the certificate/register front page; technicians named as the registered competent persons. The client-side role is now shown as "Site Responsible Person".
- **Workshop:** a permanent workshop is always required; a mobile workshop is only in addition to it ("site maintenance only" removed).
- **Calibration:** covers mass pieces, master gauges and any other item sent for calibration.
- **Clause checks:** 4.5 automatic release valve (2 100 kPa, in-line after the working gauge and before the shut-off valve); Part 2 safe work practices for hose reels and hydrants.
- **Still drafts:** the Part 2 hydrant checklists were built from the auditor's list and should be checked against SANS 1475-2:2024 Annexes A–C.

## POPIA (privacy)

- `privacy.html` is a standalone, unauthenticated privacy notice (linked from the login screen) — written to be POPIA-structured but **not legal advice**; have it reviewed before relying on it for real customers. It explains each servicing company is the Responsible Party for its own technicians/site contacts, and Vigil Fire (the platform) is an Operator only.
- Creating a technician or trainee requires an admin to tick a consent-attestation checkbox ("I confirm this technician has been informed… and consents") — enforced both client-side and inside the `createTechnician` Cloud Function, which also stamps `consentConfirmedBy`/`consentConfirmedAt` on the new technician doc.
- **A company's documents are that company's alone** — consistent with Vigil Fire being an Operator only. Nobody outside the company can read its staff records (ID numbers, cell numbers, links to ID/SAQCC card photos), its Audit-tab documents, emails sent, service history, toolbox talks or weekly verification — **including the Vigil Fire superadmin**. Every uploaded file (`equipment-photos/`, `technician-photos/`, `company-files/`, `logbook-evidence/`) is closed to the superadmin too. The superadmin keeps only what the admin portal shows: the companies list and billing, site names and equipment counts, and a staff table (name, role, active, last sign-in) that comes from the `listCompanyStaff` Cloud Function, never from the staff records themselves. Covered by the "a company's documents are that company's alone" tests in `tests/rules.test.js`.
- **Background change log (device + time stamp on everything).** Every save from the app carries `lastWrite {deviceId, uid, at}` (added automatically by `installChangeStamp()` in `index.html`; the device id is the same browser-local id used for sign-off tracking). The `changeLog` / `changeLogSub` Cloud Functions (Firestore triggers on every top-level document and every sub-collection document) write one `changeLog` entry per create/update/delete: company, record, action, the fields that changed (before → after), who (from the write's auth context, which a client can't fake), their name and role, device id, and the server time. Server-function writes are logged as `source: "server"` with the device id those functions already record. ID numbers, cell numbers, signatures, logos and any file link or embedded image are recorded only as `[private]`/`[file]`, so the log never becomes a copy of a company's documents. Deletes record who and when but not the device (there's no document left to carry the stamp). `changeLog` is closed to **every** app user in `firestore.rules`, the superadmin included; the only way out is the admin portal's **Download change log (CSV)** button on a company's page (the `exportChangeLog` callable, superadmin-only, up to 5,000 changes per download, times in SAST). It's there so Vigil Fire can hand a client, auditor or dispute the record when it's requested. Each entry has `expireAt` six years out; to have Firestore delete old entries automatically, add a TTL policy on `changeLog.expireAt` (Console → Firestore → TTL) — optional, and entries are kept forever without it. Needs the `changeLog` (companyId + atMs) index in `firestore.indexes.json`, so deploy with `firestore:indexes` too.
- Any signed-in user has a **My data** button in the header (self-service data-subject access request) that downloads a JSON export of their own profile and related records (logbook entries; assignment and competencies for a trainee).
- `storage.rules` is tenant-scoped (`equipment-photos/{companyId}/{fileName}`) — **this needs Firebase Storage to actually be enabled** on the project (Console → Storage → Get Started) before `firebase deploy --only storage` will work; it wasn't enabled as of this writing, meaning photo upload may not have been functional. A narrow legacy rule keeps any pre-existing flat-path photos readable so they don't go dark.

## Sign-off fraud tracking (device/IP)

An admin still creates a technician/trainee account with just name + SAQCC number. The person then has to **complete their own profile** (ID number, cell, email, profile photo, SAQCC card photo) themselves, on the device they'll actually use — a banner nudges them, and it's *required* before they can log (trainee) or sign off (technician) a logbook entry. Completing it stamps a device id (generated client-side, stored in that browser's local storage) and the caller's real IP (read server-side off the request, never client-reported) onto their record; `createLogbookEntry` and `signLogbookEntry` capture the same two things again at that moment. None of this blocks anyone or shows a warning in the normal app flow — it's purely a record for a human to review.

- **Where to review it**: admin → Trainees → "Sign-off verification" (`view-verification`). Rows are highlighted where a logbook entry's device doesn't match the signer's/logger's registered device. Not proof of anything by itself — people replace phones — just something worth asking about if a pattern shows up.
- **New Cloud Functions**: `completeMyProfile`, `createLogbookEntry`, `signLogbookEntry` — logbook creation and sign-off no longer happen as direct client Firestore writes (see the comment in `firestore.rules` above the `logbookEntries` match block).
- **New Storage path**: `technician-photos/{companyId}/{uid}/` (profile photo + SAQCC card photo), rules in `storage.rules`.
- **Re-completing a profile** (e.g. a genuine new phone) is allowed and just archives the previous device/IP into a `deviceHistory` array on the technician doc rather than silently overwriting it.
- **Trainees get a different second document.** A trainee doesn't have a SAQCC card yet, so instead of that photo they give the date on and a photo of their training certificate (`trainingCertificateDate` / `trainingCertificatePhotoURL`). That date is the anchor for the SAQCC training-completion window (6–24 months) — separate from `traineeRegisteredDate` (when the admin registered them for their TR number) and separate from the current-supervisor period on `traineeAssignments`. All three dates show on "My training" and the admin's trainee detail screen.

## Toolbox talks

Short recorded safety briefings — a free, core feature (not gated behind the Audit add-on). A trainee can only view and sign. Every attendee signs their **own** attendance, on their own device — same device/IP fraud-tracking shape as logbook sign-offs.

- **Creating a talk is permission-gated, like weekly verification.** Admin can create; a technician can only if the admin has ticked **"Toolbox talks"** on their record (Techs tab → edit → Permissions) — a new `technicians/{uid}.canRunToolboxTalks` field, wired exactly like `canCalibrate` end to end (tech-form checkbox → `saveTechnician()` → `createTechnician` Cloud Function → a new `canRunToolboxTalks()` rule helper gating `toolboxTalks` create). A technician *without* the permission still sees the Talks tab and can view/sign talks they're invited to — the permission only gates who can log a new one.
- **Attendance is invitation-based.** The create form has an "Invite attendees" checklist (technicians + trainees, fetched fresh from the roster — not reused from a cache, since a non-admin creator won't have the admin-only Technicians/Trainees tabs' caches populated). The picked uids are stored as `invitedIds` on the talk. **Only admin and the people invited can see a talk or sign it** — `firestore.rules`' read rule checks `request.auth.uid in resource.data.invitedIds`, and `signToolboxTalk` checks the same server-side before accepting a sign-off. A non-admin's list query therefore filters `where('invitedIds','array-contains',uid)` in addition to `companyId` — this needed one new composite index (`toolboxTalks`: `invitedIds` CONTAINS + `companyId` ASCENDING, in `firestore.indexes.json`, same reason `sites`/`assignedCompetentPersons` has one). Admin's own query is unfiltered by invitation and sees every talk in the company. **Editing an existing talk's invite list isn't built** — a talk's invitees are fixed at creation; deleting an individual attendee (admin only) is the only post-creation edit available today.
- **New collection `toolboxTalks/{id}`** — the talk record itself (topic/date/presenter/notes/invitedIds) is a **direct client write**, governed by `firestore.rules` — no IP stamping needed for this part, so no Cloud Function involved.
- **New subcollection `toolboxTalks/{id}/attendees/{uid}`** — doc id is the signer's own uid, so "have I signed" is a free existence check (same trick as `traineeAssignments`/`traineeCompetencies`). Written **only** by the new `signToolboxTalk` Cloud Function — the Admin SDK bypasses `firestore.rules`, which is required here since a rule can't stamp a real server-observed IP and `requireProfileComplete` has to be enforced server-side. The rule blocks direct client `create`/`update` on this subcollection outright. Signing is idempotent — a second sign-off attempt doesn't overwrite the first, so the original device/IP evidence can't quietly be replaced.
- **Two entry points, because trainees have no bottom nav.** Admin and technician get a normal bottom-nav tab ("Talks"). A trainee reaches the exact same `view-talks` screen via a "View toolbox talks" button on "My training" instead (`setupRoleUI()` returns early for trainees — see the Competent Person section above for the same "single dedicated screen" shape) — a small "← My training" link appears on that screen only for that role.
- `functions/index.js`: new `signToolboxTalk` callable; `toolboxTalks` added to `ACTIVITY_COLLECTIONS` (creates `bumpActivity_toolboxTalks` — note attendee sign-offs are a subcollection write and don't bump it, same known gap as `equipment/inspections`).
- **Re-publish `firestore.rules`, `firestore.indexes.json` and redeploy `functions`** for this to work — a fresh composite index can take a few minutes to finish building.

### Mandatory health & safety training

A mandatory session is still just a `toolboxTalks` doc (same form, same invite/sign-off flow) — it just carries two extra fields, `mandatoryTopicId` and a denormalised `mandatoryTopicName`, set when the creator ticks "This is mandatory health & safety training" and picks a topic.

- **New `mandatoryTopics/{id}` collection** — the admin-managed catalog of required topics (name, `recurrenceMonths`, active). Read is company-wide, not admin-only, because the create-talk form needs it for its topic dropdown and a permitted technician won't have visited any admin-only screen; write is admin-only. Managed from **Talks → Manage mandatory topics** (admin only) — a simple inline list/add/edit, direct client writes, no Cloud Function.
- **Compliance is computed, not stored**, at **Talks → Training compliance** (admin only): for each active mandatory topic × each active technician/trainee, find their most recent signed attendance of any talk tagged with that topic, add the topic's `recurrenceMonths` (`addMonthsToDate()` — the same helper the SAQCC trainee-completion window uses), and run the result through the existing `expiryStatus()`/`expiryPill()` (the same "expired / due soon / ok" logic that already drives the Audit tab's document/calibration expiry).
- **Finding "most recent attendance per person per topic" needs a collection-group query.** `signToolboxTalk` copies `mandatoryTopicId` onto each `attendees/{uid}` doc from its parent talk, so `db.collectionGroup('attendees').where('companyId','==',...).where('mandatoryTopicId','==',...)` finds every sign-off for a topic company-wide in one query (`loadTrainingCompliance()` runs one per active topic, then reduces to "latest `signedAt` per uid" client-side — Firestore has no server-side GROUP BY). This needed one new **collection-group** composite index (`attendees`: `companyId` + `mandatoryTopicId`, `queryScope: "COLLECTION_GROUP"` in `firestore.indexes.json`) — a plain `COLLECTION`-scoped index doesn't cover a collection-group query, even for an equality-only filter combination. No rules change: the existing `attendees` read rule (`isCompanyAdmin(resource.data.companyId)`) is already provable off the `companyId` filter alone, collection-group or not.
- **Now part of the Audit package.** Mandatory training is a required record, so it's reportable from the Audit tab, not just tracked on-screen under Talks: a standalone **"Print training compliance report"** button (next to "Print compliance pack"), and the same data folded into the **Company compliance pack** itself as a "Mandatory health & safety training" section — overdue/never-completed entries also feed that pack's top-of-report expiry summary alongside document/vehicle/calibration expiries. One shared `computeTrainingCompliance()` function backs all three surfaces (the on-screen table, the standalone report, and the pack), so the numbers can never disagree between them.
- **Re-publish `firestore.rules`, `firestore.indexes.json` and redeploy `functions`** again for this — the collection-group index is new and can take a few minutes to finish building.

## Sales demo (no login)

`https://vigilfire.co.za/app/?demo` (the old `vigilfire.github.io/app/?demo` address redirects there) opens the real app on sample data, with no sign-in and nothing reaching Firebase. Reps land on a role picker (Administrator / Technician / Trainee / Competent Person); a dark bar at the top switches roles and has a **Reset** button. Changes stay in that browser tab only — a reload keeps them, a new tab or Reset starts fresh. Links can open straight into a role: `?demo=admin`, `?demo=technician`, `?demo=trainee`, `?demo=competent`.

- **How it works:** a one-line loader under the Firebase `<script>` tags in `index.html` adds `demo-data.js` + `demo.js` only when the URL has `?demo`. `demo.js` replaces `window.firebase` with an in-browser stand-in (Auth, Firestore, Storage, and the Cloud Functions the app calls — emulated with the same checks and writes as `functions/index.js`, plus the `serviceEvents` and `staffDirectory` triggers). Without `?demo` neither file is loaded and the app is unchanged.
- **The sample company** is built by `demo-data.js`, which `scripts/seed-demo.js` now uses too — edit demo content in that one file. The browser demo also completes each person's profile and the trainee's draft logbook entry, so every sign-off works live.
- **Emails aren't sent** — the send is logged as normal and a "Demo: … nothing was sent" note appears.
- **Keep it in step:** if `index.html` starts using a Firebase call or Cloud Function `demo.js` doesn't know, that one action reports "not available in the demo". Add it to `demo.js` (Cloud Functions go in its `CALLABLES`).

## Internal admin section & multi-tenancy (optional, superadmin only)

Vigil Fire can host **more than one company** in the same Firebase project — each with its own sites, technicians and letterhead, fully isolated from every other company by `firestore.rules`. A separate, unlisted page (`admin.html`) lets one operator account manage every company: set its plan, seat limit and status, and add new companies. This is entirely optional — if you're self-hosting for a single company, you can ignore all of this and just give every document the same `companyId` (see step 6 above).

**How isolation works:** every tenant-scoped document (`technicians`, `sites`, `equipment`, `logbookEntries`, `traineeAssignments`, `traineeCompetencies`, `calibrations`, `monthlyChecks`, `serviceEvents`, `emailLog`, `settings`, `branches`, `vehicles`, `companyDocuments`, `calibrationCertificates`, `toolboxTalks`, `mandatoryTopics`, `tools`, `toolChecks`) carries a `companyId` field, and `firestore.rules` requires an admin's own `companyId` to match a document's before granting access. A separate `companies/{companyId}` collection holds the plan/seat/status/notes an operator manages, gated by a `superadmin` custom claim that only `admin.html` ever checks or grants — ordinary company admins, technicians and trainees never see or need it.

**Deploying it, one time:**

1. Deploy the updated rules and functions (adds `grantSuperadmin`, `createCompany`, `createTechnician`, and the `bumpActivity_*` triggers that keep each company's `lastActivityAt` current):
   ```
   firebase deploy --only functions,firestore:rules
   ```
2. If this project already has data from before the multi-tenant change, backfill it once (safe to re-run):
   ```
   cd scripts
   npm install
   node migrate-to-multitenant.js /path/to/serviceAccountKey.json
   ```
   Get the service-account key from Firebase Console → **Project settings → Service accounts → Generate new private key**. Never commit it — `.gitignore` already excludes anything named like a key in `scripts/`.
3. Firebase Console → **Authentication → Users → Add user** — create (or reuse) the one account that should ever reach the admin section. Its email must match `SUPERADMIN_EMAIL` (defaults to the hardcoded value in `functions/index.js` unless you set `SUPERADMIN_EMAIL` in `functions/.env` and redeploy functions).
4. Open `admin.html` (same host as `index.html`, e.g. `https://vigilfire.co.za/app/admin.html`), sign in with that account, and click **Grant myself admin access**. This calls `grantSuperadmin`, which checks the email allowlist server-side and sets the custom claim — it's the only way the claim is ever set; no client write can grant it.
5. From the companies list, **+ Add company** creates a new tenant: a `companies/{id}` document plus its first admin account, which receives an email (via Resend — see the section below) with a link to set their password and sign in at the normal app URL.

**Notes:**
- `admin.html` is not linked from anywhere in `index.html` and isn't listed in `manifest.json` — it deploys as a plain static file alongside the app. That's convenience, not the security boundary; the actual gate is the `superadmin` claim plus `firestore.rules`, so it's fine that the URL is guessable.
- Seat limits are enforced in the `createTechnician` Cloud Function (a Firestore rule can't reliably count a collection before allowing a write), so technician/trainee creation in `index.html` now goes through that callable instead of writing the `technicians` document directly.
- Plan prices and default seat limits live in `functions/planConstants.js` **and** a duplicate copy inline in `admin.html` — there's no shared build step between the two, so update both when a price changes.
- Technician numbers are still one flat, globally-unique namespace across every company (the sign-in form has no company selector) — that's an existing constraint carried over unchanged, not something new here.

## Emailing the register & certificate (optional)

This lets an administrator email a site its **printable register** and/or **service certificate** as PDF attachments, straight from the site screen, with every send recorded in an `emailLog` collection ("Last emailed …" shows on the site). It uses a Cloud Function plus [Resend](https://resend.com) for delivery, so it needs the **Blaze** plan (pay-as-you-go; this usage sits comfortably in the free monthly allowances).

Until this is set up, the **Email to site** button still appears but explains that delivery isn't switched on yet.

### What deploys where

Vigil Fire has **two** deploy targets. Phase A (service type, contact fields, email) touches both:

| You changed… | Goes to… | How |
|---|---|---|
| `index.html`, `admin.html`, `sw.js`, `manifest.json`, icons | GitHub Pages (`https://vigilfire.co.za/app/`) | `git commit` + `git push origin main` |
| `functions/` | Firebase Cloud Functions | `firebase deploy --only functions` |
| `firestore.rules` | Firebase Firestore rules | `firebase deploy --only firestore:rules` (or paste in the console) |
| `firebase.json`, `.firebaserc`, `firestore.indexes.json` | nothing runs them directly — they configure the `firebase` CLI | commit them so the CLI works for anyone with the repo |
| `scripts/` | nowhere — run by hand from a developer machine, never deployed | `node scripts/migrate-to-multitenant.js …` |

The service-type label and contact fields (A1) need **only** the static-site push plus re-publishing `firestore.rules`. The rest of this section is for the email feature (A2).

### Step 0 — install the tools (one time, on the machine you deploy from)

You need **Node.js 20+**, **npm** (comes with Node), the **Firebase CLI**, and **Git**. On Windows PowerShell:

```
winget install OpenJS.NodeJS.LTS
winget install Git.Git
```

Close and re-open PowerShell so the new `PATH` takes effect, then:

```
npm install -g firebase-tools
```

Check everything resolves:

```
node -v          # v20.x or newer
npm -v
git --version
firebase --version
```

### Step 1 — install the function's dependencies

```
cd d:\Sapphorion\sapphorion\app\functions
npm install
cd ..
```

This downloads `firebase-admin`, `firebase-functions`, `puppeteer-core`, `@sparticuz/chromium` and `resend` into `functions/node_modules` (a few hundred MB — Chromium is large). It is git-ignored and never committed; the deploy rebuilds it in the cloud.

### Step 2 — sign in and select the project

```
firebase login          # opens a browser — use the Google account that owns the "vigil-fire" Firebase project
firebase use vigil-fire # .firebaserc already points here, so this just confirms it
```

### Step 3 — create the Resend API key and store it as a secret

1. Sign up at https://resend.com. **API Keys → Create API Key** (a "Sending access" key is enough). Copy the value (starts `re_…`).
2. Store it in Google Secret Manager (never in a file):
   ```
   firebase functions:secrets:set RESEND_API_KEY
   ```
   Paste the key at the hidden prompt. If asked to enable the Secret Manager API or grant access, say yes.

### Step 4 — deploy the function and the rules

```
firebase deploy --only functions,firestore:rules
```

The **first** functions deploy on a project also enables the Cloud Functions, Cloud Build, Artifact Registry and Cloud Run APIs and may ask to set an Artifact Registry cleanup policy — accept the defaults. It takes roughly 3–8 minutes. Success looks like:

```
✔  functions[emailSiteDocuments(us-central1)] Successful create operation.
✔  firestore: released rules firestore.rules to cloud.firestore
```

### Step 5 — turn the feature on and push the app

1. In `index.html`, change `const EMAIL_SENDING_ENABLED = false;` to `true`.
2. `sw.js` is already bumped to `vigil-fire-v2` in this change — that's enough for this push. **On any later change** to `index.html` or `sw.js`, bump it again (`-v3`, `-v4`, …).
3. Commit and push:
   ```
   cd d:\Sapphorion\sapphorion\app
   git add -A
   git commit -m "Phase A: service type, site contacts, email register/certificate"
   git push origin main
   ```
4. GitHub Pages rebuilds in about a minute. On an already-open app the service worker picks up the new version on the next launch, then one more reload; force it now with **Ctrl+Shift+R**.

### Step 6 — test (test mode: your own address only)

Until a domain is verified in Resend, it delivers **only to the email address that owns the Resend account**, and the sender shows as `onboarding@resend.dev`.

1. Sign in as an administrator, open a site, set its **Site email** to your Resend-account address.
2. (Optional, to test the certificate too) mark the site **complete**.
3. **Email to site → tick Printable site register → Send.**
4. Expect the status line to go `Preparing documents…` → `Sending…` → `Sent to …`. Check your inbox and spam. The site now shows "Last emailed …", and there's a document in Firestore → **emailLog**.
5. If it fails, the red status line and `firebase functions:log` show why.

### Step 7 — going live with a real sender (later)

1. Register a domain (e.g. `vigilfire.co.za` — about R75/year; no mailbox needed).
2. Resend → **Domains → Add Domain**, add the SPF/DKIM/DMARC records it shows at your registrar, wait for it to verify.
3. Copy `functions/.env.example` to `functions/.env` and set:
   ```
   EMAIL_FROM="Vigil Fire <certificates@vigilfire.co.za>"
   ```
4. `firebase deploy --only functions`. It can now send to any recipient.

Replies go to the **company email** in your Company profile (set `EMAIL_REPLY_TO` in `functions/.env` to override).

### Troubleshooting

- **`firebase` / `node` "not recognized"** — the shell was open before the install. Close and re-open PowerShell. If still missing, `npm config get prefix` and add that folder to your `PATH`.
- **Deploy fails with "User code failed to load … Timeout after 10000"** — the code isn't broken; this machine is just slow to load it (it takes 5–8 s here, partly antivirus scanning `node_modules`), right at the CLI's 10-second limit. Give it longer for that one PowerShell session: `$env:FUNCTIONS_DISCOVERY_TIMEOUT=60; firebase deploy --only functions` (the value is in seconds).
- **Deploy says a paid plan is required** — the project must be on **Blaze**. (Vigil Fire already is.)
- **Deploy stalls at "building"** — open Firebase Console → Functions, and Google Cloud Console → Cloud Build, to see the build log.
- **Email fails with "Could not render the … to PDF"** — a `@sparticuz/chromium` / `puppeteer-core` version mismatch. In `functions/`, run `npm install @sparticuz/chromium@latest` and set `puppeteer-core` to the matching major version listed in that package's README, then redeploy.
- **Email fails mentioning testing / your own address** — you're in Resend test mode; send to the Resend account owner's address, or verify a domain (Step 7).
- **Function returns "Only an administrator can email site documents"** — the signed-in user's `technicians/{uid}` document doesn't have `role: "admin"`.
- **Nothing arrives, no error** — check spam; in test mode also confirm the recipient is exactly the Resend account email.

### Notes

- `firebase.json`, `.firebaserc`, `firestore.indexes.json` and `functions/` are harmless to GitHub Pages (it just serves the static files). `functions/node_modules` and `functions/.env` are git-ignored.
- The `emailLog` rules (admin-read; only the function writes) are in `firestore.rules` — **re-publish it** after this change.
- The PDF is rendered server-side with headless Chromium from the same HTML the app prints, so the emailed document matches the on-screen register / certificate.
- The function deploys to **us-central1** and the app's callable client uses the same region by default — leave both as-is even if your Firestore is in Europe.
