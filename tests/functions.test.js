/* Vigil Fire — Cloud Functions tests (Auth + Firestore + Functions emulators).
   Run from app/:  npm --prefix tests run test:functions
   Fake project "demo-vigil" — nothing reaches the real vigil-fire project.
   Not covered: emailSiteDocuments / createCompany / inviteAdmin, which send
   real email through Resend. */
const { describe, it, before } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");

const PROJECT = "demo-vigil";
process.env.GCLOUD_PROJECT = PROJECT;
process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";
process.env.FIREBASE_AUTH_EMULATOR_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || "127.0.0.1:9099";

const admin = require(path.join(__dirname, "..", "functions", "node_modules", "firebase-admin"));
const { initializeApp } = require("firebase/app");
const { getAuth, connectAuthEmulator, signInWithEmailAndPassword } = require("firebase/auth");
const { getFunctions, connectFunctionsEmulator, httpsCallable } = require("firebase/functions");

admin.initializeApp({ projectId: PROJECT });
const db = admin.firestore();
const PW = "test-password-123";
const ALL = { clientModule: true, traineeModule: true, workshopModule: true, auditingModule: true };

// One signed-in client app per user.
const clients = {};
async function as(uid) {
  if (!clients[uid]) {
    const app = initializeApp({ apiKey: "fake-key", projectId: PROJECT, authDomain: "localhost" }, uid);
    const auth = getAuth(app);
    connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
    const fns = getFunctions(app, "us-central1");
    connectFunctionsEmulator(fns, "127.0.0.1", 5001);
    await signInWithEmailAndPassword(auth, `${uid}@vf.test`, PW);   // the superadmin claim is on this token
    clients[uid] = fns;
  }
  // Generous timeout: on a low-RAM PC the emulator can be slow to respond.
  return (name, data) => httpsCallable(clients[uid], name, { timeout: 240000 })(data).then((r) => r.data);
}
async function rejects(promise, code, msgPart) {
  await assert.rejects(promise, (e) => {
    assert.equal(e.code, `functions/${code}`, `expected ${code}, got ${e.code}: ${e.message}`);
    if (msgPart) assert.match(e.message, msgPart);
    return true;
  });
}
async function waitFor(fn, what, ms = 90000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 300));
  }
}
const sastToday = () => new Date(Date.now() + 2 * 3600e3).toISOString().slice(0, 10);

before(async () => {
  // Clean slate.
  await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: "DELETE" });
  await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/accounts`, { method: "DELETE" });

  const done = admin.firestore.Timestamp.now();
  const people = {
    adminA: { role: "admin", companyId: "coA" },
    techA: { role: "technician", companyId: "coA", techNumber: "100", saqcc: "SAQ1", profileCompletedAt: done },
    tech2A: { role: "technician", companyId: "coA", techNumber: "101" },
    traineeA: { role: "trainee", companyId: "coA", techNumber: "200", profileCompletedAt: done },
    compA: { role: "competent", companyId: "coA", techNumber: "300", profileCompletedAt: done },
    deadA: { role: "competent", companyId: "coA", techNumber: "400", active: false, profileCompletedAt: done },
    adminB: { role: "admin", companyId: "coB" },
    adminX: { role: "admin", companyId: "coX" },
  };
  for (const [uid, p] of Object.entries(people)) {
    await admin.auth().createUser({ uid, email: `${uid}@vf.test`, password: PW });
    await db.doc(`technicians/${uid}`).set({ name: uid, email: `${uid}@vf.test`, active: true, ...p });
    if (p.techNumber) await db.doc(`technicianLookup/${p.techNumber}`).set({ email: `${uid}@vf.test`, companyId: p.companyId });
  }
  // The Vigil Fire operator: superadmin claim, no technicians doc.
  await admin.auth().createUser({ uid: "super", email: "super@vf.test", password: PW });
  await admin.auth().setCustomUserClaims("super", { role: "superadmin" });
  // Private profile data the superadmin must never receive.
  await db.doc("technicians/techA").update({
    idNumber: "8001015009087", cellNumber: "082 555 0100",
    saqccCardPhotoURL: "https://example.test/card.jpg", lastLoginAt: done,
  });
  await db.doc("companies/coA").set({ name: "A", status: "active", modules: ALL, addOns: {} });
  await db.doc("companies/coB").set({ name: "B", status: "active", modules: {}, addOns: {} });
  await db.doc("companies/coX").set({ name: "X", status: "canceled", modules: ALL, addOns: {} });
  await db.doc("sites/siteA1").set({ name: "Site A1", companyId: "coA", assignedTo: ["techA"], assignedCompetentPersons: ["compA", "deadA"] });
  await db.doc("sites/siteA2").set({ name: "Site A2", companyId: "coA", assignedTo: ["techA", "tech2A"], assignedCompetentPersons: [] });
  await db.doc("equipment/eqA1").set({ companyId: "coA", siteId: "siteA1", type: "dcp", serial: "S1", condemned: false });
});

describe("admin portal staff list (listCompanyStaff)", () => {
  it("gives the superadmin only name, role, active and last sign-in", async () => {
    const call = await as("super");
    const { staff } = await call("listCompanyStaff", { companyId: "coA" });
    const tech = staff.find((s) => s.name === "techA");
    assert.ok(tech, "techA is listed");
    assert.deepEqual(Object.keys(tech).sort(), ["active", "lastLoginAtMs", "name", "role"]);
    assert.equal(tech.role, "technician");
    assert.equal(typeof tech.lastLoginAtMs, "number");
    assert.ok(!JSON.stringify(staff).includes("8001015009087"), "no ID number");
    assert.ok(!JSON.stringify(staff).includes("card.jpg"), "no document links");
    assert.ok(staff.every((s) => s.name !== "adminB"), "only that company's staff");
  });
  it("refuses anyone who isn't the superadmin", async () => {
    const call = await as("adminA");
    await rejects(call("listCompanyStaff", { companyId: "coA" }), "permission-denied");
  });
});

describe("background change log (changeLog / exportChangeLog)", () => {
  const findLog = (docId, field) => waitFor(async () => {
    const s = await db.collection("changeLog").where("docId", "==", docId).get();
    return s.docs.map((d) => d.data()).find((e) => e.changes && e.changes[field]);
  }, `a change-log entry for ${docId}.${field}`);

  it("records an app user's change with who, when and which device", async () => {
    const { getFirestore, connectFirestoreEmulator, doc, updateDoc, serverTimestamp } = require("firebase/firestore");
    const { getApp } = require("firebase/app");
    await as("adminA");   // signs adminA in on that client app
    const fs = getFirestore(getApp("adminA"));
    try { connectFirestoreEmulator(fs, "127.0.0.1", 8080); } catch (e) { /* already connected */ }
    await updateDoc(doc(fs, "sites/siteA2"), {
      notes: "Gate code 4455", lastWrite: { deviceId: "dev-test-1", uid: "adminA", at: serverTimestamp() },
    });
    const e = await findLog("siteA2", "notes");
    assert.equal(e.companyId, "coA");
    assert.equal(e.collection, "sites");
    assert.equal(e.action, "update");
    assert.equal(e.changes.notes.to, "Gate code 4455");
    assert.ok(!("lastWrite" in e.changes), "the stamp itself isn't listed as a change");
    assert.equal(typeof e.atMs, "number");
    assert.equal(e.source, "app");
    assert.equal(e.actorId, "adminA");
    assert.equal(e.actorName, "adminA");
    assert.equal(e.actorRole, "admin");
    assert.equal(e.deviceId, "dev-test-1");
    // The emulator doesn't pass the signed-in user to triggers (authType
    // "unknown", no authId), so there actorVerified is false; production sets it.
    assert.equal(typeof e.actorVerified, "boolean");
  });

  it("never copies an ID number or a document link into the log", async () => {
    await db.doc("technicians/tech2A").update({ idNumber: "9001015009088", idPhotoURL: "https://example.test/id.jpg" });
    const e = await findLog("tech2A", "idNumber");
    assert.deepEqual(e.changes.idNumber, { from: null, to: "[private]" });
    assert.deepEqual(e.changes.idPhotoURL, { from: null, to: "[private]" });
    assert.ok(!JSON.stringify(e).includes("9001015009088"));
    assert.ok(!JSON.stringify(e).includes("id.jpg"));
    assert.equal(e.source, "server");
  });

  it("exportChangeLog gives the superadmin one company's entries, and no one else", async () => {
    await findLog("siteA2", "notes");
    const call = await as("super");
    const { rows, truncated } = await call("exportChangeLog", { companyId: "coA", fromMs: 0, toMs: Date.now() + 864e5 });
    assert.equal(truncated, false);
    const row = rows.find((r) => r.docId === "siteA2" && r.changes.notes);
    assert.ok(row, "the site change is in the export");
    assert.match(row.at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d SAST$/);
    assert.ok(rows.every((r) => r.docId !== "coB" && r.docId !== "adminB"), "only coA's entries");
    const admin_ = await as("adminA");
    await rejects(admin_("exportChangeLog", { companyId: "coA" }), "permission-denied");
  });
});

describe("staff accounts", () => {
  it("createTechnician refuses a number with a slash, with a clear message (fix)", async () => {
    const call = await as("adminA");
    await rejects(call("createTechnician", { name: "Bad", techNumber: "FPA/1", password: PW, consentConfirmed: true }),
      "invalid-argument", /letters, numbers/);
    await rejects(call("createTechnician", { name: "Bad", techNumber: "12 34", password: PW, consentConfirmed: true }),
      "invalid-argument", /letters, numbers/);
  });
  it("createTechnician refuses a number already in use, and requires POPIA consent", async () => {
    const call = await as("adminA");
    await rejects(call("createTechnician", { name: "Dup", techNumber: "100", password: PW, consentConfirmed: true }), "already-exists");
    await rejects(call("createTechnician", { name: "NoConsent", techNumber: "555", password: PW }), "failed-precondition");
  });
  it("createTechnician creates the login, lookup and staff-directory entry", async () => {
    const call = await as("adminA");
    const { uid } = await call("createTechnician", { name: "New Tech", techNumber: "500", password: PW, consentConfirmed: true });
    assert.equal((await db.doc("technicianLookup/500").get()).data().companyId, "coA");
    assert.equal((await admin.auth().getUser(uid)).email, "tech500@technicians.invalid");
    const dir = await waitFor(async () => (await db.doc(`staffDirectory/${uid}`).get()).data(), "syncStaffDirectory");
    assert.deepEqual(dir, { name: "New Tech", role: "technician", companyId: "coA", active: true, saqcc: "" });
  });
  it("enforces the technician seat limit (Core = 3)", async () => {
    const call = await as("adminA");
    await rejects(call("createTechnician", { name: "Fourth", techNumber: "501", password: PW, consentConfirmed: true }),
      "resource-exhausted", /seat limit/);
  });
  it("qualifyTrainee is seat-checked and validates a new number", async () => {
    const call = await as("adminA");
    await rejects(call("qualifyTrainee", { id: "traineeA", techNumber: "a b" }), "invalid-argument");
    await rejects(call("qualifyTrainee", { id: "traineeA", techNumber: "T200" }), "resource-exhausted");
  });
  it("a canceled company can't add staff", async () => {
    const call = await as("adminX");
    await rejects(call("createTechnician", { name: "X", techNumber: "900", password: PW, consentConfirmed: true }), "failed-precondition");
  });
  it("an admin can't touch another company's staff, or reset an admin's password", async () => {
    await rejects((await as("adminB"))("deactivateTechnician", { id: "techA" }), "not-found");
    await rejects((await as("adminB"))("setStaffPassword", { id: "techA", password: PW }), "not-found");
    await rejects((await as("adminA"))("setStaffPassword", { id: "adminA", password: PW }), "not-found");
  });
  it("deactivate disables the login and removes site access; reactivate restores both (fix)", async () => {
    const call = await as("adminA");
    assert.deepEqual(await call("deactivateTechnician", { id: "tech2A" }), { deactivated: true });
    assert.equal((await admin.auth().getUser("tech2A")).disabled, true);
    const t = (await db.doc("technicians/tech2A").get()).data();
    assert.equal(t.active, false);
    assert.deepEqual(t.sitesBeforeDeactivation.assignedTo, ["siteA2"]);
    assert.deepEqual((await db.doc("sites/siteA2").get()).data().assignedTo, ["techA"]);

    const res = await call("reactivateTechnician", { id: "tech2A" });
    assert.deepEqual(res, { reactivated: true, restoredSites: 1 });
    assert.equal((await admin.auth().getUser("tech2A")).disabled, false);
    assert.deepEqual((await db.doc("sites/siteA2").get()).data().assignedTo, ["techA", "tech2A"]);
  });
  it("you can't deactivate yourself", async () => {
    await rejects((await as("adminA"))("deactivateTechnician", { id: "adminA" }), "failed-precondition");
  });
});

describe("fraud-tracking sign-offs", () => {
  let entryId;
  const entry = () => ({
    date: sastToday(), technicianId: "techA", siteClient: "Client", deviceId: "dev-trainee",
    task: "Serviced DCP extinguishers on level 2",
    equipment: "9kg DCP",
    procedure: "Checked the gauge, seal and pin, weighed the unit against its service mass, inspected the hose and nozzle, then tagged it.",
    findings: "Two units under mass, flagged for recharge.",
    learned: "How to read the service mass and when a unit must be recharged.",
  });
  it("a profile must be complete first", async () => {
    await rejects((await as("tech2A"))("signLogbookEntry", { id: "x", comments: "x", deviceId: "d" }), "failed-precondition", /Complete your profile/);
  });
  it("completeMyProfile stamps a server-side IP and device", async () => {
    const call = await as("tech2A");
    await rejects(call("completeMyProfile", { idNumber: "1" }), "invalid-argument");
    await call("completeMyProfile", { idNumber: "8001015009087", cellNumber: "0820000000", contactEmail: "t2@x.test",
      profilePhotoURL: "https://x/p.jpg", saqccCardPhotoURL: "https://x/c.jpg", deviceId: "dev-t2" });
    const t = (await db.doc("technicians/tech2A").get()).data();
    assert.ok(t.profileCompletedAt);
    assert.equal(t.trustedDeviceId, "dev-t2");
    assert.ok(t.profileCompletedIp);
  });
  it("only a trainee can create a logbook entry (fix)", async () => {
    await rejects((await as("techA"))("createLogbookEntry", entry()), "permission-denied", /Only a trainee/);
  });
  it("a trainee's entry is validated against the server clock", async () => {
    const call = await as("traineeA");
    await rejects(call("createLogbookEntry", { ...entry(), date: "2099-01-01" }), "invalid-argument", /future/);
    await rejects(call("createLogbookEntry", { ...entry(), date: "2026-01-01" }), "invalid-argument", /days ago/);
    await rejects(call("createLogbookEntry", { ...entry(), procedure: "short" }), "invalid-argument", /Procedure/);
    await rejects(call("createLogbookEntry", { ...entry(), technicianId: "compA" }), "invalid-argument");
    entryId = (await call("createLogbookEntry", entry())).id;
    const e = (await db.doc(`logbookEntries/${entryId}`).get()).data();
    assert.equal(e.status, "draft");
    assert.equal(e.createdDeviceId, "dev-trainee");
    assert.equal(e.lateEntry, false);
  });
  it("signing needs the handwritten page and real mentor comments", async () => {
    const call = await as("techA");
    await rejects(call("signLogbookEntry", { id: entryId, comments: "x".repeat(40), deviceId: "dev-tech" }), "failed-precondition", /handwritten/);
    await db.doc(`logbookEntries/${entryId}`).update({ paperPages: [{ url: "https://x/page.jpg" }] });
    await rejects(call("signLogbookEntry", { id: entryId, comments: "ok", deviceId: "dev-tech" }), "invalid-argument", /comments/);
    await rejects((await as("tech2A"))("signLogbookEntry", { id: entryId, comments: "x".repeat(40), deviceId: "d" }), "permission-denied");
    const res = await call("signLogbookEntry", { id: entryId, comments: "Good, careful work. Watch the seal check next time.", deviceId: "dev-tech" });
    assert.equal(res.signed, true);
    const e = (await db.doc(`logbookEntries/${entryId}`).get()).data();
    assert.equal(e.status, "signed");
    assert.equal(e.signedDeviceId, "dev-tech");
    await rejects(call("signLogbookEntry", { id: entryId, comments: "x".repeat(40), deviceId: "dev-tech" }), "failed-precondition", /already/);
  });
});

describe("Competent Person monthly check", () => {
  const ref = db.doc("monthlyChecks/siteA1_2026-12");
  it("clearing a fault actually clears it (fix)", async () => {
    const call = await as("compA");
    await call("saveMonthlyCheck", { siteId: "siteA1", month: "2026-12", results: { eqA1: "fault" }, faultNotes: { eqA1: "pin missing" }, deviceId: "dev-c" });
    assert.deepEqual((await ref.get()).data().results, { eqA1: "fault" });
    await call("saveMonthlyCheck", { siteId: "siteA1", month: "2026-12", results: {}, faultNotes: {}, deviceId: "dev-c" });
    const d = (await ref.get()).data();
    assert.deepEqual(d.results, {});
    assert.deepEqual(d.faultNotes, {});
    assert.ok(d.savedIp);
  });
  it("only an assigned, active Competent Person may save", async () => {
    await rejects((await as("techA"))("saveMonthlyCheck", { siteId: "siteA1", month: "2026-12", deviceId: "d" }), "permission-denied");
    await rejects((await as("deadA"))("saveMonthlyCheck", { siteId: "siteA1", month: "2026-12", deviceId: "d" }), "permission-denied", /deactivated/);
    await rejects((await as("compA"))("saveMonthlyCheck", { siteId: "siteA2", month: "2026-12", deviceId: "d" }), "permission-denied");
  });
});

describe("module gating", () => {
  it("addWorkshop needs the Auditing Module and respects the workshop limit", async () => {
    await rejects((await as("adminB"))("addWorkshop", { name: "W" }), "permission-denied", /Auditing Module/);
    const call = await as("adminA");
    await call("addWorkshop", { name: "Main workshop" });
    await rejects(call("addWorkshop", { name: "Second" }), "resource-exhausted");
  });
});

describe("background triggers", () => {
  it("recordServiceEvent logs a service-history entry when an item is serviced", async () => {
    await db.doc("equipment/eqA1").update({ inspectionDate: "2026-12", status: "pass" });
    const ev = await waitFor(async () => {
      const s = await db.collection("serviceEvents").where("equipmentId", "==", "eqA1").get();
      return s.docs.map((d) => d.data()).find((e) => e.kind === "service");
    }, "serviceEvents entry");
    assert.equal(ev.companyId, "coA");
    assert.equal(ev.serial, "S1");
  });
  it("bumpActivity stamps the company's lastActivityAt", async () => {
    await db.doc("companies/coA").update({ lastActivityAt: admin.firestore.FieldValue.delete() });
    await db.doc("sites/siteA1").update({ notes: "touch" });
    await waitFor(async () => (await db.doc("companies/coA").get()).data().lastActivityAt, "lastActivityAt");
  });
});
