/* Runs the emulator tests.   From app/:  node tests/run.js [rules|functions|all]
   Needs Java 21 and the Firebase CLI. Uses the fake project "demo-vigil", so
   nothing here can touch the real vigil-fire project. */
const { spawnSync } = require("child_process");
const path = require("path");

const which = process.argv[2] || "all";
const app = path.join(__dirname, "..");
const suites = {
  rules: { only: "firestore,storage", file: "tests/rules.test.js" },
  // --inspect-functions runs every function in ONE worker process instead of
  // one per function — the per-function workers ran a 4 GB PC out of memory.
  functions: { only: "auth,firestore,functions", file: "tests/functions.test.js", extra: "--inspect-functions 9230" },
};
const run = which === "all" ? Object.keys(suites) : [which];
let failed = false;
for (const name of run) {
  const s = suites[name];
  if (!s) { console.error(`Unknown suite "${name}" — use rules, functions or all.`); process.exit(2); }
  console.log(`\n=== ${name} ===`);
  // One quoted command string: with shell:true an args array is joined
  // unquoted, and the CLI then read the test script's --test as its own flag.
  const cmd = `firebase emulators:exec --project demo-vigil --only ${s.only} ${s.extra || ""} "node --test --test-concurrency=1 ${s.file}"`;
  const r = spawnSync(cmd, {
    cwd: app, stdio: "inherit", shell: true,
    // The functions source takes longer than the CLI's default 10 s to load on this PC.
    // JAVA_TOOL_OPTIONS caps the Firestore emulator's heap for low-RAM machines.
    env: { ...process.env, FUNCTIONS_DISCOVERY_TIMEOUT: "60", JAVA_TOOL_OPTIONS: "-Xmx512m" },
  });
  if (r.status !== 0) failed = true;
}
process.exit(failed ? 1 : 0);
