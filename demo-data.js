/* Vigil Fire — demo tenant data.
   © 2026 Sapphorion. All rights reserved. Proprietary — see index.html.

   The one source of truth for the demo company "demo-co": its accounts,
   sites, equipment, trainee records, monthly checks, audit evidence and
   toolbox talks. Shared by two callers, so they can never drift apart:

     - scripts/seed-demo.js (Node, firebase-admin) — builds demo-co in the
       live Firebase project, with real logins.
     - demo.js (browser, ?demo) — builds the same company inside the
       in-browser sandbox the sales demo runs on. Nothing reaches Firebase.

   buildDemoTenant(ctx) writes through ctx.db, which only needs the small
   Firestore surface both admin and the sandbox share: collection / doc /
   set / add / update. Everything environment-specific is passed in:

     ctx.db             Firestore-like database
     ctx.ts(date)       Date -> Timestamp
     ctx.createAccount({ key, email, displayName }) -> Promise<uid>
                        key is "admin" | "technician" | "trainee" | "competent"
     ctx.contactEmail   site contact address ("Email to site" recipient)
     ctx.log(msg)       progress output (optional)

   Dates are relative to when it runs (months/days ago or from now), so
   overdue items are always overdue and due-soon items always due soon.

   Deliberately left unfinished, so there's something real to click through:
   one unsigned draft logbook entry, no monthly check for the current month,
   one condemned unit with no action plan, one site with an outstanding
   recharge blocking its register, the delivery vehicle with no roadworthy
   date, one open complaint, and a few procedure rows with no document. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.VFDemoData = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const COMPANY_ID = "demo-co";
  const ADMIN_EMAIL = "admin@demo.vigilfire.invalid";
  const TECH_NUMBER = "DEMO-TECH";
  const TRAINEE_NUMBER = "DEMO-TRAIN";
  const COMPETENT_NUMBER = "DEMO-CP";
  const ADMIN_NAME = "Demo Admin";
  const TECH_NAME = "Thabo Nkosi";
  const TECH_SAQCC = "SAQCC-DT4471";
  const TRAINEE_NAME = "Naledi Dlamini";
  const COMPETENT_NAME = "Pieter van Wyk";

  /* ---------------------------- date helpers ---------------------------- */
  function monthsAgo(n) { const d = new Date(); d.setMonth(d.getMonth() - n); return d; }
  function monthsFromNow(n) { return monthsAgo(-n); }
  function daysAgo(n) { const d = new Date(); d.setDate(d.getDate() - n); return d; }
  function daysFromNow(n) { return daysAgo(-n); }
  function iso(d) { return d.toISOString().slice(0, 10); }          // YYYY-MM-DD
  function ym(d) { return iso(d).slice(0, 7); }                     // YYYY-MM
  function addYearsYm(d, years) {
    const [y, mm] = ym(d).split("-");
    return String(Number(y) + years).padStart(4, "0") + "-" + mm;
  }

  /* --------------------------- equipment shape --------------------------- */
  const CHECKLIST_DEFS = {
    default: ["instructionLabel", "gauge", "seal", "damage", "hose", "labelAffixed", "ptLabel", "signage", "access"],
    co2: ["instructionLabel", "weight", "seal", "damage", "hose", "labelAffixed", "ptLabel", "signage", "access"],
    hosereel: ["hose", "nozzle", "reel", "seals", "pressure", "label", "signage", "access"],
    blanket: ["pouch", "pull", "label", "signage", "access"],
    hydrant: ["standpipe", "valve", "couplings", "lipseal", "orings", "glands", "clack", "lugpawl", "damage", "flow", "label", "signage", "access"],
    ughydrant: ["cover", "chamber", "marker", "valvebody", "valve", "lipseal", "orings", "glands", "clack", "lugpawl", "flow", "label", "access"],
    siren: ["sound", "damage", "mount", "power", "label", "signage", "access"],
  };
  const TYPE_CATEGORY = {
    "1.5kg DCP": "default", "2kg DCP": "default", "4.5kg DCP": "default", "9kg DCP": "default",
    "2kg CO2": "co2", "5kg CO2": "co2", "10kg CO2": "co2",
    "9L Water": "default", "9L Foam": "default", "Lithium": "default", "Trolley": "default",
    "Hydrant": "hydrant", "UG Hydrant": "ughydrant", "Hose reel": "hosereel", "Siren": "siren", "Fire Blanket": "blanket",
  };
  function passChecklist(type) {
    const keys = CHECKLIST_DEFS[TYPE_CATEGORY[type] || "default"];
    const out = {}; keys.forEach((k) => { out[k] = "pass"; }); return out;
  }
  const tick = (...keys) => Object.fromEntries(keys.map((k) => [k, true]));
  // Mirrors index.html's sans1475SafeKey(): dots become underscores.
  const safeClauseKey = (clause) => clause.replace(/\./g, "_");

  async function buildDemoTenant(ctx) {
    const { db, ts, createAccount } = ctx;
    const contactEmail = ctx.contactEmail;
    const log = ctx.log || (() => {});
    const NOW = new Date();

    /* ------------------------------ company ------------------------------ */
    // Vigil Core (which includes the client reports) + all 3 feature modules,
    // so every screen of the demo works. The add-on allowances are the same
    // generous ones the pricing migration grandfathers in.
    const modules = { traineeModule: true, workshopModule: true, auditingModule: true };
    const addOns = { extraTechnicians: 50, extraAdmins: 10, extraTrainees: 50, extraWorkshops: 20 };
    await db.collection("companies").doc(COMPANY_ID).set({
      name: "Vigil Fire Demo (Pty) Ltd",
      modules, addOns,
      status: "trialing",
      createdAt: ts(NOW),
      notes: "Seeded by demo-data.js — safe to wipe and rebuild at any time.",
      usage: { storageBytes: 0, emailsSentThisMonth: 0 },
      lastActivityAt: ts(NOW),
    });
    await db.collection("companyAddons").doc(COMPANY_ID).set({ modules, addOns });
    await db.collection("settings").doc(COMPANY_ID).set({
      // Facilities & audit scope: a workshop, pressure-test bay, charging area,
      // reconditioning, hose reels and above-ground hydrants — but NOT
      // underground hydrants, so those rows show greyed out on the Audit tab.
      facilities: {
        workshop: true, pressuretest: true, charging: true, reconditioning: true,
        hosereels: true, aghydrants: true, ughydrants: false,
      },
      managementRepName: ADMIN_NAME,
      managementRepSaqcc: "",
      // Service assistants have no login; they're records on the settings doc.
      serviceAssistants: [
        { id: "demo-sa-1", name: "Lwazi Ndlovu", designation: "Service assistant", branchId: "",
          appointmentDate: iso(monthsAgo(6)), active: true },
      ],
      name: "Vigil Fire Demo (Pty) Ltd",
      reg: "2019/123456/07",
      address: "12 Protea Road, Century City, Cape Town, 7441",
      phone: "021 555 0134",
      email: "info@demo.vigilfire.invalid",
      signatoryName: ADMIN_NAME,
      signatoryTitle: "Compliance Manager",
      logo: ctx.logo || "",
      signature: "",
      calibrationLabName: "SANAS Test Lab (Pty) Ltd",
      calibrationLabAccreditationNo: "T0999",
      calibrationLabContact: "lab@sanastestlab.example",
      updatedAt: ts(NOW),
    });
    log("Company, modules, facilities and settings created.");

    /* ------------------------------ accounts ----------------------------- */
    const adminUid = await createAccount({ key: "admin", email: ADMIN_EMAIL, displayName: ADMIN_NAME });
    await db.collection("technicians").doc(adminUid).set({
      name: ADMIN_NAME, email: ADMIN_EMAIL, role: "admin", companyId: COMPANY_ID,
      active: true, canCalibrate: false, createdAt: ts(monthsAgo(20)),
    });

    const techEmail = `${TECH_NUMBER}@technicians.invalid`;
    const techUid = await createAccount({ key: "technician", email: techEmail, displayName: TECH_NAME });
    await db.collection("technicians").doc(techUid).set({
      name: TECH_NAME, techNumber: TECH_NUMBER, email: techEmail, role: "technician",
      saqcc: TECH_SAQCC, phone: "082 555 0111", active: true,
      canCalibrate: true, canRunToolboxTalks: true, companyId: COMPANY_ID,
      consentConfirmedBy: adminUid, consentConfirmedAt: ts(monthsAgo(11)),
      createdAt: ts(monthsAgo(11)),
    });
    await db.collection("technicianLookup").doc(TECH_NUMBER).set({ email: techEmail, companyId: COMPANY_ID });

    const traineeEmail = `${TRAINEE_NUMBER}@technicians.invalid`;
    const traineeUid = await createAccount({ key: "trainee", email: traineeEmail, displayName: TRAINEE_NAME });
    await db.collection("technicians").doc(traineeUid).set({
      name: TRAINEE_NAME, techNumber: TRAINEE_NUMBER, email: traineeEmail, role: "trainee",
      saqcc: "", phone: "083 555 0122", active: true,
      canCalibrate: false, canRunToolboxTalks: false, companyId: COMPANY_ID,
      traineeRegisteredDate: iso(monthsAgo(4)),
      consentConfirmedBy: adminUid, consentConfirmedAt: ts(monthsAgo(4)),
      createdAt: ts(monthsAgo(4)),
    });
    await db.collection("technicianLookup").doc(TRAINEE_NUMBER).set({ email: traineeEmail, companyId: COMPANY_ID });

    const competentEmail = `${COMPETENT_NUMBER}@technicians.invalid`;
    const competentUid = await createAccount({ key: "competent", email: competentEmail, displayName: COMPETENT_NAME });
    await db.collection("technicians").doc(competentUid).set({
      name: COMPETENT_NAME, techNumber: COMPETENT_NUMBER, email: competentEmail, role: "competent",
      saqcc: "", phone: "084 555 0133", active: true,
      canCalibrate: false, canRunToolboxTalks: false, companyId: COMPANY_ID,
      consentConfirmedBy: adminUid, consentConfirmedAt: ts(monthsAgo(9)),
      createdAt: ts(monthsAgo(9)),
    });
    await db.collection("technicianLookup").doc(COMPETENT_NUMBER).set({ email: competentEmail, companyId: COMPANY_ID });
    log("Accounts created: 1 admin, 1 technician, 1 trainee, 1 Site Responsible Person.");

    /* ------------------------------- sites ------------------------------- */
    const siteARef = db.collection("sites").doc();
    await siteARef.set({
      name: "Riverside Office Park", address: "45 Riverside Drive, Rondebosch, Cape Town, 7700",
      notes: "Multi-tenant office block, 4 floors. Main entry code at security desk.",
      email: contactEmail, contactPerson: "Sarah Adams", contactPhone: "021 555 7710",
      serviceType: "minor", category: "servicing",
      assignedTo: [techUid], assignedCompetentPersons: [competentUid],
      companyId: COMPANY_ID, createdAt: ts(monthsAgo(14)),
    });
    const siteBRef = db.collection("sites").doc();
    await siteBRef.set({
      name: "Blue Harbour Warehouse", address: "8 Dockside Road, Paarden Eiland, Cape Town, 7405",
      notes: "Single-storey warehouse and loading bay.",
      email: contactEmail, contactPerson: "Johan Pretorius", contactPhone: "021 555 8820",
      serviceType: "annual", category: "servicing",
      assignedTo: [techUid], assignedCompetentPersons: [],
      companyId: COMPANY_ID, createdAt: ts(monthsAgo(14)),
      completed: true, completedAt: ts(monthsAgo(2)),
      lastCompletedDate: iso(monthsAgo(2)), lastCompletedBy: TECH_NAME,
    });
    const siteAId = siteARef.id, siteBId = siteBRef.id;
    log("Sites created: Riverside Office Park (active), Blue Harbour Warehouse (completed).");

    /* ----------------------------- equipment ----------------------------- */
    function baseEquipment(siteId, overrides) {
      return Object.assign({
        make: "Kevron", serial: "", location: "", mfgDate: null,
        serviceDate: null, inspectionDate: null, nextServiceDue: null,
        pressureTestDate: null, pressureTestDue: null,
        checklist: {}, status: "pass", notes: "", photoURL: null,
        serviceMass: "", tareMass: "", weightCheckDate: null, weightCheckDue: null,
        hoseReplacedDate: null, hoseReplacedDue: null,
        condemned: false, condemnedDate: null, condemnedReason: "", condemnedCriteria: {}, replacedBy: "",
        condemnedActionPlan: "", condemnedActionPlanNotes: "", condemnedActionPlanDate: null,
        mediumReplaceDue: null,
        rechargeRequired: false, rechargeDate: null,
        ptPerformed: false, ptPrevDate: null, ptTestPressure: "", ptResult: "", ptTechnicianName: "", ptTechnicianSaqcc: "",
        ptChecklist: {}, ptNotes: "",
        rechargeMedium: "", rechargePressureBefore: "", rechargePressureAfter: "",
        rechargeTechnicianName: "", rechargeTechnicianSaqcc: "", rechargeChecklist: {}, rechargeNotes: "",
        schemaVersion: 2,
        technicianId: techUid, technicianName: TECH_NAME, saqcc: TECH_SAQCC,
        updatedAt: ts(NOW), siteId, companyId: COMPANY_ID, createdBy: techUid, createdAt: ts(NOW),
      }, overrides);
    }
    async function addEquipment(siteId, overrides) {
      const ref = db.collection("equipment").doc();
      const data = baseEquipment(siteId, overrides);
      await ref.set(data);
      return Object.assign({ id: ref.id }, data);
    }
    // Equipment date fields are HTML `type="month"` pickers in the app — they
    // need "YYYY-MM" (ym), not a full date, or they render blank when edited.
    async function logHistory(eq, kind, when) {
      await db.collection("serviceEvents").add({
        equipmentId: eq.id, siteId: eq.siteId, companyId: COMPANY_ID, kind,
        type: eq.type, make: eq.make, serial: eq.serial, location: eq.location,
        mfgDate: eq.mfgDate, serviceDate: eq.serviceDate, inspectionDate: eq.inspectionDate,
        nextServiceDue: eq.nextServiceDue, pressureTestDate: eq.pressureTestDate, pressureTestDue: eq.pressureTestDue,
        weightCheckDate: eq.weightCheckDate, hoseReplacedDate: eq.hoseReplacedDate,
        rechargeDate: eq.rechargeDate, condemnedDate: eq.condemnedDate,
        recordedBy: eq.technicianId, recordedByName: eq.technicianName, recordedAt: ts(when),
      });
    }
    // `when` is a month string ("YYYY-MM") — pad a day so it's a valid date-time.
    function monthDateTime(monthStr) { return new Date((monthStr || ym(NOW)) + "-01T09:00:00Z"); }

    const siteA = [];
    siteA.push(await addEquipment(siteAId, {
      type: "4.5kg DCP", serial: "FE-1001", location: "Reception — ground floor",
      serviceDate: ym(monthsAgo(11)), inspectionDate: ym(monthsAgo(11)), nextServiceDue: ym(monthsFromNow(1)),
      pressureTestDate: ym(monthsAgo(11)), pressureTestDue: addYearsYm(monthsAgo(11), 5),
      checklist: passChecklist("4.5kg DCP"), status: "pass",
      // Recharged with new powder after its pressure test.
      lastRechargeDate: ym(monthsAgo(11)), lastRechargeMedium: "4.5 kg SANS 1910 DCP (ABC)",
      mediumReplaceDue: addYearsYm(monthsAgo(11), 10),
    }));
    siteA.push(await addEquipment(siteAId, {
      type: "9kg DCP", serial: "FE-1002", location: "Loading bay — ground floor",
      serviceDate: ym(monthsAgo(14)), inspectionDate: ym(monthsAgo(14)), nextServiceDue: ym(monthsAgo(2)),
      pressureTestDate: ym(monthsAgo(14)), pressureTestDue: addYearsYm(monthsAgo(14), 5),
      checklist: passChecklist("9kg DCP"), status: "pass",
    }));
    siteA.push(await addEquipment(siteAId, {
      type: "2kg CO2", serial: "FE-1003", location: "Server room — 1st floor",
    }));
    siteA.push(await addEquipment(siteAId, {
      type: "10kg CO2", serial: "FE-1004", location: "Kitchen — 1st floor",
      serviceDate: ym(monthsAgo(3)), inspectionDate: ym(monthsAgo(3)), nextServiceDue: ym(monthsFromNow(9)),
      weightCheckDate: ym(monthsAgo(7)), weightCheckDue: ym(monthsAgo(1)),
      checklist: passChecklist("10kg CO2"), status: "attention",
      notes: "Content weight slightly below tolerance at last check — monitor at next visit.",
    }));
    const waterRecharge = monthsAgo(56);
    siteA.push(await addEquipment(siteAId, {
      type: "9L Water", serial: "FE-1005", location: "Corridor — 2nd floor",
      serviceDate: ym(monthsAgo(5)), inspectionDate: ym(monthsAgo(5)), nextServiceDue: ym(monthsFromNow(7)),
      pressureTestDate: ym(monthsAgo(5)), pressureTestDue: addYearsYm(monthsAgo(5), 5),
      checklist: passChecklist("9L Water"), status: "pass",
      rechargeRequired: true, rechargeDate: ym(waterRecharge), mediumReplaceDue: addYearsYm(waterRecharge, 5),
      rechargeMedium: "9 L water with additive", lastRechargeDate: ym(waterRecharge), lastRechargeMedium: "9 L water with additive",
    }));
    const foamRecharge = monthsAgo(63);
    siteA.push(await addEquipment(siteAId, {
      type: "9L Foam", serial: "FE-1006", location: "Plant room — 2nd floor",
      serviceDate: ym(monthsAgo(6)), inspectionDate: ym(monthsAgo(6)), nextServiceDue: ym(monthsFromNow(6)),
      pressureTestDate: ym(monthsAgo(6)), pressureTestDue: addYearsYm(monthsAgo(6), 5),
      checklist: passChecklist("9L Foam"), status: "pass",
      rechargeRequired: true, rechargeDate: ym(foamRecharge), mediumReplaceDue: addYearsYm(foamRecharge, 5),
      rechargeMedium: "9 L AFFF foam premix", lastRechargeDate: ym(foamRecharge), lastRechargeMedium: "9 L AFFF foam premix",
    }));
    siteA.push(await addEquipment(siteAId, {
      type: "2kg DCP", serial: "FE-1007", location: "Boardroom — 3rd floor",
      condemned: true, condemnedDate: ym(monthsAgo(1)), status: "fail",
      condemnedReason: "Severe corrosion and pitting to cylinder body found during inspection.",
      condemnedCriteria: { corrosion: true },
    }));
    siteA.push(await addEquipment(siteAId, {
      type: "1.5kg DCP", serial: "FE-1008", location: "Stairwell A — 3rd floor",
      condemned: true, condemnedDate: ym(monthsAgo(1)), status: "fail",
      condemnedReason: "Damaged cylinder valve threads.",
      condemnedCriteria: { threads: true },
      condemnedReportSentAt: ts(daysAgo(3)),
    }));
    siteA.push(await addEquipment(siteAId, {
      type: "Trolley", serial: "FE-1009", location: "Basement parking",
      condemned: true, condemnedDate: ym(monthsAgo(2)), status: "fail",
      condemnedReason: "Cylinder exposed to fire during a workshop incident on the premises.",
      condemnedCriteria: { fire: true },
      condemnedReportSentAt: ts(daysAgo(10)),
    }));
    siteA.push(await addEquipment(siteAId, {
      type: "Lithium", serial: "FE-1010", location: "EV charging bay — basement",
      condemned: true, condemnedDate: ym(monthsAgo(2)), status: "fail",
      condemnedReason: "Obsolete type, beyond serviceable life.",
      condemnedCriteria: { obsolete: true }, replacedBy: "FE-1010-B",
      condemnedReportSentAt: ts(daysAgo(20)),
      condemnedActionPlan: "replace-company",
      condemnedActionPlanNotes: "Client confirmed replacement via our workshop — new unit on order.",
      condemnedActionPlanDate: iso(daysAgo(13)),
    }));
    siteA.push(await addEquipment(siteAId, {
      type: "Hose reel", serial: "HR-2001", location: "Stairwell B — every floor",
      serviceDate: ym(monthsAgo(2)), inspectionDate: ym(monthsAgo(2)), nextServiceDue: ym(monthsFromNow(10)),
      hoseReplacedDate: ym(monthsAgo(74)), hoseReplacedDue: ym(monthsAgo(2)),
      staticPressureKpa: "350", hoseLengthM: "30",
      checklist: passChecklist("Hose reel"), status: "pass",
    }));
    siteA.push(await addEquipment(siteAId, {
      type: "Hydrant", serial: "HY-3001", location: "External — north wall",
      serviceDate: ym(monthsAgo(4)), inspectionDate: ym(monthsAgo(4)), nextServiceDue: ym(monthsFromNow(8)),
      staticPressureKpa: "420",
      checklist: passChecklist("Hydrant"), status: "pass",
    }));
    siteA.push(await addEquipment(siteAId, {
      type: "Siren", serial: "SR-4001", location: "External — main entrance",
      serviceDate: ym(monthsAgo(2)), inspectionDate: ym(monthsAgo(2)), nextServiceDue: ym(monthsFromNow(10)),
      checklist: passChecklist("Siren"), status: "pass",
    }));
    siteA.push(await addEquipment(siteAId, {
      type: "Fire Blanket", serial: "FB-5001", location: "Kitchen — 1st floor",
      serviceDate: ym(monthsAgo(1)), inspectionDate: ym(monthsAgo(1)), nextServiceDue: ym(monthsFromNow(11)),
      checklist: passChecklist("Fire Blanket"), status: "pass",
    }));
    siteA.push(await addEquipment(siteAId, {
      type: "4.5kg DCP", serial: "FE-1011", location: "Gym — 4th floor",
      serviceDate: ym(monthsAgo(1)), inspectionDate: ym(monthsAgo(1)), nextServiceDue: ym(monthsFromNow(11)),
      checklist: passChecklist("4.5kg DCP"), status: "attention",
      notes: "Discharged during use — recharge required.",
      rechargeRequired: true, rechargeDate: null,
    }));
    for (const eq of siteA) {
      await logHistory(eq, eq.condemned ? "condemned" : (eq.rechargeDate ? "recharge" : "service"),
        monthDateTime(eq.condemnedDate || eq.serviceDate));
    }

    const siteB = [];
    siteB.push(await addEquipment(siteBId, {
      type: "4.5kg DCP", serial: "BH-2101", location: "Office — front",
      serviceDate: ym(monthsAgo(2)), inspectionDate: ym(monthsAgo(2)), nextServiceDue: ym(monthsFromNow(10)),
      pressureTestDate: ym(monthsAgo(2)), pressureTestDue: addYearsYm(monthsAgo(2), 5),
      checklist: passChecklist("4.5kg DCP"), status: "pass",
    }));
    siteB.push(await addEquipment(siteBId, {
      type: "9kg DCP", serial: "BH-2102", location: "Warehouse floor — bay 1",
      serviceDate: ym(monthsAgo(2)), inspectionDate: ym(monthsAgo(2)), nextServiceDue: ym(monthsFromNow(10)),
      pressureTestDate: ym(monthsAgo(2)), pressureTestDue: addYearsYm(monthsAgo(2), 5),
      checklist: passChecklist("9kg DCP"), status: "pass",
    }));
    siteB.push(await addEquipment(siteBId, {
      type: "5kg CO2", serial: "BH-2103", location: "Warehouse floor — bay 2",
      serviceDate: ym(monthsAgo(2)), inspectionDate: ym(monthsAgo(2)), nextServiceDue: ym(monthsFromNow(10)),
      weightCheckDate: ym(monthsAgo(2)), weightCheckDue: ym(monthsFromNow(4)),
      pressureTestDate: ym(monthsAgo(2)), pressureTestDue: addYearsYm(monthsAgo(2), 10),
      checklist: passChecklist("5kg CO2"), status: "pass",
    }));
    siteB.push(await addEquipment(siteBId, {
      type: "9L Water", serial: "BH-2104", location: "Loading dock",
      serviceDate: ym(monthsAgo(2)), inspectionDate: ym(monthsAgo(2)), nextServiceDue: ym(monthsFromNow(10)),
      pressureTestDate: ym(monthsAgo(2)), pressureTestDue: addYearsYm(monthsAgo(2), 5),
      checklist: passChecklist("9L Water"), status: "pass",
      lastRechargeDate: ym(monthsAgo(2)), lastRechargeMedium: "9 L water with additive",
      mediumReplaceDue: addYearsYm(monthsAgo(2), 5),
    }));
    siteB.push(await addEquipment(siteBId, {
      type: "Hydrant", serial: "BH-HY01", location: "External — yard",
      serviceDate: ym(monthsAgo(2)), inspectionDate: ym(monthsAgo(2)), nextServiceDue: ym(monthsFromNow(10)),
      staticPressureKpa: "380",
      checklist: passChecklist("Hydrant"), status: "pass",
    }));
    for (const eq of siteB) {
      await logHistory(eq, "service", monthDateTime(eq.serviceDate));
    }
    log(`Equipment created: ${siteA.length} at Riverside Office Park, ${siteB.length} at Blue Harbour Warehouse.`);

    /* ------------------------- logbook / trainee ------------------------- */
    await db.collection("traineeAssignments").doc(traineeUid).set({
      status: "active", companyId: COMPANY_ID,
      traineeName: TRAINEE_NAME, traineeNumber: TRAINEE_NUMBER,
      supervisorId: techUid, supervisorName: TECH_NAME, supervisorSaqcc: TECH_SAQCC,
      startDate: iso(monthsAgo(4)), endDateExpected: iso(monthsFromNow(2)),
      createdAt: ts(monthsAgo(4)), createdBy: adminUid, updatedAt: ts(monthsAgo(4)), updatedBy: adminUid,
    });
    function obs(n, monthsBackStart) {
      const out = [];
      for (let i = 0; i < n; i++) {
        out.push({ date: iso(monthsAgo(monthsBackStart - i)), comment: "Observed during a site visit — performed correctly under supervision.", markedBy: techUid, markedByName: TECH_NAME });
      }
      return out;
    }
    await db.collection("traineeCompetencies").doc(traineeUid).set({
      companyId: COMPANY_ID,
      items: {
        ext_safety: { observations: obs(4, 4) },
        ext_docs: { observations: obs(4, 4) },
        ext_components_stp: { observations: obs(4, 3) },
        ext_inspect: { observations: obs(2, 2) },
        ext_depressurise: { observations: obs(1, 1) },
        co2_markings: { observations: obs(1, 1) },
      },
    });
    const entries = [
      { daysBack: 110, type: "workshop", site: "Riverside Office Park", work: "Assisted with inspection and maintenance of 6x DCP units, observed pressure gauge checks." },
      { daysBack: 95, type: "on-the-job", site: "Riverside Office Park", work: "Carried out visual inspections under supervision; recorded findings on maintenance labels." },
      { daysBack: 80, type: "workshop", site: "Blue Harbour Warehouse", work: "Observed CO2 weight check procedure and cylinder handling safety precautions." },
      { daysBack: 65, type: "on-the-job", site: "Blue Harbour Warehouse", work: "Assisted with de-pressurising and disassembly of a 9kg DCP unit for maintenance." },
      { daysBack: 50, type: "workshop", site: "Riverside Office Park", work: "Practised internal/external cylinder inspection and identifying condemning criteria." },
      { daysBack: 35, type: "on-the-job", site: "Riverside Office Park", work: "Assisted reassembly and re-pressurising of two extinguishers after maintenance." },
      { daysBack: 3, type: "workshop", site: "Blue Harbour Warehouse", work: "Observed final inspection and labelling of maintained units — awaiting witness sign-off." },
    ];
    let draftEntryId = null;
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const created = daysAgo(e.daysBack);
      const isDraft = i === entries.length - 1;
      const payload = {
        traineeId: traineeUid, traineeName: TRAINEE_NAME, traineeNumber: TRAINEE_NUMBER,
        date: iso(created), trainingType: e.type, siteClient: e.site, workPerformed: e.work,
        technicianId: techUid, technicianName: TECH_NAME, technicianSaqcc: isDraft ? "" : TECH_SAQCC,
        status: isDraft ? "draft" : "signed",
        companyId: COMPANY_ID, createdAt: ts(created), createdBy: traineeUid, updatedAt: ts(created),
        createdIp: "102.65.10.24", createdDeviceId: "demo-device-trainee", createdUserAgent: "Mozilla/5.0 (seed script)",
      };
      if (!isDraft) {
        const signedAt = new Date(created.getTime() + 24 * 3600 * 1000);
        Object.assign(payload, {
          technicianComments: "Work observed and performed to standard.",
          signedAt: ts(signedAt), signedBy: techUid,
          signedIp: "102.65.10.55", signedDeviceId: "demo-device-tech", signedUserAgent: "Mozilla/5.0 (seed script)",
        });
      }
      const ref = await db.collection("logbookEntries").add(payload);
      if (isDraft) draftEntryId = ref.id;
    }
    log("Trainee records created: assignment, competency progress, 6 signed + 1 draft logbook entries.");

    /* --------------------------- monthly checks -------------------------- */
    const activeIds = siteA.filter((e) => !e.condemned).map((e) => e.id);
    for (let m = 3; m >= 1; m--) {
      const monthDate = monthsAgo(m);
      const month = ym(monthDate);
      const results = {}, faultNotes = {};
      activeIds.forEach((id, idx) => {
        const isFault = m === 2 && idx === 1;
        results[id] = isFault ? "fault" : "ok";
        if (isFault) faultNotes[id] = "Pressure indicator slightly low — flagged for maintenance company.";
      });
      await db.collection("monthlyChecks").doc(`${siteAId}_${month}`).set({
        siteId: siteAId, companyId: COMPANY_ID, month,
        checkedByName: COMPETENT_NAME, checkedBy: competentUid, recordedByName: COMPETENT_NAME,
        results, faultNotes, notes: m === 2 ? "One unit flagged, reported to maintenance company." : "",
        updatedAt: ts(monthDate),
      });
    }
    log("Monthly checks created for the past 3 months (current month left open for a live check-in).");

    /* ------------------------------ audit tab ---------------------------- */
    const branchRef = db.collection("branches").doc();
    await branchRef.set({
      companyId: COMPANY_ID, name: "Head Office Workshop — Cape Town",
      address: "12 Protea Road, Century City, Cape Town, 7441", phone: "021 555 0134",
      markPermitNo: "SABS-MP-00234-B1", markPermitIssueDate: iso(monthsAgo(20)), markPermitExpiryDate: iso(monthsFromNow(16)),
      notes: "Permanent workshop — hydrostatic and high-pressure test bays, powder refill station.",
      markPermitFileURL: "", updatedAt: ts(NOW), createdAt: ts(monthsAgo(20)), active: true,
    });
    const branchId = branchRef.id;

    // One vehicle of each Annex A.8.2 purpose. The delivery vehicle is left
    // without a roadworthy date or a driver, so A.8.2.5 shows as not on file.
    await db.collection("vehicles").doc().set({
      companyId: COMPANY_ID, registrationNo: "CA 123-456", description: "Toyota Hilux mobile workshop",
      purpose: "mobileworkshop", branchId, assignedTechnicianId: techUid,
      assignments: [
        { staffId: competentUid, name: COMPETENT_NAME, from: iso(monthsAgo(20)), to: iso(monthsAgo(6)) },
        { staffId: techUid, name: TECH_NAME, from: iso(monthsAgo(6)), to: "" },
      ],
      licenceDiskExpiry: iso(monthsFromNow(5)), roadworthyDate: iso(monthsAgo(3)),
      mobileWorkshopApprovalRef: "SABS-MW-00981", mobileWorkshopApprovalExpiry: iso(monthsFromNow(10)),
      carriedExtinguisherSerial: "VF-CARR-0042", carriedExtinguisherServiceDate: iso(monthsAgo(3)),
      notes: "", licenceDiskFileURL: "", approvalLetterFileURL: "",
      updatedAt: ts(NOW), createdAt: ts(monthsAgo(20)), active: true,
    });
    await db.collection("vehicles").doc().set({
      companyId: COMPANY_ID, registrationNo: "CA 654-321", description: "Isuzu NPR delivery truck",
      purpose: "delivery", branchId, assignedTechnicianId: "", assignments: [],
      licenceDiskExpiry: iso(monthsFromNow(6)), roadworthyDate: "",
      mobileWorkshopApprovalRef: "", mobileWorkshopApprovalExpiry: "",
      carriedExtinguisherSerial: "", carriedExtinguisherServiceDate: "",
      notes: "Roadworthy certificate still to be captured.", licenceDiskFileURL: "", approvalLetterFileURL: "",
      updatedAt: ts(NOW), createdAt: ts(monthsAgo(14)), active: true,
    });
    await db.collection("vehicles").doc().set({
      companyId: COMPANY_ID, registrationNo: "CA 987-654", description: "Toyota Quantum maintenance van",
      purpose: "maintenance", branchId, assignedTechnicianId: techUid,
      assignments: [{ staffId: techUid, name: TECH_NAME, from: iso(monthsAgo(9)), to: "" }],
      licenceDiskExpiry: iso(monthsFromNow(8)), roadworthyDate: iso(monthsAgo(2)),
      mobileWorkshopApprovalRef: "", mobileWorkshopApprovalExpiry: "",
      carriedExtinguisherSerial: "VF-CARR-0051", carriedExtinguisherServiceDate: iso(monthsAgo(2)),
      notes: "", licenceDiskFileURL: "", approvalLetterFileURL: "",
      updatedAt: ts(NOW), createdAt: ts(monthsAgo(9)), active: true,
    });

    // Designation, authorities and one delegate each. The trainee has no
    // delegate (trainees work under supervision).
    await db.collection("technicians").doc(techUid).update({
      branchId, saqccRegExpiry: iso(monthsFromNow(7)), medicalCertExpiry: iso(monthsFromNow(9)),
      designation: "Senior Technician", appointments: "Workshop Supervisor", delegateId: competentUid,
    });
    await db.collection("technicians").doc(competentUid).update({
      branchId, saqccRegExpiry: iso(monthsFromNow(3)), medicalCertExpiry: iso(daysFromNow(25)),
      designation: "Site Responsible Person", appointments: "SHE Rep", delegateId: techUid,
    });
    await db.collection("technicians").doc(adminUid).update({
      designation: "Compliance Manager", appointments: "SAQCC company contact", delegateId: techUid,
    });

    const companyDocs = [
      ["sabs-mark-permit", "SABS 1475 Mark Permit", "SABS-MP-00234", monthsAgo(20), monthsFromNow(16)],
      ["saqcc-company-registration", "SAQCC Fire company registration", "SAQCC-CO-8821", monthsAgo(30), monthsFromNow(6)],
      ["tax-clearance", "Tax clearance certificate", "TCC-2025-9911", monthsAgo(12), null],
      ["public-liability-insurance", "Public liability insurance", "PLI-4471203", monthsAgo(6), monthsFromNow(9)],
      ["coida-good-standing", "COIDA letter of good standing", "COIDA-2025-330", monthsAgo(11), null],
      ["bbbee-certificate", "B-BBEE certificate", "BEE-2025-77", monthsAgo(9), monthsFromNow(11)],
    ];
    const expiryOverrides = { "tax-clearance": daysAgo(10), "coida-good-standing": daysFromNow(20) };
    for (const [type, title, ref, issue, expiry] of companyDocs) {
      const expiryDate = expiryOverrides[type] || expiry;
      await db.collection("companyDocuments").doc().set({
        companyId: COMPANY_ID, type, title, referenceNo: ref,
        issueDate: iso(issue), expiryDate: iso(expiryDate), notes: "", fileURL: "",
        updatedAt: ts(NOW), createdAt: ts(issue),
      });
    }

    // Calibration covers what goes to the lab: mass pieces and master gauges.
    // Scales and working gauges are production control equipment, seeded as
    // Production tools below.
    await db.collection("calibrationCertificates").doc().set({
      companyId: COMPANY_ID, instrumentType: "master", instrument: "Master pressure gauge 0–4 000 kPa", instrumentSerial: "MG-002",
      labName: "SANAS Test Lab (Pty) Ltd", labAccreditationNo: "T0999",
      calibrationDate: iso(monthsAgo(5)), nextDueDate: iso(monthsFromNow(7)),
      certificateNumber: "CAL-2026-0412", notes: "", certificateFileURL: "",
      updatedAt: ts(monthsAgo(5)), createdAt: ts(monthsAgo(5)),
    });
    await db.collection("calibrationCertificates").doc().set({
      companyId: COMPANY_ID, instrumentType: "masspieces", instrument: "Reference mass piece set", instrumentSerial: "RM-006",
      labName: "SANAS Test Lab (Pty) Ltd", labAccreditationNo: "T0999",
      calibrationDate: iso(monthsAgo(10)), nextDueDate: iso(monthsFromNow(2)),
      certificateNumber: "CAL-2025-0134", notes: "", certificateFileURL: "",
      updatedAt: ts(monthsAgo(10)), createdAt: ts(monthsAgo(10)),
    });
    await db.collection("calibrationCertificates").doc().set({
      companyId: COMPANY_ID, instrumentType: "masspieces", instrument: "Reference mass piece 20 kg", instrumentSerial: "RM-007",
      labName: "SANAS Test Lab (Pty) Ltd", labAccreditationNo: "T0999",
      calibrationDate: iso(monthsAgo(14)), nextDueDate: iso(monthsAgo(2)),
      certificateNumber: "CAL-2024-0876", notes: "Overdue for renewal.", certificateFileURL: "",
      updatedAt: ts(monthsAgo(14)), createdAt: ts(monthsAgo(14)),
    });

    for (let i = 1; i <= 5; i++) {
      const checkDate = daysAgo(7 * i);
      const isFail = i === 3;
      await db.collection("calibrations").add({
        checkDate: iso(checkDate), type: i % 2 === 0 ? "gauge" : "scale",
        equipment: i % 2 === 0 ? "Working pressure gauge WG-02" : "Digital platform scale",
        reference: "Master pressure gauge MPG-001", reading: isFail ? "off by 4%" : "within tolerance",
        deviation: isFail ? "4%" : "<1%", result: isFail ? "fail" : "pass",
        action: isFail ? "Gauge withdrawn from use, replaced with spare, workshop notified for recalibration." : "",
        technicianName: TECH_NAME, technicianSaqcc: TECH_SAQCC,
        createdBy: techUid, companyId: COMPANY_ID, createdAt: ts(checkDate),
      });
    }

    // ownerType: workshop → Workshop tools, technician → Maintenance vehicle
    // tools, production → Production tools (production control equipment).
    const tools = [
      ["Hydrostatic low-pressure test unit", "production", "HLP-2201"],
      ["Acceptable high-pressure test unit", "production", "HHP-1187"],
      ["2mm sieve", "workshop", "SV-004"],
      ["Drying cabinet", "workshop", "DC-002"],
      ["Inspection light", "workshop", "IL-011"],
      ["Digital platform scale", "production", "SCL-014"],
      ["Master pressure gauge #1", "production", "MPG-001"],
      ["Massmeter (0.1kg accuracy)", "technician", "MM-0.1-009"],
    ];
    const toolIds = [];
    for (const [name, ownerType, serial] of tools) {
      const ref = db.collection("tools").doc();
      await ref.set({
        companyId: COMPANY_ID, name, ownerType, serial,
        branchId: ownerType !== "technician" ? branchId : "",
        assignedTechnicianId: ownerType === "technician" ? techUid : "",
        responsibleTechnicianId: ownerType !== "technician" ? techUid : "",
        notes: "", updatedAt: ts(NOW), createdAt: ts(monthsAgo(18)), active: true,
      });
      toolIds.push({ id: ref.id, name });
    }
    for (let i = 0; i < 3; i++) {
      const tool = toolIds[i];
      await db.collection("toolChecks").add({
        companyId: COMPANY_ID, toolId: tool.id, toolName: tool.name,
        checkDate: iso(daysAgo(7 * (i + 1))), result: "ok", notes: "",
        checkedBy: techUid, checkedByName: TECH_NAME, createdAt: ts(daysAgo(7 * (i + 1))),
      });
    }

    const topicARef = db.collection("mandatoryTopics").doc();
    await topicARef.set({ companyId: COMPANY_ID, name: "Fire safety & PPE induction", recurrenceMonths: 12, notes: "", updatedAt: ts(NOW), createdAt: ts(monthsAgo(20)), active: true });
    const topicBRef = db.collection("mandatoryTopics").doc();
    await topicBRef.set({ companyId: COMPANY_ID, name: "Manual handling & lifting", recurrenceMonths: 12, notes: "", updatedAt: ts(NOW), createdAt: ts(monthsAgo(20)), active: true });

    /* ------------------------ SANS 1475 audit data ------------------------ */
    // Enough in each of the three collections to show every state on the Audit
    // tab: fully on file, partly ticked, empty, not applicable and greyed out.
    const clauseDocs = [
      ["4.1", { checklist: tick("intake", "emptying", "inprocess", "dispatch", "walkways"), notes: "Site plan v3 lodged with the SABS Mark Permit application." }],
      ["4.3", { checklist: tick("shielded", "operator", "relief", "cordoned", "signage", "cylinders", "ignition") }],
      ["4.5", { checklist: tick("secured", "regulators") }],
      ["4.7", { checklist: tick("dry", "sealed", "contamination", "fifo", "spill") }],
      ["4.8.1", { checklist: tick("cage", "ppe", "spill") }],
      ["5.2.1", { checklist: tick("depressurise", "ppe", "stable", "areaclear") }],
      ["5.2.5", { checklist: tick("depressurise", "dustmask") }],
      ["4.8.2", { checklist: tick("weighed", "noflame", "secured") }],
      ["5.1.8", { status: "na", notes: "We don't re-coat aluminium cylinders — they are sent to a specialist." }],
      ["P2-6.1.3", { checklist: tick("present", "condition") }],
      ["P2-6.1.4", { checklist: tick("operates", "leaks", "condition", "coupling") }],
      ["P2-6.1.9", { checklist: tick("available", "isolating") }],
      ["P2-6.2.2", { checklist: tick("standpipe", "valvebody") }],
    ];
    for (const [clause, data] of clauseDocs) {
      await db.collection("sans1475Checklist").doc(`${COMPANY_ID}_${safeClauseKey(clause)}`).set(Object.assign({
        companyId: COMPANY_ID, clause, status: "", notes: "", checklist: {},
      }, data, { updatedAt: ts(NOW) }));
    }

    const entry = (clause, fields, when) => db.collection("sans1475RegisterEntries").add(Object.assign({
      companyId: COMPANY_ID, clause,
    }, fields, { createdAt: ts(when), createdByName: ADMIN_NAME }));

    // Materials & components log (4.4 / A.4), including a disposal (4.7.2).
    await entry("4.4", { entryType: "Purchase / restock", medType: "DCP", standardRef: "SANS 1910", supplier: "Cape Fire Supplies", batchNo: "DCP-24-0871", certRef: "COC-5521", testDate: iso(monthsAgo(5)), notes: "" }, monthsAgo(5));
    await entry("4.4", { entryType: "Purchase / restock", medType: "Foam", standardRef: "", supplier: "Cape Fire Supplies", batchNo: "FM-24-0233", certRef: "COC-5540", testDate: iso(monthsAgo(3)), notes: "" }, monthsAgo(3));
    await entry("4.4", { entryType: "Purchase / restock", medType: "Component (valve, seal, gauge, cartridge…)", standardRef: "", supplier: "Valve & Seal Co", batchNo: "V-2291", certRef: "", testDate: iso(monthsAgo(4)), notes: "Cylinder valves and O-ring kits." }, monthsAgo(4));
    await entry("4.4", { entryType: "Disposal", medType: "DCP", standardRef: "", supplier: "", batchNo: "DCP-23-0412", certRef: "DISP-0316", testDate: iso(monthsAgo(2)), notes: "Contaminated with moisture — collected by a licensed waste handler." }, monthsAgo(2));

    // PPE register (4.9; also serves Part 2 4.3).
    await entry("4.9", { staffId: techUid, itemType: "Gloves", issueDate: iso(monthsAgo(4)), condition: "Good", replaceBy: iso(monthsFromNow(8)), notes: "" }, monthsAgo(4));
    await entry("4.9", { staffId: techUid, itemType: "Goggles / face shield", issueDate: iso(monthsAgo(4)), condition: "Good", replaceBy: iso(monthsFromNow(20)), notes: "" }, monthsAgo(4));
    await entry("4.9", { staffId: techUid, itemType: "Respirator / dust mask", issueDate: iso(monthsAgo(7)), condition: "Needs replacement", replaceBy: iso(daysFromNow(10)), notes: "Filter due." }, monthsAgo(7));
    await entry("4.9", { staffId: competentUid, itemType: "Safety boots", issueDate: iso(monthsAgo(6)), condition: "Good", replaceBy: iso(monthsFromNow(6)), notes: "" }, monthsAgo(6));

    // Conversion & modification register (5.1.4 / 5.1.6 / Part 2 5.4).
    await entry("5.1.6", { serial: "VF-0007", workType: "Conversion", fromType: "9L Foam", toType: "9L Water", description: "Foam extinguisher converted to water; cylinder flushed, refilled and relabelled.", workDate: iso(monthsAgo(3)), technician: TECH_NAME, approvedBy: COMPETENT_NAME, notes: "" }, monthsAgo(3));
    await entry("5.1.6", { serial: "HR-2003", workType: "Repair", fromType: "", toType: "", description: "Hose reel swing arm bracket replaced.", workDate: iso(monthsAgo(1)), technician: TECH_NAME, approvedBy: COMPETENT_NAME, notes: "" }, monthsAgo(1));

    // Label photos (6.1 register, tagged by what the label is used on).
    await entry("6.1", { labelFor: "Extinguisher", description: "Standard maintenance label, 2026 stock", photoDate: iso(monthsAgo(2)), notes: "" }, monthsAgo(2));
    await entry("6.1", { labelFor: "Fire hose reel", description: "Hose reel maintenance label", photoDate: iso(monthsAgo(2)), notes: "" }, monthsAgo(2));
    await entry("6.1", { labelFor: "Above-ground hydrant", description: "Hydrant maintenance label", photoDate: iso(monthsAgo(1)), notes: "" }, monthsAgo(1));
    await entry("6.2", { description: "Pressure test label, current design", photoDate: iso(monthsAgo(2)), notes: "" }, monthsAgo(2));

    // Complaints register (A.7.1): one closed, one still open.
    await entry("A-7.1", { complaintDate: iso(monthsAgo(3)), complainant: "Riverside Office Park", reference: "Cert CM-0412", description: "Extinguisher on the 3rd floor found without its tamper seal after maintenance.", actionTaken: "Revisited within 24 hours, seal fitted and unit re-inspected.", staffId: competentUid, status: "Closed", closedDate: iso(daysAgo(87)) }, monthsAgo(3));
    await entry("A-7.1", { complaintDate: iso(daysAgo(6)), complainant: "Bellville Depot", reference: "Cert CM-0519", description: "Maintenance certificate issued with the wrong serial number.", actionTaken: "Corrected certificate requested from the workshop.", staffId: techUid, status: "Open", closedDate: "" }, daysAgo(6));

    // Documents register (A.7.2 / A.7.3): one row per procedure, tagged with the
    // clauses it covers. 5.1.5, 5.5.3 and A.6.3 are deliberately left untagged.
    const docs = [
      { title: "Quality manual", docType: "Policy", docRef: "QM-001", version: "3", issueDate: iso(monthsAgo(8)), reviewDate: iso(monthsFromNow(4)), owner: ADMIN_NAME, covers: "A-1,A-6.1" },
      { title: "Reconditioning procedure", docType: "Procedure", docRef: "RP-002", version: "2", issueDate: iso(monthsAgo(10)), reviewDate: iso(monthsFromNow(2)), owner: COMPETENT_NAME, covers: "5.1.7,P2-6.1.1,P2-6.2.1" },
      { title: "Final inspection procedure", docType: "Procedure", docRef: "FI-003", version: "1", issueDate: iso(monthsAgo(10)), reviewDate: iso(monthsFromNow(2)), owner: COMPETENT_NAME, covers: "A-6.2" },
      { title: "Reconditioning frequency schedule", docType: "Procedure", docRef: "RF-004", version: "1", issueDate: iso(monthsAgo(6)), reviewDate: iso(monthsFromNow(6)), owner: TECH_NAME, covers: "5.1.3,P2-5.3" },
      { title: "SANS 1475 reference copies", docType: "Reference standard", docRef: "REF-005", version: "", issueDate: "", reviewDate: "", owner: ADMIN_NAME, covers: "" },
    ];
    for (const d of docs) await entry("A-7.2", d, monthsAgo(6));

    // Reconditioning jobs (A.6.2 final inspection; 5.1 / 5.4 / Part 2 5.1 & 8).
    const done = tick("stripped", "inspectcylinder", "inspectvalve", "seals", "recharged", "tested", "reassembled", "finalinspect");
    const jobs = [
      { serial: "VF-0101", equipmentType: "9kg DCP", status: "complete", received: daysAgo(40), completed: daysAgo(36), checklist: done, notes: "" },
      { serial: "VF-0102", equipmentType: "2kg CO2", status: "complete", received: daysAgo(25), completed: daysAgo(21), checklist: done, notes: "" },
      { serial: "HR-2001", equipmentType: "Hose reel", status: "complete", received: daysAgo(18), completed: daysAgo(15), checklist: done, notes: "New hose and nozzle fitted." },
      { serial: "VF-0104", equipmentType: "9L Foam", status: "in-progress", received: daysAgo(4), completed: null, checklist: tick("stripped", "inspectcylinder"), notes: "Awaiting replacement valve." },
    ];
    for (const j of jobs) {
      await db.collection("reconditioningJobs").add({
        companyId: COMPANY_ID, serial: j.serial, equipmentType: j.equipmentType,
        assignedTechnicianId: techUid, receivedDate: iso(j.received), completedDate: j.completed ? iso(j.completed) : "",
        status: j.status, checklist: j.checklist, notes: j.notes,
        createdAt: ts(j.received), updatedAt: ts(j.completed || j.received),
      });
    }
    log("SANS 1475 audit data created: 13 clause records, 7 registers (21 entries), 4 reconditioning jobs.");

    /* ---------------------------- toolbox talks -------------------------- */
    async function talk(topicId, topicName, when, presenterName, attendeeUids) {
      const ref = db.collection("toolboxTalks").doc();
      await ref.set({
        companyId: COMPANY_ID, topic: topicName, date: iso(when), presenterName, notes: "",
        invitedIds: attendeeUids, mandatoryTopicId: topicId, mandatoryTopicName: topicName,
        createdBy: techUid, createdByName: TECH_NAME, createdAt: ts(when), updatedAt: ts(when),
      });
      return ref;
    }
    async function signAttendee(ref, uid, name, role, topicId, when) {
      await ref.collection("attendees").doc(uid).set({
        companyId: COMPANY_ID, name, role, mandatoryTopicId: topicId,
        signedAt: ts(when), signedIp: "102.65.10.90", signedDeviceId: "demo-device-" + uid.slice(0, 6), signedUserAgent: "Mozilla/5.0 (seed script)",
      });
    }
    const talkA = await talk(topicARef.id, "Fire safety & PPE induction", monthsAgo(2), ADMIN_NAME, [techUid, competentUid, traineeUid]);
    await signAttendee(talkA, techUid, TECH_NAME, "technician", topicARef.id, monthsAgo(2));
    await signAttendee(talkA, competentUid, COMPETENT_NAME, "competent", topicARef.id, monthsAgo(2));
    await signAttendee(talkA, traineeUid, TRAINEE_NAME, "trainee", topicARef.id, monthsAgo(2));
    const talkB = await talk(topicBRef.id, "Manual handling & lifting", monthsAgo(14), ADMIN_NAME, [techUid, competentUid, traineeUid]);
    await signAttendee(talkB, techUid, TECH_NAME, "technician", topicBRef.id, monthsAgo(14));
    // Competent Person and trainee left unsigned on topic B — shows "overdue" /
    // "never completed" on the training compliance report.
    log("Toolbox talks created: 2 mandatory topics, 2 talks (mixed signed/unsigned attendance).");

    return { adminUid, techUid, traineeUid, competentUid, siteAId, siteBId, draftEntryId };
  }

  return {
    COMPANY_ID, ADMIN_EMAIL, TECH_NUMBER, TRAINEE_NUMBER, COMPETENT_NUMBER,
    ADMIN_NAME, TECH_NAME, TECH_SAQCC, TRAINEE_NAME, COMPETENT_NAME,
    buildDemoTenant,
  };
});
