/* Vigil Fire — firestore.rules + storage.rules tests (Firestore & Storage emulators).
   Run from app/:  npm --prefix tests run test:rules
   Uses the fake project id "demo-vigil": the emulators never contact the real
   vigil-fire project. */
const { describe, it, before, after } = require("node:test");
const fs = require("fs");
const path = require("path");
const {
  initializeTestEnvironment, assertSucceeds, assertFails,
} = require("@firebase/rules-unit-testing");

const ROOT = path.join(__dirname, "..");
let env;

// ---- fixture ------------------------------------------------------------
const ALL = { clientModule: true, traineeModule: true, workshopModule: true, auditingModule: true };
const T = (companyId, role, extra = {}) => ({ name: `${role} ${companyId}`, role, companyId, active: true, ...extra });
const FIXTURE = {
  "companies/coA": { name: "A", status: "active", modules: ALL, addOns: {} },
  "companies/coB": { name: "B (Core only)", status: "active", modules: {}, addOns: {} },
  "companies/coX": { name: "X (canceled)", status: "canceled", modules: ALL, addOns: {} },
  "companyAddons/coA": { modules: ALL, status: "active" },
  "companyAddons/coB": { modules: {}, status: "active" },
  "technicians/adminA": T("coA", "admin", { email: "a@a.test" }),
  "technicians/techA": T("coA", "technician", { techNumber: "100", email: "tech100@technicians.invalid" }),
  "technicians/tech2A": T("coA", "technician", { techNumber: "101" }),
  "technicians/traineeA": T("coA", "trainee", { techNumber: "200" }),
  "technicians/compA": T("coA", "competent", { techNumber: "300" }),
  "technicians/deadA": T("coA", "technician", { techNumber: "400", active: false }),
  "technicians/adminB": T("coB", "admin"),
  "technicians/adminX": T("coX", "admin"),
  "technicians/techX": T("coX", "technician"),
  "staffDirectory/techA": { name: "techA", role: "technician", companyId: "coA", active: true },
  "technicianLookup/100": { email: "tech100@technicians.invalid", companyId: "coA" },
  "sites/siteA1": { name: "Site A1", companyId: "coA", assignedTo: ["techA", "deadA"], assignedCompetentPersons: ["compA"] },
  "sites/siteB1": { name: "Site B1", companyId: "coB", assignedTo: [], assignedCompetentPersons: [] },
  "sites/siteX1": { name: "Site X1", companyId: "coX", assignedTo: ["techX"], assignedCompetentPersons: [] },
  "equipment/eqA1": { companyId: "coA", siteId: "siteA1", type: "dcp", condemned: false },
  "equipment/eqB1": { companyId: "coB", siteId: "siteB1", type: "dcp", condemned: false },
  "equipment/eqX1": { companyId: "coX", siteId: "siteX1", type: "dcp", condemned: false },
  "settings/coA": { name: "A letterhead" },
  "logbookEntries/lbA1": {
    companyId: "coA", traineeId: "traineeA", technicianId: "techA", status: "draft", date: "2026-12-20",
    task: "Serviced extinguishers", paperPages: [], evidence: [],
  },
  "monthlyChecks/siteA1_2026-12": { companyId: "coA", siteId: "siteA1", month: "2026-12", results: {} },
  "serviceEvents/se1": { companyId: "coA", siteId: "siteA1", equipmentId: "eqA1" },
  "emailLog/el1": { companyId: "coA", siteId: "siteA1" },
  "changeLog/cl1": { companyId: "coA", collection: "sites", docId: "siteA1", action: "update" },
  "companyDocuments/cdA1": { companyId: "coA", title: "SABS Mark Permit", fileURL: "" },
  "calibrationCertificates/ccA1": { companyId: "coA", instrument: "Master gauge" },
};

const as = (uid, claims) => env.authenticatedContext(uid, claims).firestore();
const anon = () => env.unauthenticatedContext().firestore();
const superadmin = () => as("super", { role: "superadmin", email: "owner@test" });

before(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-vigil",
    firestore: { rules: fs.readFileSync(path.join(ROOT, "firestore.rules"), "utf8"), host: "127.0.0.1", port: 8080 },
    storage: { rules: fs.readFileSync(path.join(ROOT, "storage.rules"), "utf8"), host: "127.0.0.1", port: 9199 },
  });
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await Promise.all(Object.entries(FIXTURE).map(([p, d]) => db.doc(p).set(d)));
    const st = ctx.storage();
    const img = { contentType: "image/jpeg" };
    await st.ref("equipment-photos/coA/eqA1.jpg").put(new Uint8Array([1, 2, 3]), img);
    await st.ref("technician-photos/coA/traineeA/profile.jpg").put(new Uint8Array([1, 2, 3]), img);
    await st.ref("company-files/coA/documents/doc.pdf").put(new Uint8Array([1, 2, 3]), { contentType: "application/pdf" });
    await st.ref("company-files/coA/employees/techA/id.pdf").put(new Uint8Array([1, 2, 3]), { contentType: "application/pdf" });
  });
});
after(async () => { if (env) await env.cleanup(); });

// ---- Firestore ----------------------------------------------------------
describe("tenant isolation", () => {
  it("an admin reads their own company's site, not another company's", async () => {
    await assertSucceeds(as("adminA").doc("sites/siteA1").get());
    await assertFails(as("adminA").doc("sites/siteB1").get());
    await assertFails(as("adminB").doc("sites/siteA1").get());
  });
  it("an admin's site list must be filtered to their own company", async () => {
    await assertSucceeds(as("adminA").collection("sites").where("companyId", "==", "coA").get());
    await assertFails(as("adminA").collection("sites").get());
    await assertFails(as("adminA").collection("sites").where("companyId", "==", "coB").get());
  });
  it("a technician reads only sites and equipment they're assigned to", async () => {
    await assertSucceeds(as("techA").doc("sites/siteA1").get());
    await assertSucceeds(as("techA").doc("equipment/eqA1").get());
    await assertFails(as("techA").doc("sites/siteB1").get());
    await assertFails(as("techA").doc("equipment/eqB1").get());
    await assertFails(as("tech2A").doc("sites/siteA1").get()); // same company, not assigned
  });
  it("an admin can't create a site for another company", async () => {
    await assertFails(as("adminA").collection("sites").add({ name: "x", companyId: "coB", assignedTo: [], assignedCompetentPersons: [] }));
    await assertSucceeds(as("adminA").collection("sites").add({ name: "x", companyId: "coA", assignedTo: [], assignedCompetentPersons: [] }));
  });
  it("settings (letterhead) are company-scoped", async () => {
    await assertSucceeds(as("techA").doc("settings/coA").get());
    await assertFails(as("adminB").doc("settings/coA").get());
    await assertFails(as("adminA").doc("settings/coB").set({ name: "hijack" }));
  });
});

describe("personal data (technicians) and the staff directory", () => {
  it("only the person and their own admins read a technicians doc", async () => {
    await assertSucceeds(as("techA").doc("technicians/techA").get());
    await assertSucceeds(as("adminA").doc("technicians/techA").get());
    await assertFails(as("tech2A").doc("technicians/techA").get());
    await assertFails(as("adminB").doc("technicians/techA").get());
  });
  it("colleagues read the name-only staffDirectory instead", async () => {
    await assertSucceeds(as("traineeA").doc("staffDirectory/techA").get());
    await assertFails(as("adminB").doc("staffDirectory/techA").get());
    await assertFails(as("adminA").doc("staffDirectory/techA").set({ name: "x", companyId: "coA" }));
  });
  it("an admin may edit name/phone but not the locked fields", async () => {
    const ref = as("adminA").doc("technicians/techA");
    await assertSucceeds(ref.update({ name: "Renamed", phone: "0820000000" }));
    for (const upd of [
      { techNumber: "999" }, { role: "admin" }, { companyId: "coB" }, { active: false },
      { email: "x@x.test" }, { sitesBeforeDeactivation: { assignedTo: ["siteB1"] } },
      { deactivatedBy: "adminA" }, { profileCompletedAt: new Date() }, { trustedDeviceId: "fake" },
    ]) await assertFails(ref.update(upd));
  });
  it("a technician may only stamp lastLoginAt on their own doc", async () => {
    await assertSucceeds(as("techA").doc("technicians/techA").update({ lastLoginAt: new Date() }));
    await assertFails(as("techA").doc("technicians/techA").update({ canCalibrate: true }));
    await assertFails(as("techA").doc("technicians/tech2A").update({ lastLoginAt: new Date() }));
  });
  it("nobody creates or deletes a technicians doc from the client", async () => {
    await assertFails(as("adminA").doc("technicians/newbie").set(T("coA", "technician")));
    await assertFails(as("adminA").doc("technicians/techA").delete());
  });
});

describe("login lookup", () => {
  it("a single number resolves before sign-in, but the list can't be dumped", async () => {
    await assertSucceeds(anon().doc("technicianLookup/100").get());
    await assertFails(anon().collection("technicianLookup").get());
    await assertFails(as("adminA").doc("technicianLookup/555").set({ email: "x", companyId: "coA" }));
  });
});

describe("deactivated accounts", () => {
  it("lose all access even with a still-valid token", async () => {
    await assertFails(as("deadA").doc("sites/siteA1").get());
    await assertFails(as("deadA").doc("equipment/eqA1").get());
    await assertFails(as("deadA").doc("equipment/eqA1").update({ notes: "x" }));
    await assertFails(as("deadA").doc("settings/coA").get());
  });
});

describe("canceled company (read-only)", () => {
  it("can still read its records", async () => {
    await assertSucceeds(as("adminX").doc("sites/siteX1").get());
    await assertSucceeds(as("techX").doc("equipment/eqX1").get());
  });
  it("can't change anything", async () => {
    await assertFails(as("adminX").doc("sites/siteX1").update({ name: "x" }));
    await assertFails(as("adminX").collection("sites").add({ name: "x", companyId: "coX", assignedTo: [], assignedCompetentPersons: [] }));
    await assertFails(as("techX").doc("equipment/eqX1").update({ notes: "x" }));
    await assertFails(as("adminX").doc("settings/coX").set({ name: "x" }));
  });
});

describe("internal admin data", () => {
  it("companies/* is superadmin-only", async () => {
    await assertFails(as("adminA").doc("companies/coA").get());
    await assertFails(as("adminA").doc("companies/coA").update({ modules: ALL }));
    await assertSucceeds(superadmin().doc("companies/coA").get());
    await assertSucceeds(superadmin().collection("companies").get());
  });
  it("companyAddons is readable by the company, writable only by the superadmin", async () => {
    await assertSucceeds(as("techA").doc("companyAddons/coA").get());
    await assertFails(as("adminB").doc("companyAddons/coA").get());
    await assertFails(as("adminB").doc("companyAddons/coB").set({ modules: ALL }));
    await assertSucceeds(superadmin().doc("companyAddons/coB").set({ modules: {}, status: "active" }));
  });
  it("a forged role claim without the superadmin value gets nothing", async () => {
    await assertFails(as("adminA", { role: "admin" }).collection("companies").get());
  });
});

describe("sites: what an assigned technician may change", () => {
  it("site details yes; who is assigned, or the tenant, no", async () => {
    await assertSucceeds(as("techA").doc("sites/siteA1").update({ name: "Renamed by tech", notes: "gate code" }));
    await assertFails(as("techA").doc("sites/siteA1").update({ assignedTo: ["techA", "tech2A"] }));
    await assertFails(as("techA").doc("sites/siteA1").update({ companyId: "coB" }));
    await assertFails(as("techA").doc("sites/siteA1").update({ serviceType: "x" }));
    await assertFails(as("techA").doc("sites/siteA1").delete());
  });
});

describe("equipment", () => {
  it("an assigned technician adds an item only under the site's own company", async () => {
    await assertSucceeds(as("techA").collection("equipment").add({ companyId: "coA", siteId: "siteA1", type: "co2" }));
    await assertFails(as("techA").collection("equipment").add({ companyId: "coB", siteId: "siteA1", type: "co2" }));
    await assertFails(as("techA").collection("equipment").add({ companyId: "coB", siteId: "siteB1", type: "co2" }));
  });
  it("a technician can't move an item to another site or delete it", async () => {
    await assertSucceeds(as("techA").doc("equipment/eqA1").update({ notes: "serviced" }));
    await assertFails(as("techA").doc("equipment/eqA1").update({ siteId: "siteB1" }));
    await assertFails(as("techA").doc("equipment/eqA1").update({ companyId: "coB" }));
    await assertFails(as("techA").doc("equipment/eqA1").delete());
  });
  it("a Competent Person may read but never change equipment", async () => {
    await assertSucceeds(as("compA").doc("equipment/eqA1").get());
    await assertFails(as("compA").doc("equipment/eqA1").update({ notes: "x" }));
  });
  it("an admin can't move an item into another company's site", async () => {
    await assertFails(as("adminA").doc("equipment/eqA1").update({ siteId: "siteB1" }));
  });
});

describe("trainee logbook", () => {
  const lb = (uid) => as(uid).doc("logbookEntries/lbA1");
  it("the trainee edits their own draft's content", async () => {
    await assertSucceeds(lb("traineeA").update({ task: "Serviced 12 DCP extinguishers", updatedAt: new Date() }));
  });
  it("but can't re-date it, sign it, or name a non-technician witness", async () => {
    await assertFails(lb("traineeA").update({ date: "2026-12-28" }));
    await assertFails(lb("traineeA").update({ status: "signed" }));
    await assertFails(lb("traineeA").update({ technicianId: "compA" }));
    await assertFails(lb("traineeA").update({ technicianId: "traineeA" }));
    await assertFails(lb("traineeA").update({ lateEntry: false }));
  });
  it("the witness can't sign it directly (only via signLogbookEntry)", async () => {
    await assertFails(lb("techA").update({ status: "signed", technicianComments: "x".repeat(40) }));
  });
  it("a trainee can't create an entry directly (only via createLogbookEntry)", async () => {
    await assertFails(as("traineeA").collection("logbookEntries").add({
      companyId: "coA", traineeId: "traineeA", technicianId: "techA", status: "draft", date: "2026-12-29",
    }));
  });
  it("an unrelated colleague can't read it", async () => {
    await assertSucceeds(lb("techA").get());
    await assertFails(lb("tech2A").get());
  });
});

describe("Competent Person monthly checks", () => {
  it("the assigned Competent Person reads but writes only via saveMonthlyCheck", async () => {
    await assertSucceeds(as("compA").doc("monthlyChecks/siteA1_2026-12").get());
    await assertFails(as("compA").doc("monthlyChecks/siteA1_2026-12").set({ companyId: "coA", siteId: "siteA1" }, { merge: true }));
    await assertFails(as("techA").doc("monthlyChecks/siteA1_2026-12").get());
  });
  it("an admin writes directly (mergeFields, as the app now does)", async () => {
    const payload = { companyId: "coA", siteId: "siteA1", month: "2026-12", results: {}, faultNotes: {}, notes: "" };
    await assertSucceeds(as("adminA").doc("monthlyChecks/siteA1_2026-12").set(payload, { mergeFields: Object.keys(payload) }));
  });
});

describe("server-written audit trails", () => {
  it("serviceEvents and emailLog can't be written from any client", async () => {
    await assertSucceeds(as("techA").doc("serviceEvents/se1").get());
    await assertFails(as("adminA").doc("serviceEvents/se1").update({ kind: "forged" }));
    await assertFails(as("adminA").collection("serviceEvents").add({ companyId: "coA", siteId: "siteA1" }));
    await assertFails(as("adminA").doc("serviceEvents/se1").delete());
    await assertSucceeds(as("adminA").doc("emailLog/el1").get());
    await assertFails(as("adminA").collection("emailLog").add({ companyId: "coA" }));
  });
  it("the change log is closed to every app user, the superadmin included", async () => {
    await assertFails(as("adminA").doc("changeLog/cl1").get());
    await assertFails(as("adminA").collection("changeLog").where("companyId", "==", "coA").get());
    await assertFails(superadmin().doc("changeLog/cl1").get());
    await assertFails(superadmin().collection("changeLog").get());
    await assertFails(as("adminA").collection("changeLog").add({ companyId: "coA" }));
    await assertFails(as("adminA").doc("changeLog/cl1").delete());
    await assertFails(superadmin().doc("changeLog/cl1").delete());
  });
  it("the app's lastWrite device stamp is accepted where field lists are strict", async () => {
    const lastWrite = { deviceId: "dev-1", uid: "techA", at: new Date() };
    await assertSucceeds(as("techA").doc("sites/siteA1").update({ notes: "stamped", lastWrite }));
    await assertSucceeds(as("techA").doc("technicians/techA").update({ lastLoginAt: new Date(), lastWrite }));
    await assertFails(as("techA").doc("technicians/techA").update({ lastLoginAt: new Date(), lastWrite, role: "admin" }));
  });
});

describe("module gating", () => {
  it("Workshop Module: weekly verification needs it", async () => {
    await assertSucceeds(as("adminA").collection("calibrations").add({ companyId: "coA" }));
    await assertFails(as("adminB").collection("calibrations").add({ companyId: "coB" }));
  });
  it("Auditing Module: branches/vehicles need it", async () => {
    await assertSucceeds(as("adminA").collection("vehicles").add({ companyId: "coA" }));
    await assertFails(as("adminB").collection("vehicles").add({ companyId: "coB" }));
    await assertFails(as("adminB").collection("branches").add({ companyId: "coB" }));
  });
  it("Trainee Module: assignments need it", async () => {
    await assertSucceeds(as("adminA").doc("traineeAssignments/traineeA").set({ companyId: "coA", supervisorId: "techA" }));
    await assertFails(as("adminB").doc("traineeAssignments/someone").set({ companyId: "coB", supervisorId: "x" }));
  });
  it("toolbox talk attendance is written only by signToolboxTalk", async () => {
    await assertFails(as("adminA").doc("toolboxTalks/t1/attendees/techA").set({ companyId: "coA" }));
  });
});

// ---- Storage ------------------------------------------------------------
const st = (uid) => env.authenticatedContext(uid).storage();
const JPG = { contentType: "image/jpeg" };
const bytes = () => new Uint8Array([1, 2, 3, 4]);

describe("storage: equipment photos", () => {
  it("company members upload images to their own company's folder only", async () => {
    await assertSucceeds(st("techA").ref("equipment-photos/coA/new.jpg").put(bytes(), JPG));
    await assertFails(st("techA").ref("equipment-photos/coB/new.jpg").put(bytes(), JPG));
    await assertFails(st("techA").ref("equipment-photos/coA/script.html").put(bytes(), { contentType: "text/html" }));
  });
  it("another company can't view them; deactivated and canceled can't upload", async () => {
    await assertSucceeds(st("techA").ref("equipment-photos/coA/eqA1.jpg").getMetadata());
    await assertFails(st("adminB").ref("equipment-photos/coA/eqA1.jpg").getMetadata());
    await assertFails(st("deadA").ref("equipment-photos/coA/x.jpg").put(bytes(), JPG));
    await assertFails(st("techX").ref("equipment-photos/coX/x.jpg").put(bytes(), JPG));
  });
});

describe("storage: profile/ID photos", () => {
  it("only the person writes their own; only they and their admins read", async () => {
    await assertSucceeds(st("traineeA").ref("technician-photos/coA/traineeA/card.jpg").put(bytes(), JPG));
    await assertFails(st("techA").ref("technician-photos/coA/traineeA/card.jpg").put(bytes(), JPG));
    await assertSucceeds(st("adminA").ref("technician-photos/coA/traineeA/profile.jpg").getMetadata());
    await assertFails(st("techA").ref("technician-photos/coA/traineeA/profile.jpg").getMetadata());
    await assertFails(st("adminB").ref("technician-photos/coA/traineeA/profile.jpg").getMetadata());
  });
});

describe("storage: Audit-tab company files", () => {
  it("admin-only, and uploads need the Auditing Module", async () => {
    await assertSucceeds(st("adminA").ref("company-files/coA/documents/new.pdf").put(bytes(), { contentType: "application/pdf" }));
    await assertFails(st("adminB").ref("company-files/coB/documents/new.pdf").put(bytes(), { contentType: "application/pdf" }));
    await assertFails(st("techA").ref("company-files/coA/documents/new.pdf").put(bytes(), { contentType: "application/pdf" }));
    await assertFails(st("techA").ref("company-files/coA/documents/doc.pdf").getMetadata());
  });
  it("an employee can view their own employee documents", async () => {
    await assertSucceeds(st("techA").ref("company-files/coA/employees/techA/id.pdf").getMetadata());
  });
});

describe("a company's documents are that company's alone", () => {
  it("another company's admin can't read them", async () => {
    await assertSucceeds(as("adminA").doc("companyDocuments/cdA1").get());
    await assertFails(as("adminB").doc("companyDocuments/cdA1").get());
    await assertFails(as("adminB").doc("calibrationCertificates/ccA1").get());
    await assertFails(as("adminB").doc("technicians/techA").get());
    await assertFails(st("adminB").ref("company-files/coA/documents/doc.pdf").getMetadata());
    await assertFails(st("adminB").ref("company-files/coA/employees/techA/id.pdf").getMetadata());
  });
  it("the company's own technicians can't read the company documents", async () => {
    await assertFails(as("techA").doc("companyDocuments/cdA1").get());
    await assertFails(as("techA").doc("technicians/tech2A").get());
  });
  it("the Vigil Fire superadmin can't read them either", async () => {
    const sa = () => env.authenticatedContext("super", { role: "superadmin", email: "owner@test" });
    await assertFails(superadmin().doc("companyDocuments/cdA1").get());
    await assertFails(superadmin().doc("calibrationCertificates/ccA1").get());
    await assertFails(superadmin().doc("technicians/techA").get());
    await assertFails(superadmin().collection("technicians").where("companyId", "==", "coA").get());
    await assertFails(superadmin().doc("emailLog/el1").get());
    await assertFails(superadmin().doc("serviceEvents/se1").get());
    await assertFails(sa().storage().ref("company-files/coA/documents/doc.pdf").getMetadata());
    await assertFails(sa().storage().ref("company-files/coA/employees/techA/id.pdf").getMetadata());
    await assertFails(sa().storage().ref("technician-photos/coA/traineeA/profile.jpg").getMetadata());
    await assertFails(sa().storage().ref("equipment-photos/coA/eqA1.jpg").getMetadata());
  });
  it("but the superadmin still sees what the admin portal shows", async () => {
    await assertSucceeds(superadmin().collection("sites").where("companyId", "==", "coA").get());
    // The portal counts these (count() needs the same read permission as get()).
    await assertSucceeds(superadmin().collection("equipment").where("siteId", "==", "siteA1").where("condemned", "==", false).get());
  });
});

describe("storage: logbook evidence", () => {
  it("only the entry's trainee uploads, while it's a draft", async () => {
    await assertSucceeds(st("traineeA").ref("logbook-evidence/coA/lbA1/page1.jpg").put(bytes(), JPG));
    await assertFails(st("techA").ref("logbook-evidence/coA/lbA1/page1.jpg").put(bytes(), JPG));
    await assertFails(st("traineeA").ref("logbook-evidence/coB/lbA1/page1.jpg").put(bytes(), JPG));
  });
});
