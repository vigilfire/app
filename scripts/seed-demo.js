/**
 * Vigil Fire — demo tenant seed script.
 *
 * Creates (or rebuilds) the demo company — companyId "demo-co" — in the LIVE
 * Firebase project, with real logins for one admin, one technician, one
 * trainee and one Competent Person.
 *
 * The data itself (sites, equipment, trainee records, audit evidence, toolbox
 * talks…) lives in ../demo-data.js, which the browser sales demo
 * (index.html?demo) builds from too — so the two always show the same
 * company. Edit the demo content there, not here. This script only adds what
 * is specific to the live project: wiping the old tenant, creating real Auth
 * users, and the site contact address.
 *
 * You usually don't need this any more: the sales demo (index.html?demo)
 * needs no login and never touches Firebase. Use this only when you want a
 * real, signed-in demo tenant (e.g. to test email delivery end to end).
 *
 * Design notes:
 *   - Everything written carries companyId "demo-co", so wiping is always a
 *     full, safe, scoped delete — it can never reach another company's data.
 *   - The technician/trainee/Competent Person accounts start with an
 *     INCOMPLETE profile here (so you see the profile-completion gate). The
 *     browser demo completes them, so every sign-off works straight away.
 *
 * Setup (one time):
 *   1. Firebase Console -> vigil-fire project -> Project settings -> Service
 *      accounts -> Generate new private key. Save the JSON file somewhere
 *      OUTSIDE this repo (it's a live, unrevoked credential).
 *   2. cd scripts && npm install   (installs firebase-admin)
 *
 * Usage:
 *   node seed-demo.js /path/to/serviceAccountKey.json --email you@example.com --password <demo password>
 *     Builds (or rebuilds — it wipes any previous demo-co first) the demo
 *     tenant. --email is the address the two demo sites use as their site
 *     contact — that's where "Email to site" sends will actually land.
 *     --password sets the password for all four demo logins (12+ characters).
 *     It is deliberately not stored in this file: this repo is public, and
 *     the demo admin is a real admin account in the production project.
 *     Re-running with a new --password rotates it on the existing accounts.
 *
 *   node seed-demo.js /path/to/serviceAccountKey.json --wipe
 *     Deletes the demo tenant (companies/companyAddons/settings docs, every
 *     companyId="demo-co" record in every collection, the demo Auth
 *     accounts, and their technicianLookup entries) and does nothing else.
 */

const admin = require("firebase-admin");
const demo = require("../demo-data.js");

const keyPath = process.argv[2];
const emailFlagIdx = process.argv.indexOf("--email");
const contactEmail = emailFlagIdx !== -1 ? process.argv[emailFlagIdx + 1] : null;
const wipeOnly = process.argv.includes("--wipe");
const passwordFlagIdx = process.argv.indexOf("--password");
const DEMO_PASSWORD = passwordFlagIdx !== -1 ? process.argv[passwordFlagIdx + 1] : null;

if (!keyPath || (!wipeOnly && (!contactEmail || !DEMO_PASSWORD || DEMO_PASSWORD.length < 12))) {
  console.error("Usage:");
  console.error("  node seed-demo.js /path/to/serviceAccountKey.json --email you@example.com --password <12+ characters>");
  console.error("  node seed-demo.js /path/to/serviceAccountKey.json --wipe");
  process.exit(1);
}

admin.initializeApp({
  credential: admin.credential.cert(require(require("path").resolve(keyPath))),
});
const db = admin.firestore();
const auth = admin.auth();

const COMPANY_ID = demo.COMPANY_ID;

/* ------------------------------ wipe ----------------------------------- */
const COMPANY_SCOPED_COLLECTIONS = [
  "technicians", "sites", "equipment", "serviceEvents", "logbookEntries",
  "traineeAssignments", "traineeCompetencies", "monthlyChecks", "toolboxTalks",
  "calibrations", "calibrationCertificates", "companyDocuments", "vehicles",
  "branches", "tools", "toolChecks", "mandatoryTopics", "emailLog",
  "sans1475Checklist", "sans1475RegisterEntries", "reconditioningJobs",
];

async function commitInChunks(ops) {
  for (let i = 0; i < ops.length; i += 450) {
    const batch = db.batch();
    ops.slice(i, i + 450).forEach((op) => batch.delete(op));
    await batch.commit();
  }
}

async function wipeCompany() {
  console.log(`Wiping demo company "${COMPANY_ID}"...`);

  const techSnap = await db.collection("technicians").where("companyId", "==", COMPANY_ID).get();
  for (const doc of techSnap.docs) {
    try { await auth.deleteUser(doc.id); } catch (e) {
      if (e.code !== "auth/user-not-found") console.warn(`  auth delete failed for ${doc.id}: ${e.message}`);
    }
  }
  console.log(`  auth users: deleted ${techSnap.size}`);

  for (const num of [demo.TECH_NUMBER, demo.TRAINEE_NUMBER, demo.COMPETENT_NUMBER]) {
    await db.collection("technicianLookup").doc(num).delete().catch(() => {});
  }

  for (const col of COMPANY_SCOPED_COLLECTIONS) {
    const snap = await db.collection(col).where("companyId", "==", COMPANY_ID).get();
    if (snap.empty) continue;
    if (col === "toolboxTalks") {
      for (const doc of snap.docs) {
        const attSnap = await doc.ref.collection("attendees").get();
        await commitInChunks(attSnap.docs.map((d) => d.ref));
      }
    }
    await commitInChunks(snap.docs.map((d) => d.ref));
    console.log(`  ${col}: deleted ${snap.size}`);
  }

  await db.collection("companyAddons").doc(COMPANY_ID).delete().catch(() => {});
  await db.collection("settings").doc(COMPANY_ID).delete().catch(() => {});
  await db.collection("companies").doc(COMPANY_ID).delete().catch(() => {});
  console.log("Done — demo company fully removed.\n");
}

/* --------------------------- account helpers --------------------------- */
async function upsertAuthUser({ email, displayName }) {
  try {
    const existing = await auth.getUserByEmail(email);
    await auth.updateUser(existing.uid, { password: DEMO_PASSWORD, displayName });
    return existing.uid;
  } catch (e) {
    if (e.code !== "auth/user-not-found") throw e;
    const created = await auth.createUser({ email, password: DEMO_PASSWORD, displayName });
    return created.uid;
  }
}

/* --------------------------------- main ---------------------------------- */
async function main() {
  await wipeCompany();
  if (wipeOnly) return;

  await demo.buildDemoTenant({
    db,
    ts: (d) => admin.firestore.Timestamp.fromDate(d),
    createAccount: upsertAuthUser,
    contactEmail,
    log: (msg) => console.log(msg),
  });

  console.log("\n=== Demo tenant ready ===");
  console.log(`Company: Vigil Fire Demo (Pty) Ltd  (companyId: ${COMPANY_ID})`);
  console.log(`Site contact / "email to site" recipient: ${contactEmail}`);
  console.log("\nLogins (all use the same password):");
  console.log(`  Admin              — email:  ${demo.ADMIN_EMAIL}`);
  console.log(`  Technician         — number: ${demo.TECH_NUMBER}   (${demo.TECH_NAME})`);
  console.log(`  Trainee            — number: ${demo.TRAINEE_NUMBER}   (${demo.TRAINEE_NAME})`);
  console.log(`  Competent Person   — number: ${demo.COMPETENT_NUMBER}   (${demo.COMPETENT_NAME})`);
  console.log(`  Password (all four): ${DEMO_PASSWORD}`);
  console.log("\nRe-run this script any time to rebuild from scratch, or run with --wipe to remove it.");
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
