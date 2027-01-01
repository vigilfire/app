/**
 * Vigil Core + module pricing — the source of truth for:
 *  - what Core includes (seat allowances) and what each of the 3 feature
 *    modules unlocks and includes (the client reports — certificate,
 *    pressure test, recharge, condemned units, emailing documents — were the
 *    separate Client Module until they were folded into Core)
 *  - what each add-on costs on top
 *  - `calculateMonthlyPrice()`, used wherever a company's monthly bill needs
 *    computing
 *
 * admin.html keeps its own copy of these same constants (there's no shared
 * build step to import this file from a static HTML page) — update both
 * files together whenever a price or allowance changes.
 *
 * There is only one base tier (Core) now — no named plans. Every company
 * starts on Core and independently buys whichever of the 3 modules it
 * needs, each priced and gated on its own. Prices are the published Rand
 * figures (excl. VAT) on the marketing site's #pricing section
 * (vigilfire.github.io) — change all three together.
 */
const CORE_PRICE = 2499;
const CORE_INCLUDED_ADMINS = 1;
const CORE_INCLUDED_TECHNICIANS = 3;

const TRAINEE_MODULE_PRICE = 1449;
const TRAINEE_MODULE_INCLUDED_TRAINEES = 2;

const WORKSHOP_MODULE_PRICE = 1899;

const AUDITING_MODULE_PRICE = 1999;
const AUDITING_MODULE_INCLUDED_WORKSHOPS = 1;

const ADDON_PRICES = {
  extraTechnician: 249,
  extraAdmin: 149,
  extraTrainee: 149,
  extraWorkshop: 1279,
};

function calculateMonthlyPrice(company) {
  const m = (company && company.modules) || {};
  const a = (company && company.addOns) || {};
  let total =
    CORE_PRICE +
    (a.extraTechnicians || 0) * ADDON_PRICES.extraTechnician +
    (a.extraAdmins || 0) * ADDON_PRICES.extraAdmin;
  if (m.traineeModule) total += TRAINEE_MODULE_PRICE + (a.extraTrainees || 0) * ADDON_PRICES.extraTrainee;
  if (m.workshopModule) total += WORKSHOP_MODULE_PRICE;
  if (m.auditingModule) total += AUDITING_MODULE_PRICE + (a.extraWorkshops || 0) * ADDON_PRICES.extraWorkshop;
  return total;
}

module.exports = {
  CORE_PRICE,
  CORE_INCLUDED_ADMINS,
  CORE_INCLUDED_TECHNICIANS,
  TRAINEE_MODULE_PRICE,
  TRAINEE_MODULE_INCLUDED_TRAINEES,
  WORKSHOP_MODULE_PRICE,
  AUDITING_MODULE_PRICE,
  AUDITING_MODULE_INCLUDED_WORKSHOPS,
  ADDON_PRICES,
  calculateMonthlyPrice,
};
