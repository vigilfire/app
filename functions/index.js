/**
 * Vigil Fire — Cloud Functions
 *
 * © 2026 Sapphorion (vigilfire1@gmail.com). All rights reserved.
 * This source is proprietary. Unauthorized copying, distribution, or use of
 * this file, in whole or in part, is prohibited without express permission.
 * Build/provenance stamp: SAPPH-VF-1bcbdcf759acb7e78bbb
 *
 * emailSiteDocuments: an admin-only callable that renders the site register
 * and/or service certificate (HTML built by the web app) to PDF with headless
 * Chromium, emails them to the site as attachments via Resend, and writes an
 * audit entry to the `emailLog` collection.
 *
 * Setup and deploy steps are in ../SETUP.md ("Emailing the register &
 * certificate").
 */

const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { onDocumentWritten, onDocumentWrittenWithAuthContext } = require("firebase-functions/v2/firestore");
const { defineSecret } = require("firebase-functions/params");
const logger = require("firebase-functions/logger");
const admin = require("firebase-admin");
const crypto = require("crypto");
const { CORE_INCLUDED_ADMINS, CORE_INCLUDED_TECHNICIANS, TRAINEE_MODULE_INCLUDED_TRAINEES, AUDITING_MODULE_INCLUDED_WORKSHOPS } = require("./pricing");

// NB: @sparticuz/chromium, puppeteer-core and resend are require()d lazily
// inside the handler, not here. Loading them at module scope pushes cold-start /
// deploy-time source analysis past Firebase's 10s discovery budget.

admin.initializeApp();

// FieldValue/Timestamp come from the modular firebase-admin/firestore entry
// point (the namespaced admin.firestore.FieldValue is undefined inside the
// Functions emulator). Required lazily, like the other heavy modules, so
// deploy-time discovery doesn't load the Firestore client.
function fsMod() {
  return require("firebase-admin/firestore");
}

// Secret — set with: firebase functions:secrets:set RESEND_API_KEY
const RESEND_API_KEY = defineSecret("RESEND_API_KEY");

// Non-secret config, read at runtime from functions/.env (git-ignored) with
// sensible defaults. Until a domain is verified in Resend, EMAIL_FROM stays as
// the Resend onboarding sender and mail only reaches the Resend account owner's
// own address; after verifying e.g. vigilfire.co.za, set
//   EMAIL_FROM="Vigil Fire <certificates@vigilfire.co.za>"
// in functions/.env and redeploy. EMAIL_REPLY_TO blank => use the company email
// from settings/company (so a client's reply reaches the servicing company).
const DEFAULT_EMAIL_FROM = "Vigil Fire <onboarding@resend.dev>";
function emailFrom() {
  return (process.env.EMAIL_FROM || "").trim() || DEFAULT_EMAIL_FROM;
}
function emailReplyToOverride() {
  return (process.env.EMAIL_REPLY_TO || "").trim();
}

const MAX_DOCUMENTS = 3;
const MAX_HTML_BYTES = 2 * 1024 * 1024; // 2 MB of HTML per document

function isValidEmail(s) {
  return /^\S+@\S+\.\S+$/.test(s);
}

// Same fabricated domain the app has always used for a technician-number
// login (there's no real inbox behind it — sign-in resolves the number to
// this address via `technicianLookup`, never by the user typing an email).
const TECH_EMAIL_DOMAIN = "technicians.invalid";

// A technician number becomes both a Firestore document id
// (technicianLookup/{number}) and part of a login email
// (tech<number>@technicians.invalid). A "/" makes the document path invalid
// (the call crashed with a bare INTERNAL error) and a space or other symbol
// makes the email invalid — so refuse those up front with a clear message.
function requireValidTechNumber(techNumber) {
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(techNumber)) {
    throw new HttpsError(
      "invalid-argument",
      "A technician number may only use letters, numbers, hyphens and underscores (no spaces, slashes or other symbols)."
    );
  }
}

// The one account allowed to ever hold the `superadmin` custom claim, i.e.
// the only account that can reach the internal /admin section. Set via
// SUPERADMIN_EMAIL in functions/.env if you ever need to change it without
// editing source.
function superadminEmail() {
  return (process.env.SUPERADMIN_EMAIL || "").trim() || "vigilfire1@gmail.com";
}

// A deactivated account (technicians/{uid}.active === false) may not use any
// callable. Deactivation also disables the Auth login, but an ID token issued
// before that stays valid for up to an hour, so every callable checks the
// flag as well. A doc with no `active` field predates the flag and counts as
// active — the same convention firestore.rules' isActiveMember() uses.
function requireActive(snap) {
  if (snap.exists && snap.data().active === false) {
    throw new HttpsError("permission-denied", "This account has been deactivated.");
  }
}

// A canceled company is read-only (see firestore.rules' myCompanyWritable()):
// every callable that changes records refuses. Deactivating a leaver and
// resetting a staff password stay allowed — one is a security action, the
// other is how people keep access to download their 5-year records.
async function requireCompanyWritable(db, companyId) {
  const snap = await db.collection("companies").doc(companyId || "-").get();
  if (snap.exists && snap.data().status === "canceled") {
    throw new HttpsError(
      "failed-precondition",
      "This account has been canceled and is read-only. Contact Vigil Fire to reactivate it."
    );
  }
}

async function requireSuperadmin(request) {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "Sign in first.");
  }
  if (request.auth.token.role !== "superadmin") {
    throw new HttpsError(
      "permission-denied",
      "This account is not authorised for the admin section."
    );
  }
}

async function renderPdf(html, landscape) {
  const chromium = require("@sparticuz/chromium");
  const puppeteer = require("puppeteer-core");

  // Skip the WebGL / graphics stack — we only render static HTML, and this
  // keeps the Chromium memory footprint down. Harmless if not supported.
  try {
    chromium.setGraphicsMode = false;
  } catch (e) {
    /* older @sparticuz/chromium — ignore */
  }

  const browser = await puppeteer.launch({
    args: chromium.args,
    executablePath: await chromium.executablePath(),
    headless: chromium.headless,
    defaultViewport: { width: 1240, height: 1754 },
  });
  try {
    const page = await browser.newPage();
    // The HTML comes from the client, so the page gets no scripts and no
    // network: the app's documents are self-contained (inline styles, logo
    // and signature as data: URLs), and anything else — a remote image, an
    // iframe to an internal Google address — is refused rather than fetched
    // from inside our infrastructure.
    await page.setJavaScriptEnabled(false);
    await page.setRequestInterception(true);
    page.on("request", (req) => {
      const url = req.url();
      if (url.startsWith("data:") || url === "about:blank") req.continue();
      else req.abort();
    });
    await page.setContent(html, { waitUntil: "networkidle0", timeout: 30000 });
    return await page.pdf({
      format: "A4",
      landscape: !!landscape,
      printBackground: true,
      margin: { top: "12mm", bottom: "14mm", left: "10mm", right: "10mm" },
    });
  } finally {
    await browser.close();
  }
}

exports.emailSiteDocuments = onCall(
  // Chromium needs headroom: it extracts a ~150 MB binary to /tmp and renders
  // in-process. 2 GiB keeps this reliable; the function only runs on demand.
  { secrets: [RESEND_API_KEY], memory: "2GiB", timeoutSeconds: 120 },
  async (request) => {
    const uid = request.auth && request.auth.uid;
    if (!uid) {
      throw new HttpsError("unauthenticated", "Sign in first.");
    }

    const db = admin.firestore();

    const techSnap = await db.collection("technicians").doc(uid).get();
    if (!techSnap.exists || techSnap.data().role !== "admin") {
      throw new HttpsError(
        "permission-denied",
        "Only an administrator can email site documents."
      );
    }
    requireActive(techSnap);
    const techData = techSnap.data();
    await requireCompanyWritable(db, techData.companyId);
    // No module check: emailing documents is part of Vigil Core (it was the
    // Client Module until that was folded into Core).

    const data = request.data || {};
    const siteId = String(data.siteId || "").trim();
    const to = String(data.to || "").trim();
    const message = String(data.message || "").slice(0, 2000);
    const documents = Array.isArray(data.documents) ? data.documents : [];

    if (!siteId) {
      throw new HttpsError("invalid-argument", "Missing siteId.");
    }
    if (!isValidEmail(to)) {
      throw new HttpsError("invalid-argument", "Invalid recipient address.");
    }
    if (documents.length === 0) {
      throw new HttpsError("invalid-argument", "No documents to send.");
    }
    if (documents.length > MAX_DOCUMENTS) {
      throw new HttpsError("invalid-argument", "Too many documents in one email.");
    }

    const siteSnap = await db.collection("sites").doc(siteId).get();
    if (!siteSnap.exists) {
      throw new HttpsError("not-found", "Site not found.");
    }
    const site = siteSnap.data();
    if (site.companyId !== techData.companyId) {
      // An admin may only email documents for a site in their own company —
      // otherwise this callable would let any company's admin reach any
      // other company's sites, since role alone isn't tenant-scoped.
      throw new HttpsError(
        "permission-denied",
        "Only an administrator can email site documents."
      );
    }

    let company = {};
    try {
      const c = await db.collection("settings").doc(site.companyId || "").get();
      if (c.exists) company = c.data();
    } catch (e) {
      logger.warn("Could not read the company letterhead for the sender name", e);
    }

    // Render each document to a PDF attachment.
    const attachments = [];
    const kinds = [];
    for (const d of documents) {
      const html = String(d.html || "");
      const kind = String(d.kind || "document");
      const filename = String(d.filename || `${kind}.pdf`).replace(
        /[^\w.\-]+/g,
        "_"
      );
      if (!html || Buffer.byteLength(html, "utf8") > MAX_HTML_BYTES) {
        throw new HttpsError(
          "invalid-argument",
          `Document "${filename}" is missing or too large.`
        );
      }
      let pdf;
      try {
        pdf = await renderPdf(html, d.landscape);
      } catch (e) {
        logger.error("PDF render failed", { kind, error: e.message });
        throw new HttpsError(
          "internal",
          `Could not render the ${kind} to PDF.`
        );
      }
      attachments.push({ filename, content: Buffer.from(pdf) });
      kinds.push(kind);
    }

    const companyName = company.name || "Vigil Fire";
    const subject =
      `${companyName} — ${site.name || "site"} — fire equipment ` +
      kinds.join(" & ");
    const bodyText = [
      message ||
        `Please find attached the fire equipment ${kinds.join(" and ")} for ` +
          `${site.name || "your site"}.`,
      "",
      companyName,
      [company.phone, company.email].filter(Boolean).join("  ·  "),
    ]
      .join("\n")
      .trim();

    const replyTo = emailReplyToOverride() || company.email || undefined;

    const { Resend } = require("resend");
    const resend = new Resend(RESEND_API_KEY.value());
    let providerMessageId = null;
    let status = "sent";
    let errorText = null;

    try {
      const sendRes = await resend.emails.send({
        from: emailFrom(),
        to: [to],
        replyTo,
        subject,
        text: bodyText,
        attachments,
      });
      if (sendRes.error) {
        status = "failed";
        errorText = sendRes.error.message || String(sendRes.error);
      } else {
        providerMessageId = (sendRes.data && sendRes.data.id) || null;
      }
    } catch (e) {
      status = "failed";
      errorText = e.message || String(e);
    }

    // Audit entry — written whether or not the provider accepted the message.
    const logRef = await db.collection("emailLog").add({
      siteId,
      companyId: site.companyId || null,
      siteName: site.name || "",
      sentBy: uid,
      sentByName: techData.name || "",
      recipients: [to],
      documents: kinds,
      provider: "resend",
      providerMessageId,
      status,
      error: errorText,
      sentAt: fsMod().FieldValue.serverTimestamp(),
      sentAtMs: Date.now(),
    });

    if (status === "failed") {
      throw new HttpsError(
        "internal",
        errorText || "The email provider rejected the message."
      );
    }

    return { status, emailLogId: logRef.id, providerMessageId };
  }
);

/* ========================================================================
   Internal /admin section (separate admin.html, superadmin-only — see
   SETUP.md). Three callables: grant the one-time custom claim to the
   operator's own account, provision a new tenant company, and provision a
   technician while enforcing that company's seat limit.
   ======================================================================== */

exports.grantSuperadmin = onCall(async (request) => {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "Sign in first.");
  }
  const email = (request.auth.token.email || "").toLowerCase();
  if (email !== superadminEmail().toLowerCase()) {
    throw new HttpsError(
      "permission-denied",
      "This account is not authorised for the admin section."
    );
  }
  await admin.auth().setCustomUserClaims(request.auth.uid, { role: "superadmin" });
  return { granted: true };
});

// The admin portal's staff table for one company: name, role, active and
// last sign-in only. The superadmin can't read technicians docs directly
// (firestore.rules) — those hold ID numbers, cell numbers and links to ID
// and SAQCC card photos, which only the company itself may see — so this
// hands over just the columns the portal shows and nothing else.
exports.listCompanyStaff = onCall(async (request) => {
  await requireSuperadmin(request);
  const companyId = String((request.data && request.data.companyId) || "").trim();
  if (!companyId) {
    throw new HttpsError("invalid-argument", "Missing companyId.");
  }
  const snap = await admin.firestore().collection("technicians")
    .where("companyId", "==", companyId).get();
  const staff = snap.docs.map((d) => {
    const t = d.data();
    const last = t.lastLoginAt && typeof t.lastLoginAt.toMillis === "function" ? t.lastLoginAt.toMillis() : null;
    return { name: t.name || "", role: t.role || "", active: t.active !== false, lastLoginAtMs: last };
  });
  staff.sort((a, b) => a.name.localeCompare(b.name));
  return { staff };
});

// Sanitizes a client-supplied modules/addOns object down to exactly the
// known keys with the right type — used by createCompany so admin.html's
// quote builder can hand over the package a superadmin just built with a
// prospect, without trusting arbitrary client input into either doc.
function sanitizeModules(input) {
  input = input || {};
  return {
    traineeModule: input.traineeModule === true,
    workshopModule: input.workshopModule === true,
    auditingModule: input.auditingModule === true,
  };
}
function sanitizeAddOns(input) {
  input = input || {};
  const n = (v) => Math.max(0, parseInt(v, 10) || 0);
  return {
    extraTechnicians: n(input.extraTechnicians),
    extraAdmins: n(input.extraAdmins),
    extraTrainees: n(input.extraTrainees),
    extraWorkshops: n(input.extraWorkshops),
  };
}

exports.createCompany = onCall({ secrets: [RESEND_API_KEY] }, async (request) => {
  await requireSuperadmin(request);

  const data = request.data || {};
  const name = String(data.name || "").trim();
  const adminEmail = String(data.adminEmail || "").trim();
  const adminName = String(data.adminName || "").trim();
  // Optional — the quote builder in admin.html passes the exact package a
  // superadmin just built live with a prospect, so the company starts
  // already configured as quoted instead of on bare Core. Omitted (the
  // plain "Add company" modal) still means every module off, every add-on
  // at 0.
  const modules = sanitizeModules(data.modules);
  const addOns = sanitizeAddOns(data.addOns);

  if (!name) throw new HttpsError("invalid-argument", "Company name is required.");
  if (!isValidEmail(adminEmail)) {
    throw new HttpsError("invalid-argument", "A valid admin email is required.");
  }
  if (!adminName) throw new HttpsError("invalid-argument", "Admin name is required.");

  const db = admin.firestore();
  const companyRef = db.collection("companies").doc();
  const companyId = companyRef.id;

  // Never emailed or returned to the caller — the admin sets their own
  // password via the reset link sent below, same as a normal "forgot
  // password" flow.
  const tempPassword = crypto.randomBytes(24).toString("base64url");
  let userRecord;
  try {
    userRecord = await admin.auth().createUser({
      email: adminEmail,
      password: tempPassword,
      displayName: adminName,
    });
  } catch (e) {
    throw new HttpsError(
      "already-exists",
      e.message || "Could not create the admin account — that email may already be in use."
    );
  }
  await admin.auth().setCustomUserClaims(userRecord.uid, { companyId, role: "admin" });

  const batch = db.batch();
  batch.set(companyRef, {
    name,
    status: "trialing",
    // A brand-new company starts on whatever package was quoted (every
    // module off, every add-on at 0, if none was quoted — the plain
    // "Add company" modal). That's different from an *existing* company
    // migrating onto this model, which gets backfilled to generous access
    // by scripts/migrate-to-addons-pricing.js instead — a fresh sale
    // shouldn't start with the same grandfathered capacity existing
    // customers keep.
    modules,
    addOns,
    createdAt: fsMod().FieldValue.serverTimestamp(),
    notes: "",
    usage: { storageBytes: 0, emailsSentThisMonth: 0 },
    lastActivityAt: fsMod().FieldValue.serverTimestamp(),
  });
  // Mirrors modules/addOns onto companyAddons — the doc a company's own
  // signed-in users can actually read (companies/{id} stays superadmin-
  // only). See firestore.rules' companyModules() and index.html's
  // hasTraineeModule()/hasWorkshopModule()/hasAuditPack().
  batch.set(db.collection("companyAddons").doc(companyId), {
    modules,
    addOns,
    status: "trialing",   // mirrored so the app can show the read-only banner once canceled
  });
  batch.set(db.collection("technicians").doc(userRecord.uid), {
    name: adminName,
    email: adminEmail,
    role: "admin",
    companyId,
    active: true,
    canCalibrate: false,
    createdAt: fsMod().FieldValue.serverTimestamp(),
  });
  await batch.commit();

  // Best-effort: the company and account already exist even if this send
  // fails — the operator can trigger a normal Firebase Console password
  // reset instead.
  let emailWarning = null;
  try {
    const resetLink = await admin.auth().generatePasswordResetLink(adminEmail);
    const { Resend } = require("resend");
    const resend = new Resend(RESEND_API_KEY.value());
    const sendRes = await resend.emails.send({
      from: emailFrom(),
      to: [adminEmail],
      subject: `You're set up on Vigil Fire — ${name}`,
      text: [
        `Hi ${adminName},`,
        "",
        `An administrator account for "${name}" has been created on Vigil Fire.`,
        "Set your password here, then sign in at the app with this email address:",
        resetLink,
      ].join("\n"),
    });
    if (sendRes.error) emailWarning = sendRes.error.message || String(sendRes.error);
  } catch (e) {
    emailWarning = e.message || String(e);
    logger.error("createCompany: could not email the new admin", e);
  }

  return { companyId, uid: userRecord.uid, emailWarning };
});

// Shared by createTechnician and reactivateTechnician — both need "is this
// caller an admin, and which company are they admin of."
async function requireCompanyAdmin(db, uid) {
  const snap = await db.collection("technicians").doc(uid).get();
  if (!snap.exists || snap.data().role !== "admin") {
    throw new HttpsError("permission-denied", "Only an administrator can do this.");
  }
  requireActive(snap);
  const companyId = snap.data().companyId;
  if (!companyId) {
    throw new HttpsError("failed-precondition", "Your account has no company on file.");
  }
  return companyId;
}

// Counts how many active technicians/trainees/admins of a given role a
// company already has and throws if adding one more would exceed what Core
// + add-ons allow. This has to live here, not in a Firestore rule: a rule
// can restrict a single write but can't reliably count how many documents
// already match a query before allowing the next one — same reasoning the
// old seat-limit check always used. `role` is the role being added (or
// reactivated). Competent Person accounts aren't part of this pricing round
// at all (no module or add-on mentions them) — left completely ungated,
// same as before any pricing work touched this codebase.
async function requireAddOnCapacity(db, companyId, role) {
  const companySnap = await db.collection("companies").doc(companyId).get();
  const company = companySnap.exists ? companySnap.data() : {};
  const modules = company.modules || {};
  const addOns = company.addOns || {};
  const countActive = async (r) => {
    const snap = await db.collection("technicians")
      .where("companyId", "==", companyId)
      .where("role", "==", r)
      .where("active", "==", true)
      .count().get();
    return snap.data().count;
  };
  if (role === "admin") {
    const limit = CORE_INCLUDED_ADMINS + (addOns.extraAdmins || 0);
    if ((await countActive("admin")) >= limit) {
      throw new HttpsError("resource-exhausted", `Admin seat limit reached (${limit}). Add admin seats first.`);
    }
  } else if (role === "technician") {
    const limit = CORE_INCLUDED_TECHNICIANS + (addOns.extraTechnicians || 0);
    if ((await countActive("technician")) >= limit) {
      throw new HttpsError("resource-exhausted", `Technician seat limit reached (${limit}). Add technician seats first.`);
    }
  } else if (role === "trainee") {
    if (modules.traineeModule !== true) {
      throw new HttpsError("permission-denied", "The Trainee Module isn't active for this company.");
    }
    const limit = TRAINEE_MODULE_INCLUDED_TRAINEES + (addOns.extraTrainees || 0);
    if ((await countActive("trainee")) >= limit) {
      throw new HttpsError("resource-exhausted", `Trainee limit reached (${limit}). Add trainee seats first.`);
    }
  }
}

// Each of the 3 modules is a live, ongoing gate, not just a check at the
// moment something was created — a company that switches a module off
// loses the corresponding feature immediately, same as the matching
// hasXModule() checks in firestore.rules and index.html.
async function requireCompanyModule(db, companyId, moduleKey, label) {
  const companySnap = await db.collection("companies").doc(companyId).get();
  const modules = (companySnap.exists && companySnap.data().modules) || {};
  if (modules[moduleKey] !== true) {
    throw new HttpsError("permission-denied", `The ${label} isn't active for this company.`);
  }
}
const requireTraineeModule = (db, companyId) => requireCompanyModule(db, companyId, "traineeModule", "Trainee Module");
const requireWorkshopModule = (db, companyId) => requireCompanyModule(db, companyId, "workshopModule", "Workshop Module");
const requireAuditingModule = (db, companyId) => requireCompanyModule(db, companyId, "auditingModule", "Auditing Module");

exports.createTechnician = onCall(async (request) => {
  const uid = request.auth && request.auth.uid;
  if (!uid) {
    throw new HttpsError("unauthenticated", "Sign in first.");
  }
  const db = admin.firestore();
  const companyId = await requireCompanyAdmin(db, uid);
  await requireCompanyWritable(db, companyId);

  const data = request.data || {};
  const name = String(data.name || "").trim();
  const techNumber = String(data.techNumber || "").trim();
  const password = String(data.password || "");
  const saqcc = String(data.saqcc || "").trim();
  const phone = String(data.phone || "").trim();
  const canCalibrate = !!data.canCalibrate;
  const canRunToolboxTalks = !!data.canRunToolboxTalks;
  const VALID_TECH_ROLES = ["technician", "trainee", "competent"];
  const role = VALID_TECH_ROLES.includes(data.role) ? data.role : "technician";
  const traineeRegisteredDate = role === "trainee" ? data.traineeRegisteredDate || null : null;

  if (!name || !techNumber) {
    throw new HttpsError("invalid-argument", "Name and technician number are required.");
  }
  requireValidTechNumber(techNumber);
  if (!password || password.length < 8) {
    throw new HttpsError("invalid-argument", "Set a password of at least 8 characters.");
  }
  // POPIA: the admin creating this account attests the person has been
  // informed and consents (see the Privacy notice link next to the checkbox
  // in index.html) — checked here too, not just in the client, since this is
  // the actual account-creation path.
  if (!data.consentConfirmed) {
    throw new HttpsError(
      "failed-precondition",
      "Confirm the technician has been informed and consents before creating their account."
    );
  }

  const lookupRef = db.collection("technicianLookup").doc(techNumber);
  const lookupSnap = await lookupRef.get();
  if (lookupSnap.exists) {
    throw new HttpsError("already-exists", "That technician number is already in use.");
  }

  await requireAddOnCapacity(db, companyId, role);

  const email = `tech${techNumber}@${TECH_EMAIL_DOMAIN}`;
  let userRecord;
  try {
    userRecord = await admin.auth().createUser({ email, password, displayName: name });
  } catch (e) {
    throw new HttpsError("already-exists", e.message || "Could not create the account.");
  }

  const batch = db.batch();
  batch.set(db.collection("technicians").doc(userRecord.uid), {
    name,
    techNumber,
    email,
    role,
    saqcc,
    phone,
    active: true,
    canCalibrate,
    canRunToolboxTalks,
    companyId,
    ...(traineeRegisteredDate ? { traineeRegisteredDate } : {}),
    consentConfirmedBy: uid,
    consentConfirmedAt: fsMod().FieldValue.serverTimestamp(),
    createdAt: fsMod().FieldValue.serverTimestamp(),
  });
  batch.set(lookupRef, { email, companyId });
  await batch.commit();

  return { uid: userRecord.uid };
});

exports.reactivateTechnician = onCall(async (request) => {
  const uid = request.auth && request.auth.uid;
  if (!uid) {
    throw new HttpsError("unauthenticated", "Sign in first.");
  }
  const db = admin.firestore();
  const companyId = await requireCompanyAdmin(db, uid);
  await requireCompanyWritable(db, companyId);

  const targetId = String((request.data || {}).id || "").trim();
  if (!targetId) {
    throw new HttpsError("invalid-argument", "Missing technician id.");
  }
  const targetRef = db.collection("technicians").doc(targetId);
  const targetSnap = await targetRef.get();
  if (!targetSnap.exists || targetSnap.data().companyId !== companyId) {
    throw new HttpsError("not-found", "Technician not found.");
  }
  if (targetSnap.data().active !== false) {
    return { reactivated: false }; // already active — nothing to do
  }

  // Reactivating occupies a seat exactly like creating a new technician does
  // — this is why firestore.rules blocks the active:false→true transition
  // for a plain client update and routes it here instead.
  await requireAddOnCapacity(db, companyId, targetSnap.data().role);
  await admin.auth().updateUser(targetId, { disabled: false });

  // Put them back on the sites deactivation took them off (recorded by
  // deactivateTechnician), skipping any site deleted or moved since.
  // Accounts deactivated before this was recorded have nothing to restore —
  // the admin reassigns those by hand, as before.
  const saved = targetSnap.data().sitesBeforeDeactivation || {};
  const want = new Map();
  (saved.assignedTo || []).forEach((id) => want.set(id, { tech: true }));
  (saved.assignedCompetentPersons || []).forEach((id) => want.set(id, { ...(want.get(id) || {}), competent: true }));
  const siteSnaps = want.size ? await db.getAll(...[...want.keys()].map((id) => db.collection("sites").doc(id))) : [];

  const batch = db.batch();
  let restoredSites = 0;
  siteSnaps.forEach((s) => {
    if (!s.exists || s.data().companyId !== companyId) return;
    const w = want.get(s.id);
    const upd = {};
    if (w.tech) upd.assignedTo = fsMod().FieldValue.arrayUnion(targetId);
    if (w.competent) upd.assignedCompetentPersons = fsMod().FieldValue.arrayUnion(targetId);
    batch.update(s.ref, upd);
    restoredSites++;
  });
  batch.update(targetRef, { active: true, sitesBeforeDeactivation: fsMod().FieldValue.delete() });
  await batch.commit();
  return { reactivated: true, restoredSites };
});

// Deactivation has to happen server-side: besides flipping `active`, it
// disables the person's Firebase Auth login and revokes their refresh tokens
// — a client-side flag alone only hid the app from them, while the account
// itself could still sign in and use the database directly. It also removes
// them from every site in the company (both maintenance and Competent Person
// assignments), not just the sites the admin's own screen happened to have
// loaded. Their records are untouched — they're compliance history.
exports.deactivateTechnician = onCall(async (request) => {
  const uid = request.auth && request.auth.uid;
  if (!uid) {
    throw new HttpsError("unauthenticated", "Sign in first.");
  }
  const db = admin.firestore();
  const companyId = await requireCompanyAdmin(db, uid);

  const targetId = String((request.data || {}).id || "").trim();
  if (!targetId) {
    throw new HttpsError("invalid-argument", "Missing technician id.");
  }
  if (targetId === uid) {
    throw new HttpsError("failed-precondition", "You can't deactivate your own account.");
  }
  const targetRef = db.collection("technicians").doc(targetId);
  const targetSnap = await targetRef.get();
  if (!targetSnap.exists || targetSnap.data().companyId !== companyId) {
    throw new HttpsError("not-found", "Technician not found.");
  }

  // Find their sites first: if a query fails (e.g. a missing index) nothing
  // has changed yet. Disabling the login first used to leave the person
  // locked out while their doc still said active and they stayed on sites.
  const sites = db.collection("sites").where("companyId", "==", companyId);
  const [techSites, competentSites] = await Promise.all([
    sites.where("assignedTo", "array-contains", targetId).get(),
    sites.where("assignedCompetentPersons", "array-contains", targetId).get(),
  ]);

  await admin.auth().updateUser(targetId, { disabled: true });
  await admin.auth().revokeRefreshTokens(targetId);

  const batch = db.batch();
  // Remember which sites they were on, so reactivateTechnician can put them
  // back. Skipped if already deactivated: a repeat call finds no sites and
  // must not overwrite the list saved the first time.
  const alreadyInactive = targetSnap.data().active === false;
  batch.update(targetRef, {
    active: false, deactivatedAt: fsMod().FieldValue.serverTimestamp(), deactivatedBy: uid,
    ...(alreadyInactive ? {} : { sitesBeforeDeactivation: {
      assignedTo: techSites.docs.map((d) => d.id),
      assignedCompetentPersons: competentSites.docs.map((d) => d.id),
    } }),
  });
  techSites.forEach((d) => batch.update(d.ref, { assignedTo: fsMod().FieldValue.arrayRemove(targetId) }));
  competentSites.forEach((d) => batch.update(d.ref, { assignedCompetentPersons: fsMod().FieldValue.arrayRemove(targetId) }));
  await batch.commit();
  return { deactivated: true };
});

// Technician/trainee/Competent Person logins use a made-up email address
// (tech<number>@technicians.invalid), so there's no "forgot password" email
// to fall back on — this lets the person's own company admin set a new
// temporary password instead. Admin accounts have real emails and use the
// normal reset link, so they're excluded here.
exports.setStaffPassword = onCall(async (request) => {
  const uid = request.auth && request.auth.uid;
  if (!uid) {
    throw new HttpsError("unauthenticated", "Sign in first.");
  }
  const db = admin.firestore();
  const companyId = await requireCompanyAdmin(db, uid);
  const data = request.data || {};
  const targetId = String(data.id || "").trim();
  const password = String(data.password || "");
  if (!targetId) throw new HttpsError("invalid-argument", "Missing account id.");
  if (password.length < 8) throw new HttpsError("invalid-argument", "Set a password of at least 8 characters.");
  const targetSnap = await db.collection("technicians").doc(targetId).get();
  if (!targetSnap.exists || targetSnap.data().companyId !== companyId || targetSnap.data().role === "admin") {
    throw new HttpsError("not-found", "Account not found.");
  }
  await admin.auth().updateUser(targetId, { password });
  // Signs them out everywhere, so an old session can't carry on after a reset.
  await admin.auth().revokeRefreshTokens(targetId);
  return { updated: true };
});

// Qualifying a trainee turns their account into a technician one (same login,
// same history, new permanent number). It occupies a technician seat, so it's
// seat-checked here exactly like createTechnician — as a plain client write it
// let a company add technicians past its limit by qualifying trainees.
exports.qualifyTrainee = onCall(async (request) => {
  const uid = request.auth && request.auth.uid;
  if (!uid) {
    throw new HttpsError("unauthenticated", "Sign in first.");
  }
  const db = admin.firestore();
  const companyId = await requireCompanyAdmin(db, uid);
  await requireCompanyWritable(db, companyId);

  const data = request.data || {};
  const targetId = String(data.id || "").trim();
  const newNumber = String(data.techNumber || "").trim();
  if (!targetId) throw new HttpsError("invalid-argument", "Missing trainee id.");
  if (!newNumber) throw new HttpsError("invalid-argument", "Enter a technician number.");

  const targetRef = db.collection("technicians").doc(targetId);
  const targetSnap = await targetRef.get();
  if (!targetSnap.exists || targetSnap.data().companyId !== companyId || targetSnap.data().role !== "trainee") {
    throw new HttpsError("not-found", "Trainee not found.");
  }
  const t = targetSnap.data();
  if (newNumber !== t.techNumber) {
    requireValidTechNumber(newNumber);
    const taken = await db.collection("technicianLookup").doc(newNumber).get();
    if (taken.exists) throw new HttpsError("already-exists", "That technician number is already in use.");
  }

  await requireAddOnCapacity(db, companyId, "technician");

  const batch = db.batch();
  batch.update(targetRef, { role: "technician", techNumber: newNumber });
  batch.set(db.collection("technicianLookup").doc(newNumber), { email: t.email, companyId });
  if (t.techNumber && t.techNumber !== newNumber) {
    batch.delete(db.collection("technicianLookup").doc(t.techNumber));
  }
  batch.set(db.collection("traineeAssignments").doc(targetId), {
    status: "completed",
    completedAt: fsMod().FieldValue.serverTimestamp(),
    completedBy: uid,
  }, { merge: true });
  await batch.commit();
  return { qualified: true };
});

/* ---------- staffDirectory ----------
   A name-only mirror of technicians/{uid} — { name, role, companyId, active,
   saqcc } — so colleagues can pick each other from a list (a trainee choosing
   the witnessing technician, a technician inviting people to a toolbox talk)
   while the full technicians doc, with ID numbers and device/IP history,
   stays readable only by the person and their company's admins (see
   firestore.rules). Existing docs are backfilled once by
   scripts/backfill-staff-directory.js. */
function staffDirectoryEntry(t) {
  return {
    name: t.name || "",
    role: t.role || "",
    companyId: t.companyId || null,
    active: t.active !== false,
    saqcc: t.saqcc || "",
  };
}
exports.syncStaffDirectory = onDocumentWritten("technicians/{uid}", async (event) => {
  const after = event.data && event.data.after;
  const before = event.data && event.data.before;
  const ref = admin.firestore().collection("staffDirectory").doc(event.params.uid);
  if (!after || !after.exists) {
    await ref.delete();
    return;
  }
  const next = staffDirectoryEntry(after.data());
  // Most writes to a technicians doc (e.g. the lastLoginAt stamp on every
  // sign-in) don't touch these fields — skip the rewrite for those.
  if (before && before.exists && JSON.stringify(staffDirectoryEntry(before.data())) === JSON.stringify(next)) {
    return;
  }
  await ref.set(next);
});

// A company admin inviting a second (or third, ...) admin — mirrors
// createCompany's own admin-creation sub-flow (temp password, a password-
// reset link emailed to them, never returned to the caller) but for an
// *existing* company instead of a brand-new one, gated by Core's included
// admin count (1) plus addOns.extraAdmins rather than the one admin every
// company starts with for free.
exports.inviteAdmin = onCall({ secrets: [RESEND_API_KEY] }, async (request) => {
  const uid = request.auth && request.auth.uid;
  if (!uid) {
    throw new HttpsError("unauthenticated", "Sign in first.");
  }
  const db = admin.firestore();
  const companyId = await requireCompanyAdmin(db, uid);
  await requireCompanyWritable(db, companyId);

  const data = request.data || {};
  const name = String(data.name || "").trim();
  const email = String(data.email || "").trim();
  if (!name) throw new HttpsError("invalid-argument", "Name is required.");
  if (!isValidEmail(email)) throw new HttpsError("invalid-argument", "A valid email is required.");

  await requireAddOnCapacity(db, companyId, "admin");

  const companySnap = await db.collection("companies").doc(companyId).get();
  const companyName = (companySnap.exists && companySnap.data().name) || "Vigil Fire";

  const tempPassword = crypto.randomBytes(24).toString("base64url");
  let userRecord;
  try {
    userRecord = await admin.auth().createUser({ email, password: tempPassword, displayName: name });
  } catch (e) {
    throw new HttpsError(
      "already-exists",
      e.message || "Could not create the admin account — that email may already be in use."
    );
  }
  await admin.auth().setCustomUserClaims(userRecord.uid, { companyId, role: "admin" });
  await db.collection("technicians").doc(userRecord.uid).set({
    name,
    email,
    role: "admin",
    companyId,
    active: true,
    canCalibrate: false,
    createdAt: fsMod().FieldValue.serverTimestamp(),
  });

  let emailWarning = null;
  try {
    const resetLink = await admin.auth().generatePasswordResetLink(email);
    const { Resend } = require("resend");
    const resend = new Resend(RESEND_API_KEY.value());
    const sendRes = await resend.emails.send({
      from: emailFrom(),
      to: [email],
      subject: `You're set up on Vigil Fire — ${companyName}`,
      text: [
        `Hi ${name},`,
        "",
        `You've been added as an administrator for "${companyName}" on Vigil Fire.`,
        "Set your password here, then sign in at the app with this email address:",
        resetLink,
      ].join("\n"),
    });
    if (sendRes.error) emailWarning = sendRes.error.message || String(sendRes.error);
  } catch (e) {
    emailWarning = e.message || String(e);
    logger.error("inviteAdmin: could not email the new admin", e);
  }

  return { uid: userRecord.uid, emailWarning };
});

// Workshop ("branches") creation, count-checked against the Auditing
// Module the same way createTechnician checks technician seats — a
// Firestore rule can gate the write itself but can't reliably count how
// many workshops a company already has first. Editing an existing workshop
// stays a direct client write (firestore.rules' hasAuditAddon still gates
// that) since it doesn't change the count.
exports.addWorkshop = onCall(async (request) => {
  const uid = request.auth && request.auth.uid;
  if (!uid) {
    throw new HttpsError("unauthenticated", "Sign in first.");
  }
  const db = admin.firestore();
  const companyId = await requireCompanyAdmin(db, uid);
  await requireCompanyWritable(db, companyId);

  const data = request.data || {};
  const name = String(data.name || "").trim();
  if (!name) throw new HttpsError("invalid-argument", "Give the workshop a name.");

  await requireAuditingModule(db, companyId);

  const companySnap = await db.collection("companies").doc(companyId).get();
  const addOns = (companySnap.exists && companySnap.data().addOns) || {};
  const limit = AUDITING_MODULE_INCLUDED_WORKSHOPS + (addOns.extraWorkshops || 0);
  const countSnap = await db.collection("branches")
    .where("companyId", "==", companyId)
    .where("active", "==", true)
    .count().get();
  if (countSnap.data().count >= limit) {
    throw new HttpsError("resource-exhausted", `Workshop limit reached (${limit}). Add workshop capacity first.`);
  }

  const ref = db.collection("branches").doc();
  await ref.set({
    companyId,
    name,
    address: String(data.address || "").trim(),
    phone: String(data.phone || "").trim(),
    markPermitNo: String(data.markPermitNo || "").trim(),
    markPermitIssueDate: String(data.markPermitIssueDate || ""),
    markPermitExpiryDate: String(data.markPermitExpiryDate || ""),
    notes: String(data.notes || "").trim(),
    markPermitFileURL: "",
    active: true,
    createdAt: fsMod().FieldValue.serverTimestamp(),
    updatedAt: fsMod().FieldValue.serverTimestamp(),
  });
  return { id: ref.id };
});

// The caller's real IP/user-agent — only trustworthy read here, server-side
// off the raw request, never from a client-supplied field (which would be
// trivial to fake and would defeat the point of capturing it at all).
// X-Forwarded-For is a list the caller can start themselves — anything they
// put in the header comes first, and Google's front end appends the address
// it actually saw — so the LAST entry is the one to trust, never the first.
function getCallerIp(request) {
  const req = request.rawRequest;
  if (!req) return "unknown";
  const xff = req.headers && req.headers["x-forwarded-for"];
  if (xff) {
    const hops = String(xff).split(",").map((s) => s.trim()).filter(Boolean);
    if (hops.length) return hops[hops.length - 1];
  }
  return (req.socket && req.socket.remoteAddress) || "unknown";
}
function getUserAgent(request) {
  const req = request.rawRequest;
  return (req && req.headers && req.headers["user-agent"]) || "unknown";
}

// Also refuses a deactivated account — every caller of this is a sign-off or
// record-creating action that a former employee must not be able to perform —
// and a canceled (read-only) company.
async function requireProfileComplete(snap, actionLabel) {
  requireActive(snap);
  if (snap.exists) await requireCompanyWritable(admin.firestore(), snap.data().companyId);
  if (!snap.exists || !snap.data().profileCompletedAt) {
    throw new HttpsError(
      "failed-precondition",
      `Complete your profile (ID number, cell number, email and both photos) on this device before you can ${actionLabel}.`
    );
  }
}

/* ---------- Fraud-tracking profile completion ----------
   The admin creates the account with just name/SAQCC number; the technician
   or trainee fills in the rest (ID number, cell, email, profile photo, SAQCC
   card photo) themselves, once, on the device they'll actually use. This
   callable stamps the caller's real IP and a client-generated device id onto
   their own record as a baseline — signLogbookEntry / createLogbookEntry
   later capture the same two things again, so the training centre can
   compare "the device that set up this account" against "the device that
   actually signed this entry." Re-completing (e.g. a genuine new phone)
   keeps working, but the previous device/IP is archived into deviceHistory
   rather than silently overwritten, since a profile "moving" between devices
   is itself something worth being able to review. */
exports.completeMyProfile = onCall(async (request) => {
  const uid = request.auth && request.auth.uid;
  if (!uid) {
    throw new HttpsError("unauthenticated", "Sign in first.");
  }
  const db = admin.firestore();
  const selfRef = db.collection("technicians").doc(uid);
  const selfSnap = await selfRef.get();
  if (!selfSnap.exists) {
    throw new HttpsError("not-found", "Profile not found.");
  }
  requireActive(selfSnap);
  await requireCompanyWritable(db, selfSnap.data().companyId);

  const existing = selfSnap.data();
  const isTrainee = existing.role === "trainee";
  const isCompetent = existing.role === "competent";

  const data = request.data || {};
  const idNumber = String(data.idNumber || "").trim();
  const cellNumber = String(data.cellNumber || "").trim();
  const contactEmail = String(data.contactEmail || "").trim();
  const profilePhotoURL = String(data.profilePhotoURL || "").trim();
  const saqccCardPhotoURL = String(data.saqccCardPhotoURL || "").trim();
  const trainingCertificateDate = String(data.trainingCertificateDate || "").trim();
  const trainingCertificatePhotoURL = String(data.trainingCertificatePhotoURL || "").trim();
  const appointmentLetterPhotoURL = String(data.appointmentLetterPhotoURL || "").trim();
  const deviceId = String(data.deviceId || "").trim();

  if (!idNumber || !cellNumber || !contactEmail || !profilePhotoURL) {
    throw new HttpsError("invalid-argument", "ID number, cell number, email and a profile photo are required.");
  }
  // A trainee doesn't have a SAQCC card yet — they give the date on and a
  // photo of their training certificate instead, since that's what starts
  // the 6–24 month SAQCC completion window (a technician's card has no such
  // window attached, so it doesn't need a date). A Competent Person has
  // neither — the document that actually makes them the SANS 10105-1
  // responsible person is their employer's written appointment letter.
  if (isTrainee) {
    if (!trainingCertificateDate || !trainingCertificatePhotoURL) {
      throw new HttpsError("invalid-argument", "Your training certificate date and photo are required.");
    }
  } else if (isCompetent) {
    if (!appointmentLetterPhotoURL) {
      throw new HttpsError("invalid-argument", "A photo of your appointment letter is required.");
    }
  } else if (!saqccCardPhotoURL) {
    throw new HttpsError("invalid-argument", "A photo of your SAQCC registration card is required.");
  }
  if (!isValidEmail(contactEmail)) {
    throw new HttpsError("invalid-argument", "Enter a valid email address.");
  }
  if (!deviceId) {
    throw new HttpsError("invalid-argument", "Missing device id — reload the app and try again.");
  }

  const update = {
    idNumber, cellNumber, contactEmail, profilePhotoURL,
    trustedDeviceId: deviceId,
    profileCompletedAt: fsMod().FieldValue.serverTimestamp(),
    profileCompletedIp: getCallerIp(request),
    profileCompletedUserAgent: getUserAgent(request),
    ...(isTrainee
      ? { trainingCertificateDate, trainingCertificatePhotoURL }
      : isCompetent
      ? { appointmentLetterPhotoURL }
      : { saqccCardPhotoURL }),
  };
  if (existing.profileCompletedAt) {
    update.deviceHistory = fsMod().FieldValue.arrayUnion({
      trustedDeviceId: existing.trustedDeviceId || null,
      profileCompletedAt: existing.profileCompletedAt,
      profileCompletedIp: existing.profileCompletedIp || null,
      replacedAt: Date.now(),
    });
  }
  await selfRef.update(update);
  return { completed: true };
});

/* ---------- Logbook create / sign — moved server-side for fraud tracking ----------
   Both used to be plain client Firestore writes; they're callables now so the
   device-id the client reports can be paired with a real, server-observed IP
   in the same write, and so profile completion can be required before either
   one succeeds (see requireProfileComplete). */
/* ---------- Logbook integrity rules ----------
   Answers the training provider's concerns about electronic logbooks: entries
   must be contemporaneous, detailed in the trainee's own words, backed by the
   handwritten logbook page and supporting evidence, and signed by a mentor who
   actually comments. The app is a supplementary record that supports the
   trainee's formal (handwritten) workplace logbook and PoE — it does not
   replace it. All the checks live here, server-side, where they can't be
   skipped. Every date is a South African calendar date (SAST, UTC+2, no DST). */
const LOGBOOK = {
  LATE_ENTRY_FLAG_DAYS: 2,     // logged more than this many days after the work → flagged "late entry"
  MAX_BACKDATE_DAYS: 14,       // refused outright beyond this
  LATE_SIGNOFF_FLAG_DAYS: 7,   // signed more than this many days after the work → flagged
  BATCH_WINDOW_MINUTES: 10,    // a technician signing BATCH_COUNT+ entries inside this window → flagged
  BATCH_COUNT: 5,
  MAX_PAPER_PAGES: 3,
  MAX_EVIDENCE: 8,
  MAX_LINKED_RECORDS: 20,
  MIN_COMMENTS: 30,            // mentor comments at sign-off
};
// Minimum lengths for the structured entry, in characters.
const LOGBOOK_FIELDS = [
  ["task", "Task or job", 10],
  ["equipment", "Equipment or system worked on", 3],
  ["procedure", "Procedure followed", 80],
  ["standardRef", "Standard or clause referenced", 0],
  ["findings", "Findings, faults or results", 20],
  ["learned", "What I learned", 30],
];
const SAST_OFFSET_MS = 2 * 60 * 60 * 1000;
function sastDate(ms) { return new Date(ms + SAST_OFFSET_MS).toISOString().slice(0, 10); }
function dayNumber(isoDate) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate || "");
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000 : NaN;
}
function daysBetween(fromIso, toIso) { return dayNumber(toIso) - dayNumber(fromIso); }
function readLogbookFields(src) {
  const out = {};
  LOGBOOK_FIELDS.forEach(([k]) => { out[k] = String((src && src[k]) || "").trim().slice(0, 4000); });
  return out;
}
// The first problem with an entry's content, or null. Used on create and again
// at sign-off — a draft is edited directly by the trainee, so it's re-checked.
function logbookContentProblem(fields) {
  for (const [k, label, min] of LOGBOOK_FIELDS) {
    const v = fields[k] || "";
    if (min > 0 && v.length < min) {
      return `"${label}" needs at least ${min} characters, in your own words (it has ${v.length}).`;
    }
  }
  return null;
}
// Plain-text version of the structured entry, kept in workPerformed so every
// older screen, export and backup that reads that field still shows the work.
function composeWorkPerformed(f) {
  return [["Task", f.task], ["Equipment/system", f.equipment], ["Procedure", f.procedure],
    ["Standard referenced", f.standardRef], ["Findings/results", f.findings], ["What I learned", f.learned]]
    .filter(([, v]) => v).map(([l, v]) => `${l}: ${v}`).join("\n");
}

// The maintenance records the witnessing technician (or the trainee) saved in
// the app on the entry's date — found server-side from the immutable
// serviceEvents trail, so they can't be picked or faked. Best-effort: a query
// failure (e.g. the index still building) never blocks a sign-off.
async function linkedServiceRecords(db, entry) {
  try {
    const start = dayNumber(entry.date) * 86400000 - SAST_OFFSET_MS;
    const ids = [entry.technicianId, entry.traineeId].filter(Boolean);
    const snap = await db.collection("serviceEvents")
      .where("recordedBy", "in", ids)
      .where("recordedAt", ">=", fsMod().Timestamp.fromMillis(start))
      .where("recordedAt", "<", fsMod().Timestamp.fromMillis(start + 86400000))
      .get();
    const events = snap.docs.map((d) => d.data()).filter((e) => e.companyId === entry.companyId);
    const siteIds = [...new Set(events.map((e) => e.siteId).filter(Boolean))];
    const siteNames = {};
    await Promise.all(siteIds.map(async (id) => {
      const s = await db.collection("sites").doc(id).get();
      if (s.exists) siteNames[id] = s.data().name || "";
    }));
    return {
      count: events.length,
      records: events.slice(0, LOGBOOK.MAX_LINKED_RECORDS).map((e) => ({
        siteId: e.siteId || null,
        siteName: siteNames[e.siteId] || "",
        equipmentId: e.equipmentId || null,
        type: e.type || "",
        serial: e.serial || "",
        location: e.location || "",
        kind: e.kind || "",
        recordedByName: e.recordedByName || "",
        at: e.recordedAt && e.recordedAt.toMillis ? new Date(e.recordedAt.toMillis()).toISOString() : null,
      })),
    };
  } catch (e) {
    logger.warn("linkedServiceRecords failed", { error: e.message });
    return { count: 0, records: [], error: true };
  }
}

exports.createLogbookEntry = onCall(async (request) => {
  const uid = request.auth && request.auth.uid;
  if (!uid) {
    throw new HttpsError("unauthenticated", "Sign in first.");
  }
  const db = admin.firestore();
  const traineeSnap = await db.collection("technicians").doc(uid).get();
  if (!traineeSnap.exists) {
    throw new HttpsError("not-found", "Profile not found.");
  }
  await requireProfileComplete(traineeSnap, "log an entry");
  const traineeData = traineeSnap.data();
  if (traineeData.role !== "trainee") {
    // Otherwise a technician could open an "entry" under their own name and,
    // naming themselves as the witness, sign it off too.
    throw new HttpsError("permission-denied", "Only a trainee can log a logbook entry.");
  }
  const companyId = traineeData.companyId;
  await requireTraineeModule(db, companyId);

  const data = request.data || {};
  const date = String(data.date || "").trim();
  const trainingType = data.trainingType === "workshop" ? "workshop" : "on-the-job";
  const siteClient = String(data.siteClient || "").trim();
  const technicianId = String(data.technicianId || "").trim();
  const deviceId = String(data.deviceId || "").trim();
  const fields = readLogbookFields(data);

  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpsError("invalid-argument", "Pick a date.");
  if (!fields.task && data.workPerformed) {
    // An app version from before the structured entry form.
    throw new HttpsError("failed-precondition", "Your app is out of date. Close Vigil Fire completely, reopen it while online, and try again.");
  }
  const problem = logbookContentProblem(fields);
  if (problem) throw new HttpsError("invalid-argument", problem);
  if (!technicianId) throw new HttpsError("invalid-argument", "Choose the technician who witnessed this.");
  if (!deviceId) throw new HttpsError("invalid-argument", "Missing device id — reload the app and try again.");

  // Contemporaneous entries: the work date is checked against the server's own
  // clock, never the phone's, and can't be changed afterwards (firestore.rules).
  const today = sastDate(Date.now());
  const lateDays = daysBetween(date, today);
  if (lateDays < 0) throw new HttpsError("invalid-argument", "That date is in the future. Log an entry on or after the day the work was done.");
  if (lateDays > LOGBOOK.MAX_BACKDATE_DAYS) {
    throw new HttpsError("invalid-argument",
      `That date is ${lateDays} days ago. Entries can't be logged more than ${LOGBOOK.MAX_BACKDATE_DAYS} days after the work — record it in your handwritten logbook and speak to your supervisor.`);
  }
  const workPerformed = composeWorkPerformed(fields);

  const witnessSnap = await db.collection("technicians").doc(technicianId).get();
  if (!witnessSnap.exists || witnessSnap.data().role !== "technician" || witnessSnap.data().companyId !== companyId) {
    throw new HttpsError("invalid-argument", "Choose a registered technician from your own company.");
  }
  const witness = witnessSnap.data();

  const ref = db.collection("logbookEntries").doc();
  await ref.set({
    traineeId: uid,
    traineeName: traineeData.name || "",
    traineeNumber: traineeData.techNumber || "",
    date, trainingType, siteClient, workPerformed,
    ...fields,
    paperPages: [],
    evidence: [],
    createdDate: today,
    lateDays,
    lateEntry: lateDays > LOGBOOK.LATE_ENTRY_FLAG_DAYS,
    technicianId,
    technicianName: witness.name || "",
    technicianSaqcc: witness.saqcc || "",
    status: "draft",
    companyId,
    createdAt: fsMod().FieldValue.serverTimestamp(),
    createdBy: uid,
    updatedAt: fsMod().FieldValue.serverTimestamp(),
    createdIp: getCallerIp(request),
    createdDeviceId: deviceId,
    createdUserAgent: getUserAgent(request),
  });
  return { id: ref.id };
});

exports.signLogbookEntry = onCall(async (request) => {
  const uid = request.auth && request.auth.uid;
  if (!uid) {
    throw new HttpsError("unauthenticated", "Sign in first.");
  }
  const db = admin.firestore();
  const techSnap = await db.collection("technicians").doc(uid).get();
  if (!techSnap.exists) {
    throw new HttpsError("not-found", "Profile not found.");
  }
  await requireProfileComplete(techSnap, "sign off a logbook entry");
  const techData = techSnap.data();

  const data = request.data || {};
  const entryId = String(data.id || "").trim();
  const comments = String(data.comments || "").trim();
  const deviceId = String(data.deviceId || "").trim();
  if (!entryId) throw new HttpsError("invalid-argument", "Missing entry id.");
  if (!deviceId) throw new HttpsError("invalid-argument", "Missing device id — reload the app and try again.");

  const entryRef = db.collection("logbookEntries").doc(entryId);
  const entrySnap = await entryRef.get();
  if (!entrySnap.exists) {
    throw new HttpsError("not-found", "Entry not found.");
  }
  const entry = entrySnap.data();
  if (entry.technicianId !== uid) {
    throw new HttpsError("permission-denied", "You are not the named witness for this entry.");
  }
  if (entry.status !== "draft") {
    throw new HttpsError("failed-precondition", "This entry has already been signed.");
  }
  await requireTraineeModule(db, entry.companyId);

  // The trainee edits a draft directly, so its content is re-checked here,
  // and the handwritten page and the mentor's own comments are required.
  const problem = logbookContentProblem(readLogbookFields(entry));
  if (problem) {
    throw new HttpsError("failed-precondition", `The trainee needs to complete this entry before it can be signed. ${problem}`);
  }
  if (!Array.isArray(entry.paperPages) || entry.paperPages.length === 0) {
    throw new HttpsError("failed-precondition", "The trainee hasn't attached a photo of their handwritten logbook page for this day yet. Ask them to add it, then sign.");
  }
  if (comments.length < LOGBOOK.MIN_COMMENTS) {
    throw new HttpsError("invalid-argument", `Add your own comments on the trainee's work (at least ${LOGBOOK.MIN_COMMENTS} characters): what they did well, what to improve, any safety points.`);
  }

  // Late sign-off and batch sign-off flags. Batch: this technician's signatures
  // in the last few minutes, including this one — when it reaches the limit,
  // every entry in the burst is flagged, not just the last.
  const nowMs = Date.now();
  const signDelayDays = daysBetween(entry.date, sastDate(nowMs));
  const windowStart = nowMs - LOGBOOK.BATCH_WINDOW_MINUTES * 60000;
  const recentSnap = await db.collection("logbookEntries")
    .where("technicianId", "==", uid).where("status", "==", "signed").get();
  const recent = recentSnap.docs.filter((d) => {
    const s = d.data().signedAt;
    return s && s.toMillis && s.toMillis() >= windowStart;
  });
  const batchCount = recent.length + 1;
  const batchSigned = batchCount >= LOGBOOK.BATCH_COUNT;
  const linked = await linkedServiceRecords(db, entry);

  const batch = db.batch();
  if (batchSigned) {
    recent.forEach((d) => batch.update(d.ref, { batchSigned: true, batchCount }));
  }
  batch.update(entryRef, {
    signDelayDays,
    lateSignoff: signDelayDays > LOGBOOK.LATE_SIGNOFF_FLAG_DAYS,
    batchSigned,
    batchCount,
    linkedRecords: linked.records,
    linkedRecordCount: linked.count,
    technicianComments: comments,
    technicianName: techData.name || "",
    technicianSaqcc: techData.saqcc || "",
    status: "signed",
    signedAt: fsMod().FieldValue.serverTimestamp(),
    signedBy: uid,
    updatedAt: fsMod().FieldValue.serverTimestamp(),
    signedIp: getCallerIp(request),
    signedDeviceId: deviceId,
    signedUserAgent: getUserAgent(request),
  });
  await batch.commit();
  return { signed: true, batchSigned, lateSignoff: signDelayDays > LOGBOOK.LATE_SIGNOFF_FLAG_DAYS };
});

/* ---------- Competent Person monthly check (SANS 10105-1) ----------
   Same fraud-tracking shape as createLogbookEntry/signLogbookEntry: a
   Competent Person's profile must be complete on this device, and the write
   is stamped with the server-observed IP plus the client's device id, not
   just accepted as a plain Firestore write — firestore.rules blocks direct
   client writes to monthlyChecks for this role for exactly that reason. */
exports.saveMonthlyCheck = onCall(async (request) => {
  const uid = request.auth && request.auth.uid;
  if (!uid) {
    throw new HttpsError("unauthenticated", "Sign in first.");
  }
  const db = admin.firestore();
  const selfSnap = await db.collection("technicians").doc(uid).get();
  if (!selfSnap.exists) {
    throw new HttpsError("not-found", "Profile not found.");
  }
  await requireProfileComplete(selfSnap, "save a monthly check");
  const selfData = selfSnap.data();
  const companyId = selfData.companyId;

  const data = request.data || {};
  const siteId = String(data.siteId || "").trim();
  const month = String(data.month || "").trim();
  const checkedByName = String(data.checkedByName || "").trim();
  const notes = String(data.notes || "").trim();
  const deviceId = String(data.deviceId || "").trim();
  const results = (data.results && typeof data.results === "object") ? data.results : {};
  const faultNotes = (data.faultNotes && typeof data.faultNotes === "object") ? data.faultNotes : {};

  if (!siteId) throw new HttpsError("invalid-argument", "Missing site.");
  if (!/^\d{4}-\d{2}$/.test(month)) throw new HttpsError("invalid-argument", "Pick a month.");
  if (!deviceId) throw new HttpsError("invalid-argument", "Missing device id — reload the app and try again.");

  const siteSnap = await db.collection("sites").doc(siteId).get();
  if (!siteSnap.exists || siteSnap.data().companyId !== companyId) {
    throw new HttpsError("not-found", "Site not found.");
  }
  const site = siteSnap.data();
  const assigned = Array.isArray(site.assignedCompetentPersons) ? site.assignedCompetentPersons : [];
  if (!assigned.includes(uid)) {
    throw new HttpsError("permission-denied", "You are not assigned to this site.");
  }

  const docId = `${siteId}_${month}`;
  const payload = {
    siteId, companyId, month, checkedByName,
    checkedBy: uid,
    recordedByName: selfData.name || "",
    results, faultNotes, notes,
    updatedAt: fsMod().FieldValue.serverTimestamp(),
    savedIp: getCallerIp(request),
    savedDeviceId: deviceId,
    savedUserAgent: getUserAgent(request),
  };
  // mergeFields, not merge:true — merge deep-merges the results/faultNotes
  // maps, so an item cleared or changed from "fault" kept its old value and
  // note and still showed under "Faults recorded". mergeFields replaces each
  // listed field whole and leaves any other field on the doc alone.
  await db.collection("monthlyChecks").doc(docId).set(payload, { mergeFields: Object.keys(payload) });
  return { saved: true };
});

/* ---------- Toolbox talk attendance ----------
   Same fraud-tracking shape as the other sign-off callables: profile must be
   complete on this device, and the write is stamped with the server-observed
   IP plus the client's device id rather than accepted as a plain client
   write. Idempotent on purpose — a second sign-off attempt doesn't overwrite
   the first, so the original device/IP evidence can't quietly be replaced. */
exports.signToolboxTalk = onCall(async (request) => {
  const uid = request.auth && request.auth.uid;
  if (!uid) {
    throw new HttpsError("unauthenticated", "Sign in first.");
  }
  const db = admin.firestore();
  const selfSnap = await db.collection("technicians").doc(uid).get();
  if (!selfSnap.exists) {
    throw new HttpsError("not-found", "Profile not found.");
  }
  await requireProfileComplete(selfSnap, "sign a toolbox talk");
  const selfData = selfSnap.data();
  await requireWorkshopModule(db, selfData.companyId);

  const data = request.data || {};
  const talkId = String(data.talkId || "").trim();
  const deviceId = String(data.deviceId || "").trim();
  if (!talkId) throw new HttpsError("invalid-argument", "Missing talk id.");
  if (!deviceId) throw new HttpsError("invalid-argument", "Missing device id — reload the app and try again.");

  const talkRef = db.collection("toolboxTalks").doc(talkId);
  const talkSnap = await talkRef.get();
  if (!talkSnap.exists || talkSnap.data().companyId !== selfData.companyId) {
    throw new HttpsError("not-found", "Talk not found.");
  }
  const invited = Array.isArray(talkSnap.data().invitedIds) ? talkSnap.data().invitedIds : [];
  if (selfData.role !== "admin" && !invited.includes(uid)) {
    throw new HttpsError("permission-denied", "You are not invited to this talk.");
  }

  const attendeeRef = talkRef.collection("attendees").doc(uid);
  const existing = await attendeeRef.get();
  if (existing.exists) {
    return { signed: true, alreadySigned: true };
  }

  await attendeeRef.set({
    companyId: selfData.companyId,
    name: selfData.name || "",
    role: selfData.role || "",
    // Copied from the parent talk so a collection-group query across every
    // talk's attendees can find "who's completed mandatory topic X and when"
    // without joining back to each parent doc.
    mandatoryTopicId: talkSnap.data().mandatoryTopicId || null,
    signedAt: fsMod().FieldValue.serverTimestamp(),
    signedIp: getCallerIp(request),
    signedDeviceId: deviceId,
    signedUserAgent: getUserAgent(request),
  });
  return { signed: true, alreadySigned: false };
});

/* ---------- Immutable service history (`serviceEvents`) ----------
   One snapshot per substantive change to an equipment record — including a
   deletion — written here by a trigger rather than by the app. A client-
   written trail could be skipped (an app closed while offline, a code path
   that forgot to log, like the Due list's "Recharged" button) and couldn't
   record deletions at all; this one sees every write that reaches the
   database and stamps who made it from the request's own auth context.
   firestore.rules blocks client writes to serviceEvents entirely. */
const SVC_FIELDS = ["serviceDate", "inspectionDate", "nextServiceDue", "pressureTestDate", "pressureTestDue",
  "weightCheckDate", "hoseReplacedDate", "rechargeDate", "condemnedDate", "status", "serviceMass",
  "ptPerformed", "rechargeRequired", "condemned", "condemnedActionPlan"];
// Fields copied from the equipment doc onto each history entry — the same
// shape the app's old client-side logServiceEvent() wrote, so existing
// entries and new ones read the same in the backup and reports.
const SVC_SNAPSHOT_FIELDS = ["type", "make", "serial", "location", "serviceDate", "inspectionDate", "nextServiceDue",
  "pressureTestDate", "pressureTestDue", "ptPerformed", "ptPrevDate", "ptTestPressure", "ptResult",
  "ptTechnicianName", "ptTechnicianSaqcc", "ptChecklist", "ptNotes", "serviceMass", "tareMass", "weightCheckDate",
  "hoseReplacedDate", "rechargeRequired", "rechargeDate", "rechargeMedium", "rechargePressureBefore",
  "rechargePressureAfter", "rechargeTechnicianName", "rechargeTechnicianSaqcc", "rechargeChecklist", "rechargeNotes",
  "condemned", "condemnedDate", "condemnedReason", "condemnedCriteria", "replacedBy", "condemnedActionPlan",
  "condemnedActionPlanNotes", "condemnedActionPlanDate", "status", "checklist", "notes", "technicianName", "saqcc"];
function serviceEventKind(p) {
  if (p.condemned) return "condemned";
  if (p.ptPerformed) return "pressure-test";
  if (p.rechargeRequired && p.rechargeDate) return "recharge";
  if (p.inspectionDate) return "service";
  return "update";
}
exports.recordServiceEvent = onDocumentWrittenWithAuthContext("equipment/{eqId}", async (event) => {
  const before = event.data && event.data.before && event.data.before.exists ? event.data.before.data() : null;
  const after = event.data && event.data.after && event.data.after.exists ? event.data.after.data() : null;
  if (!before && !after) return;
  const changed = !before || !after ||
    SVC_FIELDS.some((k) => JSON.stringify(after[k] ?? "") !== JSON.stringify(before[k] ?? ""));
  if (!changed) return;   // identity-only edit (make, location…) or a photoURL update

  const db = admin.firestore();
  const source = after || before;
  const entry = {};
  SVC_SNAPSHOT_FIELDS.forEach((k) => { entry[k] = source[k] === undefined ? null : source[k]; });

  const actorId = event.authType === "system" ? null : (event.authId || null);
  let actorName = "";
  if (actorId) {
    try {
      const t = await db.collection("technicians").doc(actorId).get();
      if (t.exists) actorName = t.data().name || "";
    } catch (e) { /* name is a convenience — the uid is the record */ }
  }

  await db.collection("serviceEvents").add({
    ...entry,
    equipmentId: event.params.eqId,
    siteId: source.siteId || null,
    companyId: source.companyId || null,
    kind: after ? serviceEventKind(after) : "deleted",
    recordedBy: actorId,
    recordedByName: actorName,
    recordedVia: event.authType || null,
    recordedAt: fsMod().FieldValue.serverTimestamp(),
  });
});

/* ---------- Company `lastActivityAt` ----------
   Bumped whenever any user in a company writes to one of these tenant-scoped
   collections, so /admin's "active this month" figure reflects real usage.
   `companies` itself is superadmin/Cloud-Function-only (see firestore.rules),
   so this can't be a client write — it has to be a trigger. One handler
   registered per collection; each is a cheap no-op unless the written
   document carries a companyId. */
const ACTIVITY_COLLECTIONS = [
  "sites", "equipment", "logbookEntries", "calibrations",
  "monthlyChecks", "serviceEvents", "traineeAssignments",
  "technicians", "emailLog", "traineeCompetencies",
  "branches", "vehicles", "companyDocuments", "calibrationCertificates",
  "toolboxTalks", "mandatoryTopics", "tools", "toolChecks",
];
ACTIVITY_COLLECTIONS.forEach((collectionId) => {
  exports[`bumpActivity_${collectionId}`] = onDocumentWritten(
    `${collectionId}/{docId}`,
    async (event) => {
      const after = event.data && event.data.after;
      const before = event.data && event.data.before;
      const doc =
        (after && after.exists && after.data()) ||
        (before && before.exists && before.data());
      const companyId = doc && doc.companyId;
      if (!companyId) return;
      await admin
        .firestore()
        .collection("companies")
        .doc(companyId)
        .set({ lastActivityAt: fsMod().FieldValue.serverTimestamp() }, { merge: true });
    }
  );
});

/* ---------- Change log (kept by Vigil Fire, not by the companies) ----------
   Every create, change and delete in every collection is appended to
   `changeLog`: which record, what changed (before -> after), who made the
   change, from which device, and when (server time). Nobody can read or
   write changeLog from a client (firestore.rules) — not the companies and
   not the superadmin. The superadmin downloads one company's log with
   exportChangeLog, to hand over when it's ever requested.

   Who: the signed-in user from the write's auth context (a client can't fake
   it). Device: the `lastWrite` stamp index.html adds to every save (the
   device id the app keeps in that browser) — only trusted when this very
   write set it, so a later server-function write never inherits an older
   client's device. Server-function writes (sign-offs, monthly checks, staff
   accounts…) are logged as "server", with the device id those functions
   already record on the document.

   Kept out on purpose: ID numbers, cell numbers, and any link to a stored
   file or embedded image (download links open the file for whoever holds
   them). The log notes that such a field changed, never its value — so the
   log itself never becomes a copy of a company's private documents. */
const CHANGELOG_SKIP = new Set([
  "changeLog",        // this log itself
  "staffDirectory",   // a mirror of technicians, already logged there
  "serviceEvents",    // already an immutable, server-written history
  "emailLog",         // already a server-written record of every send
  "technicianLookup", // derived from technicians by the staff functions
]);
// Fields whose change alone isn't worth an entry (bookkeeping, not data).
const CHANGELOG_NOISE = new Set(["lastWrite", "lastActivityAt", "updatedAt", "usage"]);
const CHANGELOG_PRIVATE = new Set(["idNumber", "cellNumber", "logo", "signature"]);
const CHANGELOG_KEEP_YEARS = 6;   // SANS 1475 asks for 5; one spare year

function changeLogValue(v, depth = 0) {
  if (v === undefined) return null;
  if (v === null || typeof v === "number" || typeof v === "boolean") return v;
  if (typeof v === "string") {
    if (/^data:/.test(v) || /firebasestorage\.googleapis\.com|[?&]token=/.test(v)) return "[file]";
    return v.length > 500 ? v.slice(0, 500) + "…" : v;
  }
  if (typeof v.toDate === "function") { try { return v.toDate().toISOString(); } catch (e) { return String(v); } }
  if (v && typeof v.path === "string" && typeof v.id === "string") return v.path;   // DocumentReference
  if (depth > 4) return "[…]";
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => changeLogValue(x, depth + 1));
  if (typeof v === "object") {
    const out = {};
    Object.keys(v).slice(0, 80).forEach((k) => {
      out[k] = CHANGELOG_PRIVATE.has(k) || /url$/i.test(k) ? "[private]" : changeLogValue(v[k], depth + 1);
    });
    return out;
  }
  return String(v);
}
function changeLogField(k, v) {
  if (v === undefined) return null;
  return CHANGELOG_PRIVATE.has(k) || /url$/i.test(k) ? "[private]" : changeLogValue(v);
}
function changeLogDiff(before, after) {
  const changes = {};
  const keys = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
  keys.forEach((k) => {
    if (CHANGELOG_NOISE.has(k)) return;
    const b = before ? before[k] : undefined, a = after ? after[k] : undefined;
    if (JSON.stringify(changeLogValue(b)) === JSON.stringify(changeLogValue(a)) &&
        !(CHANGELOG_PRIVATE.has(k) && JSON.stringify(b) !== JSON.stringify(a))) return;
    const from = changeLogField(k, b), to = changeLogField(k, a);
    // A private field that changed still shows as changed.
    changes[k] = (from === "[private]" || to === "[private]") ? { from: b === undefined ? null : "[private]", to: a === undefined ? null : "[private]" } : { from, to };
  });
  return changes;
}

async function writeChangeLog(event, path, collection) {
  if (CHANGELOG_SKIP.has(collection)) return;
  const before = event.data && event.data.before && event.data.before.exists ? event.data.before.data() : null;
  const after = event.data && event.data.after && event.data.after.exists ? event.data.after.data() : null;
  if (!before && !after) return;
  const action = !before ? "create" : (!after ? "delete" : "update");
  const changes = changeLogDiff(before, after);
  if (action === "update" && Object.keys(changes).length === 0) return;   // bookkeeping-only write

  const docId = path.split("/").pop();
  const src = after || before;
  const companyId = src.companyId ||
    (["companies", "companyAddons", "settings"].includes(collection) ? docId : null);

  // Server functions (Admin SDK) write as a service account and never set
  // lastWrite; the app sets lastWrite on every save. The device stamp counts
  // only if this very write set it.
  const serverAuth = ["service_account", "system"].includes(event.authType);
  const stampNow = !!(after && after.lastWrite && (!before || JSON.stringify(changeLogValue(before.lastWrite)) !== JSON.stringify(changeLogValue(after.lastWrite))));
  const fromApp = !serverAuth && (stampNow || (!after && !!event.authId));
  // Who: the signed-in user Firestore reports for the write (can't be faked);
  // if it reports none, the uid the app put in the stamp (actorVerified false).
  const actorId = fromApp ? (event.authId || (stampNow && after.lastWrite.uid) || null) : null;
  const actorVerified = !!(fromApp && event.authId);
  let deviceId = fromApp && stampNow ? (after.lastWrite.deviceId || null) : null;
  if (!deviceId && !fromApp && after) {
    deviceId = after.signedDeviceId || after.savedDeviceId || after.createdDeviceId || after.trustedDeviceId || null;
  }

  const db = admin.firestore();
  let actorName = "", actorRole = "";
  if (actorId) {
    try {
      const t = await db.collection("technicians").doc(actorId).get();
      if (t.exists) { actorName = t.data().name || ""; actorRole = t.data().role || ""; }
      else if (actorVerified) actorRole = "superadmin";   // the only signed-in user with no staff record
    } catch (e) { /* the uid is the record; the name is a convenience */ }
  }
  const FieldValue = fsMod().FieldValue, Timestamp = fsMod().Timestamp;
  await db.collection("changeLog").add({
    companyId: companyId || null,
    collection,
    docId,
    path,
    action,
    changes,
    actorId,
    actorName,
    actorRole,
    actorVerified,
    source: fromApp ? "app" : "server",
    authType: event.authType || null,
    deviceId: deviceId || null,
    at: FieldValue.serverTimestamp(),
    atMs: Date.now(),
    // For a Firestore TTL policy on `expireAt`, if one is ever switched on.
    expireAt: Timestamp.fromMillis(Date.now() + CHANGELOG_KEEP_YEARS * 365.25 * 864e5),
  });
}
exports.changeLog = onDocumentWrittenWithAuthContext("{collection}/{docId}", (event) =>
  writeChangeLog(event, `${event.params.collection}/${event.params.docId}`, event.params.collection));
exports.changeLogSub = onDocumentWrittenWithAuthContext("{collection}/{docId}/{sub}/{subId}", (event) =>
  writeChangeLog(event, `${event.params.collection}/${event.params.docId}/${event.params.sub}/${event.params.subId}`, `${event.params.collection}/${event.params.sub}`));

// The superadmin's download of one company's change log, for a date range.
exports.exportChangeLog = onCall(async (request) => {
  await requireSuperadmin(request);
  const d = request.data || {};
  const companyId = String(d.companyId || "").trim();
  if (!companyId) throw new HttpsError("invalid-argument", "Missing companyId.");
  const fromMs = Number(d.fromMs) || 0;
  const toMs = Number(d.toMs) || Date.now() + 864e5;
  if (toMs < fromMs) throw new HttpsError("invalid-argument", "The end date is before the start date.");
  const LIMIT = 5000; // keeps the reply well under the callable size limit
  const snap = await admin.firestore().collection("changeLog")
    .where("companyId", "==", companyId)
    .where("atMs", ">=", fromMs)
    .where("atMs", "<", toMs)
    .orderBy("atMs", "asc")
    .limit(LIMIT + 1)
    .get();
  const rows = snap.docs.slice(0, LIMIT).map((doc) => {
    const e = doc.data();
    return {
      // South African time (UTC+2, no daylight saving).
      at: new Date(e.atMs + 2 * 3600e3).toISOString().replace("T", " ").slice(0, 19) + " SAST", action: e.action, collection: e.collection, docId: e.docId,
      actorName: e.actorName || "", actorRole: e.actorRole || "", actorId: e.actorId || "", actorVerified: !!e.actorVerified,
      source: e.source || "", deviceId: e.deviceId || "", changes: e.changes || {},
    };
  });
  return { rows, truncated: snap.size > LIMIT };
});
