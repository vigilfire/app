/* Vigil Fire — sales demo sandbox.
   © 2026 Sapphorion. All rights reserved. Proprietary — see index.html.

   Loaded ONLY when the page URL has ?demo (see the loader under the Firebase
   <script> tags in index.html). It replaces window.firebase with an in-browser
   stand-in before the app's own script runs, so the real app — every screen,
   report and workflow — runs unchanged against sample data, with:

     - no login: a role picker ("Explore as Administrator / Technician / …")
     - no network: nothing is read from or written to the live Firebase
       project, no email is sent, no file is uploaded
     - no leftovers: changes live in this browser tab only (sessionStorage) and
       a "Reset" button, or simply a new tab, starts again from scratch

   The sample company is built by demo-data.js — the same builder
   scripts/seed-demo.js uses for the live demo-co tenant — so the two match.

   What the stand-in covers is exactly the Firebase surface index.html uses:
   Auth (sign-in state, password change), Firestore (collection/doc refs,
   where/in/array-contains queries, onSnapshot, batches, collectionGroup,
   FieldValue sentinels, dotted-path updates), Storage (put/putString/
   getDownloadURL/delete) and the Cloud Functions the app calls, emulated here
   with the same validation and the same writes as functions/index.js. The
   server-side triggers the app relies on (serviceEvents history,
   staffDirectory mirror) are emulated too.

   If index.html starts using a new Firebase call or Cloud Function, add it
   here as well, or that one action will report "not available in the demo". */
(function () {
  'use strict';

  const STATE_KEY = 'vfDemoState';
  const STATE_VERSION = 1;
  const IP = '196.21.45.12';   // shown on the sign-off verification screen
  const D = window.VFDemoData;
  if (!D) { console.error('[demo] demo-data.js did not load'); return; }

  const ROLES = [
    { key: 'admin', label: 'Administrator', blurb: 'Sites, certificates and reports, staff, the Due list and the SANS 1475 audit pack.' },
    { key: 'technician', label: 'Technician', blurb: 'Field inspections, maintenance runs, weekly verification and trainee sign-offs.' },
    { key: 'trainee', label: 'Trainee', blurb: 'The digital logbook, competency progress and toolbox talks.' },
    { key: 'competent', label: 'Site Responsible Person', blurb: 'Monthly site checks under SANS 10105-1.' },
  ];

  /* ===================================================================
     Firestore values: Timestamp + FieldValue sentinels
     =================================================================== */
  class Timestamp {
    constructor(seconds, nanoseconds) { this.seconds = seconds; this.nanoseconds = nanoseconds || 0; }
    static fromMillis(ms) { const s = Math.floor(ms / 1000); return new Timestamp(s, Math.round((ms - s * 1000) * 1e6)); }
    static fromDate(d) { return Timestamp.fromMillis(d.getTime()); }
    static now() { return Timestamp.fromMillis(Date.now()); }
    toMillis() { return this.seconds * 1000 + Math.floor(this.nanoseconds / 1e6); }
    toDate() { return new Date(this.toMillis()); }
    isEqual(o) { return o instanceof Timestamp && o.seconds === this.seconds && o.nanoseconds === this.nanoseconds; }
    toJSON() { return { seconds: this.seconds, nanoseconds: this.nanoseconds }; }
    valueOf() { return this.toMillis(); }
  }
  class Sentinel { constructor(kind, arg) { this.kind = kind; this.arg = arg; } }
  const FieldValue = {
    serverTimestamp: () => new Sentinel('ts'),
    arrayUnion: (...a) => new Sentinel('union', a),
    arrayRemove: (...a) => new Sentinel('remove', a),
    delete: () => new Sentinel('delete'),
    increment: (n) => new Sentinel('inc', n),
  };
  const DELETE = {};

  const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) &&
    (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

  function clone(v) {
    if (v instanceof Timestamp) return new Timestamp(v.seconds, v.nanoseconds);
    if (v instanceof Date) return Timestamp.fromDate(v);
    if (Array.isArray(v)) return v.map(clone);
    if (isPlain(v)) {
      const out = {};
      for (const k of Object.keys(v)) if (v[k] !== undefined) out[k] = clone(v[k]);
      return out;
    }
    return v;
  }
  function deepEqual(a, b) {
    if (a instanceof Timestamp || b instanceof Timestamp) {
      return a instanceof Timestamp && b instanceof Timestamp && a.isEqual(b);
    }
    if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
    if (isPlain(a)) {
      if (!isPlain(b)) return false;
      const ka = Object.keys(a), kb = Object.keys(b);
      return ka.length === kb.length && ka.every((k) => deepEqual(a[k], b[k]));
    }
    return a === b;
  }
  // A value being written, with any sentinels resolved against the old value.
  function resolveWrite(v, old) {
    if (v instanceof Sentinel) {
      switch (v.kind) {
        case 'ts': return Timestamp.now();
        case 'delete': return DELETE;
        case 'inc': return (typeof old === 'number' ? old : 0) + v.arg;
        case 'union': {
          const out = Array.isArray(old) ? old.map(clone) : [];
          v.arg.forEach((x) => { if (!out.some((y) => deepEqual(y, x))) out.push(clone(x)); });
          return out;
        }
        case 'remove': return (Array.isArray(old) ? old : []).filter((y) => !v.arg.some((x) => deepEqual(x, y))).map(clone);
      }
    }
    if (v instanceof Date) return Timestamp.fromDate(v);
    if (Array.isArray(v)) return v.map((x) => resolveWrite(x, undefined));
    if (isPlain(v)) {
      const out = {};
      for (const k of Object.keys(v)) {
        const r = resolveWrite(v[k], isPlain(old) ? old[k] : undefined);
        if (r !== DELETE && r !== undefined) out[k] = r;
      }
      return out;
    }
    return clone(v);
  }
  // set(..., {merge:true}): nested maps merge, everything else replaces.
  function mergeInto(target, data) {
    for (const k of Object.keys(data)) {
      const v = data[k];
      if (v === undefined) continue;
      if (isPlain(v)) { target[k] = mergeInto(isPlain(target[k]) ? target[k] : {}, v); continue; }
      const r = resolveWrite(v, target[k]);
      if (r === DELETE) delete target[k]; else target[k] = r;
    }
    return target;
  }
  function getField(data, path) {
    let cur = data;
    for (const p of String(path).split('.')) { if (!isPlain(cur)) return undefined; cur = cur[p]; }
    return cur;
  }
  function setField(data, parts, value) {
    let cur = data;
    for (let i = 0; i < parts.length - 1; i++) {
      if (!isPlain(cur[parts[i]])) cur[parts[i]] = {};
      cur = cur[parts[i]];
    }
    const last = parts[parts.length - 1];
    if (value === DELETE) delete cur[last]; else cur[last] = value;
  }
  const cmpVal = (v) => (v instanceof Timestamp ? v.toMillis() : v);
  function matches(data, f) {
    const v = getField(data, f.field);
    const t = f.value;
    switch (f.op) {
      case '==': return deepEqual(v, t);
      case '!=': return v !== undefined && !deepEqual(v, t);
      case '<': return v !== undefined && v !== null && cmpVal(v) < cmpVal(t);
      case '<=': return v !== undefined && v !== null && cmpVal(v) <= cmpVal(t);
      case '>': return v !== undefined && v !== null && cmpVal(v) > cmpVal(t);
      case '>=': return v !== undefined && v !== null && cmpVal(v) >= cmpVal(t);
      case 'in': return (t || []).some((x) => deepEqual(v, x));
      case 'not-in': return v !== undefined && !(t || []).some((x) => deepEqual(v, x));
      case 'array-contains': return Array.isArray(v) && v.some((x) => deepEqual(x, t));
      case 'array-contains-any': return Array.isArray(v) && v.some((x) => (t || []).some((y) => deepEqual(x, y)));
      default: throw fsError('invalid-argument', `Unsupported query operator "${f.op}" in the demo.`);
    }
  }
  function fsError(code, message) { const e = new Error(message); e.code = code; e.name = 'FirebaseError'; return e; }
  function autoId() {
    const c = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    let s = ''; for (let i = 0; i < 20; i++) s += c[Math.floor(Math.random() * c.length)];
    return s;
  }

  /* ===================================================================
     Firestore stand-in
     =================================================================== */
  const store = new Map();          // "col/id[/sub/id…]" -> data
  const listeners = new Set();
  let triggersOn = false;
  let flushTimer = null;

  class DocumentSnapshot {
    constructor(ref, data) { this.ref = ref; this.id = ref.id; this._d = data; this.exists = data !== undefined; this.metadata = { hasPendingWrites: false, fromCache: false }; }
    data() { return this._d === undefined ? undefined : clone(this._d); }
    get(field) { return this._d === undefined ? undefined : clone(getField(this._d, field)); }
  }
  class QuerySnapshot {
    constructor(query, docs) { this.query = query; this.docs = docs; this.size = docs.length; this.empty = docs.length === 0; this.metadata = { hasPendingWrites: false, fromCache: false }; }
    forEach(cb, thisArg) { this.docs.forEach(cb, thisArg); }
    docChanges() { return this.docs.map((doc, i) => ({ type: 'added', doc, oldIndex: -1, newIndex: i })); }
  }

  class Query {
    constructor(spec) { this._s = spec; }
    _with(extra) { return new Query(Object.assign({}, this._s, extra)); }
    where(field, op, value) {
      if (field && typeof field === 'object' && field._documentId) field = '__name__';
      return this._with({ filters: (this._s.filters || []).concat([{ field, op, value }]) });
    }
    orderBy(field, dir) { return this._with({ order: (this._s.order || []).concat([{ field, dir: dir === 'desc' ? -1 : 1 }]) }); }
    limit(n) { return this._with({ limit: n }); }
    _run() {
      const s = this._s;
      const out = [];
      for (const [path, data] of store) {
        const segs = path.split('/');
        if (s.group) {
          if (segs.length % 2 !== 0 || segs[segs.length - 2] !== s.group) continue;
        } else if (path.slice(0, path.lastIndexOf('/')) !== s.path) continue;
        const id = segs[segs.length - 1];
        if ((s.filters || []).every((f) => (f.field === '__name__' ? matches({ __name__: id }, f) : matches(data, f)))) {
          out.push(new DocumentSnapshot(new DocumentReference(path), data));
        }
      }
      out.sort((a, b) => (a.ref.path < b.ref.path ? -1 : 1));
      (s.order || []).slice().reverse().forEach((o) => out.sort((a, b) => {
        const x = cmpVal(getField(a._d, o.field)), y = cmpVal(getField(b._d, o.field));
        return (x === y ? 0 : (x === undefined || x === null || x < y) ? -1 : 1) * o.dir;
      }));
      return new QuerySnapshot(this, s.limit ? out.slice(0, s.limit) : out);
    }
    get() { return Promise.resolve().then(() => this._run()); }
    onSnapshot(a, b, c) { return listen(() => this._run(), a, b, c); }
  }

  class CollectionReference extends Query {
    constructor(path) { super({ path }); this.path = path; this.id = path.split('/').pop(); }
    get parent() { const i = this.path.lastIndexOf('/'); return i < 0 ? null : new DocumentReference(this.path.slice(0, i)); }
    doc(id) { return new DocumentReference(this.path + '/' + (id === undefined ? autoId() : String(id))); }
    add(data) { const ref = this.doc(); return ref.set(data).then(() => ref); }
  }

  class DocumentReference {
    constructor(path) { this.path = path; this.id = path.split('/').pop(); }
    get parent() { return new CollectionReference(this.path.slice(0, this.path.lastIndexOf('/'))); }
    get firestore() { return db; }
    collection(sub) { return new CollectionReference(this.path + '/' + sub); }
    isEqual(o) { return o instanceof DocumentReference && o.path === this.path; }
    get() { return Promise.resolve().then(() => new DocumentSnapshot(this, store.get(this.path))); }
    set(data, opts) { return commit([{ type: 'set', path: this.path, data, opts }]); }
    update(a, ...rest) { return commit([{ type: 'update', path: this.path, data: updateArgs(a, rest) }]); }
    delete() { return commit([{ type: 'delete', path: this.path }]); }
    onSnapshot(a, b, c) { return listen(() => new DocumentSnapshot(this, store.get(this.path)), a, b, c); }
  }
  // update() also accepts ('field', value, 'field2', value2…).
  function updateArgs(a, rest) {
    if (typeof a !== 'string') return a;
    const out = { [a]: rest[0] };
    for (let i = 1; i + 1 < rest.length; i += 2) out[rest[i]] = rest[i + 1];
    return out;
  }

  // onSnapshot(next, error) | onSnapshot({next, error}) | onSnapshot(options, next, error)
  function listen(run, a, b, c) {
    let next, error;
    if (typeof a === 'function') { next = a; error = b; }
    else if (a && (typeof a.next === 'function' || typeof a.error === 'function')) { next = a.next; error = a.error; }
    else { next = typeof b === 'function' ? b : b && b.next; error = typeof b === 'function' ? c : b && b.error; }
    const l = { run, next, error, active: true };
    listeners.add(l);
    setTimeout(() => deliver(l), 0);
    return () => { l.active = false; listeners.delete(l); };
  }
  function deliver(l) {
    if (!l.active || !l.next) return;
    let snap;
    try { snap = l.run(); } catch (e) { if (l.error) l.error(e); return; }
    try { l.next(snap); } catch (e) { console.error('[demo] snapshot listener threw', e); }
  }
  function scheduleFlush() {
    if (flushTimer) return;
    flushTimer = setTimeout(() => { flushTimer = null; listeners.forEach(deliver); saveState(); }, 0);
  }

  function commit(ops) {
    return Promise.resolve().then(() => {
      // Validate first, so a batch either applies completely or not at all.
      for (const op of ops) {
        if (op.type === 'update' && !store.has(op.path)) {
          throw fsError('not-found', `No document to update: ${op.path}`);
        }
      }
      const changes = [];
      for (const op of ops) {
        const before = store.get(op.path);
        let after;
        if (op.type === 'delete') after = undefined;
        else if (op.type === 'set') {
          if (op.opts && Array.isArray(op.opts.mergeFields)) {
            // Each listed (top-level) field is replaced whole, the rest kept.
            after = before ? clone(before) : {};
            op.opts.mergeFields.forEach((k) => {
              if (!(k in op.data)) return;
              const r = resolveWrite(op.data[k], after[k]);
              if (r === DELETE || r === undefined) delete after[k]; else after[k] = r;
            });
          } else {
            after = (op.opts && op.opts.merge)
              ? mergeInto(before ? clone(before) : {}, op.data)
              : resolveWrite(op.data, undefined);
          }
        } else {
          after = clone(store.get(op.path));
          for (const key of Object.keys(op.data)) {
            const parts = key.split('.');
            setField(after, parts, resolveWrite(op.data[key], getField(after, key)));
          }
        }
        if (after === undefined) store.delete(op.path); else store.set(op.path, after);
        changes.push({ path: op.path, before, after });
      }
      scheduleFlush();
      if (triggersOn) setTimeout(() => runTriggers(changes), 0);
    });
  }

  class WriteBatch {
    constructor() { this._ops = []; }
    set(ref, data, opts) { this._ops.push({ type: 'set', path: ref.path, data, opts }); return this; }
    update(ref, a, ...rest) { this._ops.push({ type: 'update', path: ref.path, data: updateArgs(a, rest) }); return this; }
    delete(ref) { this._ops.push({ type: 'delete', path: ref.path }); return this; }
    commit() { return commit(this._ops); }
  }

  const db = {
    collection: (path) => new CollectionReference(String(path)),
    doc: (path) => new DocumentReference(String(path)),
    collectionGroup: (id) => new Query({ group: id }),
    batch: () => new WriteBatch(),
    runTransaction: async (fn) => {
      const pending = new WriteBatch();
      const tx = {
        get: (ref) => ref.get(),
        set: (ref, d, o) => { pending.set(ref, d, o); return tx; },
        update: (ref, a, ...r) => { pending.update(ref, a, ...r); return tx; },
        delete: (ref) => { pending.delete(ref); return tx; },
      };
      const result = await fn(tx);
      await pending.commit();
      return result;
    },
    enablePersistence: () => Promise.resolve(),
    settings: () => {},
  };

  /* ===================================================================
     Server-side triggers (functions/index.js), emulated
     =================================================================== */
  const SVC_FIELDS = ['serviceDate', 'inspectionDate', 'nextServiceDue', 'pressureTestDate', 'pressureTestDue',
    'weightCheckDate', 'hoseReplacedDate', 'rechargeDate', 'condemnedDate', 'status', 'serviceMass',
    'ptPerformed', 'rechargeRequired', 'condemned', 'condemnedActionPlan'];
  const SVC_SNAPSHOT_FIELDS = ['type', 'make', 'serial', 'location', 'serviceDate', 'inspectionDate', 'nextServiceDue',
    'pressureTestDate', 'pressureTestDue', 'ptPerformed', 'ptPrevDate', 'ptTestPressure', 'ptResult',
    'ptTechnicianName', 'ptTechnicianSaqcc', 'ptChecklist', 'ptNotes', 'serviceMass', 'tareMass', 'weightCheckDate',
    'hoseReplacedDate', 'rechargeRequired', 'rechargeDate', 'rechargeMedium', 'rechargePressureBefore',
    'rechargePressureAfter', 'rechargeTechnicianName', 'rechargeTechnicianSaqcc', 'rechargeChecklist', 'rechargeNotes',
    'condemned', 'condemnedDate', 'condemnedReason', 'condemnedCriteria', 'replacedBy', 'condemnedActionPlan',
    'condemnedActionPlanNotes', 'condemnedActionPlanDate', 'status', 'checklist', 'notes', 'technicianName', 'saqcc'];
  function serviceEventKind(p) {
    if (p.condemned) return 'condemned';
    if (p.ptPerformed) return 'pressure-test';
    if (p.rechargeRequired && p.rechargeDate) return 'recharge';
    if (p.inspectionDate) return 'service';
    return 'update';
  }
  const staffEntry = (t) => ({ name: t.name || '', role: t.role || '', companyId: t.companyId || null, active: t.active !== false, saqcc: t.saqcc || '' });

  function runTriggers(changes) {
    for (const { path, before, after } of changes) {
      const segs = path.split('/');
      if (segs.length !== 2) continue;
      const [col, id] = segs;
      if (col === 'equipment') {
        if (!before && !after) continue;
        const changed = !before || !after || SVC_FIELDS.some((k) => JSON.stringify(after[k] ?? '') !== JSON.stringify(before[k] ?? ''));
        if (!changed) continue;
        const source = after || before;
        const entry = {};
        SVC_SNAPSHOT_FIELDS.forEach((k) => { entry[k] = source[k] === undefined ? null : clone(source[k]); });
        const actor = auth.currentUser;
        const actorDoc = actor && store.get('technicians/' + actor.uid);
        db.collection('serviceEvents').add(Object.assign(entry, {
          equipmentId: id, siteId: source.siteId || null, companyId: source.companyId || null,
          kind: after ? serviceEventKind(after) : 'deleted',
          recordedBy: actor ? actor.uid : null, recordedByName: (actorDoc && actorDoc.name) || '',
          recordedVia: 'app_user', recordedAt: FieldValue.serverTimestamp(),
        }));
      } else if (col === 'technicians') {
        const ref = db.collection('staffDirectory').doc(id);
        if (!after) { ref.delete(); continue; }
        if (before && deepEqual(staffEntry(before), staffEntry(after))) continue;
        ref.set(staffEntry(after));
      }
    }
  }

  /* ===================================================================
     Storage stand-in
     =================================================================== */
  const files = new Map();   // path -> url (data URL, or an object URL for this tab only)
  function storageRef(path) {
    path = String(path || '').replace(/^\/+/, '');
    return {
      fullPath: path,
      name: path.split('/').pop(),
      bucket: 'demo',
      child: (p) => storageRef(path + '/' + p),
      put(blob) {
        files.set(path, URL.createObjectURL(blob));
        return thenable(Promise.resolve({ ref: storageRef(path), metadata: { fullPath: path }, totalBytes: blob.size || 0, bytesTransferred: blob.size || 0, state: 'success' }));
      },
      putString(str, format) {
        const url = format === 'data_url' ? str : 'data:text/plain;charset=utf-8,' + encodeURIComponent(str);
        files.set(path, url);
        saveState();
        return thenable(Promise.resolve({ ref: storageRef(path), metadata: { fullPath: path }, state: 'success' }));
      },
      getDownloadURL() {
        return files.has(path) ? Promise.resolve(files.get(path))
          : Promise.reject(fsError('storage/object-not-found', `No file at ${path} in the demo.`));
      },
      delete() { files.delete(path); saveState(); return Promise.resolve(); },
    };
  }
  // An UploadTask is a thenable with on()/cancel(); the app only awaits it.
  function thenable(p) {
    p.on = (evt, next, error, complete) => { p.then((s) => { if (complete) complete(s); }, error); return () => {}; };
    p.cancel = () => false; p.pause = () => false; p.resume = () => false;
    p.snapshot = { state: 'running' };
    return p;
  }
  const storage = { ref: storageRef, refFromURL: (u) => storageRef(u) };

  /* ===================================================================
     Auth stand-in
     =================================================================== */
  let users = {};               // role key -> { uid, email, displayName }
  let currentRoleKey = null;
  const authCallbacks = [];
  function makeUser(u) {
    return {
      uid: u.uid, email: u.email, displayName: u.displayName, emailVerified: true, isAnonymous: false,
      providerData: [], metadata: {},
      getIdToken: () => Promise.resolve('demo-token'),
      getIdTokenResult: () => Promise.resolve({ token: 'demo-token', claims: {} }),
      reauthenticateWithCredential: () => Promise.resolve({ user: auth.currentUser }),
      updatePassword: () => Promise.resolve(),
      updateEmail: () => Promise.resolve(),
      reload: () => Promise.resolve(),
    };
  }
  let currentUserObj = null;
  function fireAuth() { const u = currentUserObj; authCallbacks.slice().forEach((cb) => { try { cb(u); } catch (e) { console.error(e); } }); }
  const auth = {
    get currentUser() { return currentUserObj; },
    onAuthStateChanged(cb) {
      authCallbacks.push(cb);
      ready.then(() => cb(currentUserObj));
      return () => { const i = authCallbacks.indexOf(cb); if (i >= 0) authCallbacks.splice(i, 1); };
    },
    signInWithEmailAndPassword(email) {
      const key = Object.keys(users).find((k) => users[k].email.toLowerCase() === String(email).toLowerCase());
      if (!key) return Promise.reject(fsError('auth/invalid-credential', 'Use the demo role picker to sign in.'));
      signInAs(key);
      return Promise.resolve({ user: currentUserObj });
    },
    signOut() { currentUserObj = null; currentRoleKey = null; saveState(); fireAuth(); return Promise.resolve(); },
    sendPasswordResetEmail: () => Promise.resolve(),
    setPersistence: () => Promise.resolve(),
  };
  function signInAs(key) {
    if (!users[key]) return;
    if (currentUserObj) { currentUserObj = null; fireAuth(); }   // let the app detach the previous role's listeners
    currentRoleKey = key;
    currentUserObj = makeUser(users[key]);
    saveState();
    fireAuth();
    syncRoleSelect();
  }

  /* ===================================================================
     Cloud Functions, emulated (same checks and writes as functions/index.js)
     =================================================================== */
  function httpsError(code, message) { const e = new Error(message); e.code = 'functions/' + code; e.name = 'FirebaseError'; return e; }
  const getDoc = (path) => (store.has(path) ? clone(store.get(path)) : null);
  function me() {
    const u = auth.currentUser;
    if (!u) throw httpsError('unauthenticated', 'Sign in first.');
    const t = getDoc('technicians/' + u.uid);
    if (!t) throw httpsError('not-found', 'Profile not found.');
    return Object.assign({ uid: u.uid }, t);
  }
  function requireAdmin() {
    const m = me();
    if (m.role !== 'admin') throw httpsError('permission-denied', 'Only an administrator can do that.');
    return m;
  }
  function requireActive(t) { if (t.active === false) throw httpsError('permission-denied', 'This account has been deactivated.'); }
  function requireProfileComplete(t, action) {
    requireActive(t);
    if (!t.profileCompletedAt) {
      throw httpsError('failed-precondition', `Complete your profile (ID number, cell number, email and both photos) on this device before you can ${action}.`);
    }
  }
  const isValidEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s || ''));
  const str = (v) => String(v || '').trim();

  const TECH_NUMBER_RE = /^[A-Za-z0-9_-]{1,40}$/;
  const TECH_NUMBER_MSG = 'A technician number may only use letters, numbers, hyphens and underscores (no spaces, slashes or other symbols).';
  const LOGBOOK = { LATE_ENTRY_FLAG_DAYS: 2, MAX_BACKDATE_DAYS: 14, LATE_SIGNOFF_FLAG_DAYS: 7, BATCH_WINDOW_MINUTES: 10, BATCH_COUNT: 5, MAX_LINKED_RECORDS: 20, MIN_COMMENTS: 30 };
  const LOGBOOK_FIELDS = [
    ['task', 'Task or job', 10], ['equipment', 'Equipment or system worked on', 3], ['procedure', 'Procedure followed', 80],
    ['standardRef', 'Standard or clause referenced', 0], ['findings', 'Findings, faults or results', 20], ['learned', 'What I learned', 30],
  ];
  const SAST_OFFSET_MS = 2 * 60 * 60 * 1000;
  const sastDate = (ms) => new Date(ms + SAST_OFFSET_MS).toISOString().slice(0, 10);
  function dayNumber(isoDate) { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate || ''); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000 : NaN; }
  const daysBetween = (a, b) => dayNumber(b) - dayNumber(a);
  function readLogbookFields(src) { const out = {}; LOGBOOK_FIELDS.forEach(([k]) => { out[k] = String((src && src[k]) || '').trim().slice(0, 4000); }); return out; }
  function logbookContentProblem(fields) {
    for (const [k, label, min] of LOGBOOK_FIELDS) {
      const v = fields[k] || '';
      if (min > 0 && v.length < min) return `"${label}" needs at least ${min} characters, in your own words (it has ${v.length}).`;
    }
    return null;
  }
  function composeWorkPerformed(f) {
    return [['Task', f.task], ['Equipment/system', f.equipment], ['Procedure', f.procedure], ['Standard referenced', f.standardRef],
      ['Findings/results', f.findings], ['What I learned', f.learned]].filter(([, v]) => v).map(([l, v]) => `${l}: ${v}`).join('\n');
  }
  function linkedServiceRecords(entry) {
    const start = dayNumber(entry.date) * 86400000 - SAST_OFFSET_MS;
    const ids = [entry.technicianId, entry.traineeId].filter(Boolean);
    const events = [];
    for (const [path, e] of store) {
      if (!path.startsWith('serviceEvents/') || e.companyId !== entry.companyId || !ids.includes(e.recordedBy)) continue;
      const at = e.recordedAt instanceof Timestamp ? e.recordedAt.toMillis() : NaN;
      if (at >= start && at < start + 86400000) events.push(e);
    }
    return {
      count: events.length,
      records: events.slice(0, LOGBOOK.MAX_LINKED_RECORDS).map((e) => ({
        siteId: e.siteId || null, siteName: ((getDoc('sites/' + e.siteId) || {}).name) || '',
        equipmentId: e.equipmentId || null, type: e.type || '', serial: e.serial || '', location: e.location || '',
        kind: e.kind || '', recordedByName: e.recordedByName || '', at: new Date(e.recordedAt.toMillis()).toISOString(),
      })),
    };
  }
  const ua = () => (navigator.userAgent || 'unknown') + ' (demo)';

  const CALLABLES = {
    async emailSiteDocuments(data) {
      const m = requireAdmin();
      const siteId = str(data.siteId), to = str(data.to);
      const documents = Array.isArray(data.documents) ? data.documents : [];
      if (!siteId) throw httpsError('invalid-argument', 'Missing siteId.');
      if (!isValidEmail(to)) throw httpsError('invalid-argument', 'Invalid recipient address.');
      if (!documents.length) throw httpsError('invalid-argument', 'No documents to send.');
      const site = getDoc('sites/' + siteId);
      if (!site) throw httpsError('not-found', 'Site not found.');
      const kinds = documents.map((d) => String(d.kind || 'document'));
      const ref = await db.collection('emailLog').add({
        siteId, companyId: site.companyId || null, siteName: site.name || '', sentBy: m.uid, sentByName: m.name || '',
        recipients: [to], documents: kinds, provider: 'demo', providerMessageId: null, status: 'sent', error: null,
        sentAt: FieldValue.serverTimestamp(), sentAtMs: Date.now(),
      });
      notice('Demo: in the live app this email goes to ' + to + ' with the documents attached as PDFs. Nothing was sent.');
      return { status: 'sent', emailLogId: ref.id, providerMessageId: null };
    },

    async createTechnician(data) {
      const m = requireAdmin();
      const name = str(data.name), techNumber = str(data.techNumber), password = String(data.password || '');
      const role = ['technician', 'trainee', 'competent'].includes(data.role) ? data.role : 'technician';
      if (!name || !techNumber) throw httpsError('invalid-argument', 'Name and technician number are required.');
      if (!TECH_NUMBER_RE.test(techNumber)) throw httpsError('invalid-argument', TECH_NUMBER_MSG);
      if (password.length < 8) throw httpsError('invalid-argument', 'Set a password of at least 8 characters.');
      if (!data.consentConfirmed) throw httpsError('failed-precondition', 'Confirm the technician has been informed and consents before creating their account.');
      if (store.has('technicianLookup/' + techNumber)) throw httpsError('already-exists', 'That technician number is already in use.');
      const uid = autoId();
      const email = `tech${techNumber}@technicians.invalid`;
      const batch = db.batch();
      batch.set(db.collection('technicians').doc(uid), Object.assign({
        name, techNumber, email, role, saqcc: str(data.saqcc), phone: str(data.phone), active: true,
        canCalibrate: !!data.canCalibrate, canRunToolboxTalks: !!data.canRunToolboxTalks, companyId: m.companyId,
      }, role === 'trainee' && data.traineeRegisteredDate ? { traineeRegisteredDate: data.traineeRegisteredDate } : {}, {
        consentConfirmedBy: m.uid, consentConfirmedAt: FieldValue.serverTimestamp(), createdAt: FieldValue.serverTimestamp(),
      }));
      batch.set(db.collection('technicianLookup').doc(techNumber), { email, companyId: m.companyId });
      await batch.commit();
      return { uid };
    },

    async deactivateTechnician(data) {
      const m = requireAdmin();
      const targetId = str(data.id);
      if (!targetId) throw httpsError('invalid-argument', 'Missing technician id.');
      if (targetId === m.uid) throw httpsError('failed-precondition', "You can't deactivate your own account.");
      const t = getDoc('technicians/' + targetId);
      if (!t || t.companyId !== m.companyId) throw httpsError('not-found', 'Technician not found.');
      const sites = db.collection('sites').where('companyId', '==', m.companyId);
      const [techSites, cpSites] = await Promise.all([
        sites.where('assignedTo', 'array-contains', targetId).get(),
        sites.where('assignedCompetentPersons', 'array-contains', targetId).get(),
      ]);
      const batch = db.batch();
      batch.update(db.collection('technicians').doc(targetId), Object.assign({
        active: false, deactivatedAt: FieldValue.serverTimestamp(), deactivatedBy: m.uid,
      }, t.active === false ? {} : { sitesBeforeDeactivation: {
        assignedTo: techSites.docs.map((d) => d.id), assignedCompetentPersons: cpSites.docs.map((d) => d.id),
      } }));
      techSites.forEach((d) => batch.update(d.ref, { assignedTo: FieldValue.arrayRemove(targetId) }));
      cpSites.forEach((d) => batch.update(d.ref, { assignedCompetentPersons: FieldValue.arrayRemove(targetId) }));
      await batch.commit();
      return { deactivated: true };
    },

    async reactivateTechnician(data) {
      const m = requireAdmin();
      const targetId = str(data.id);
      if (!targetId) throw httpsError('invalid-argument', 'Missing technician id.');
      const t = getDoc('technicians/' + targetId);
      if (!t || t.companyId !== m.companyId) throw httpsError('not-found', 'Technician not found.');
      if (t.active !== false) return { reactivated: false };
      const saved = t.sitesBeforeDeactivation || {};
      const want = new Map();
      (saved.assignedTo || []).forEach((id) => want.set(id, { tech: true }));
      (saved.assignedCompetentPersons || []).forEach((id) => want.set(id, Object.assign(want.get(id) || {}, { competent: true })));
      const batch = db.batch();
      let restoredSites = 0;
      want.forEach((w, siteId) => {
        const s = getDoc('sites/' + siteId);
        if (!s || s.companyId !== m.companyId) return;
        const upd = {};
        if (w.tech) upd.assignedTo = FieldValue.arrayUnion(targetId);
        if (w.competent) upd.assignedCompetentPersons = FieldValue.arrayUnion(targetId);
        batch.update(db.collection('sites').doc(siteId), upd);
        restoredSites++;
      });
      batch.update(db.collection('technicians').doc(targetId), { active: true, sitesBeforeDeactivation: FieldValue.delete() });
      await batch.commit();
      return { reactivated: true, restoredSites };
    },

    async setStaffPassword(data) {
      const m = requireAdmin();
      if (!str(data.id)) throw httpsError('invalid-argument', 'Missing account id.');
      if (String(data.password || '').length < 8) throw httpsError('invalid-argument', 'Set a password of at least 8 characters.');
      const t = getDoc('technicians/' + str(data.id));
      if (!t || t.companyId !== m.companyId || t.role === 'admin') throw httpsError('not-found', 'Account not found.');
      return { updated: true };
    },

    async qualifyTrainee(data) {
      const m = requireAdmin();
      const targetId = str(data.id), newNumber = str(data.techNumber);
      if (!targetId) throw httpsError('invalid-argument', 'Missing trainee id.');
      if (!newNumber) throw httpsError('invalid-argument', 'Enter a technician number.');
      const t = getDoc('technicians/' + targetId);
      if (!t || t.companyId !== m.companyId || t.role !== 'trainee') throw httpsError('not-found', 'Trainee not found.');
      if (newNumber !== t.techNumber && !TECH_NUMBER_RE.test(newNumber)) throw httpsError('invalid-argument', TECH_NUMBER_MSG);
      if (newNumber !== t.techNumber && store.has('technicianLookup/' + newNumber)) throw httpsError('already-exists', 'That technician number is already in use.');
      const batch = db.batch();
      batch.update(db.collection('technicians').doc(targetId), { role: 'technician', techNumber: newNumber });
      batch.set(db.collection('technicianLookup').doc(newNumber), { email: t.email, companyId: m.companyId });
      if (t.techNumber && t.techNumber !== newNumber) batch.delete(db.collection('technicianLookup').doc(t.techNumber));
      batch.set(db.collection('traineeAssignments').doc(targetId), { status: 'completed', completedAt: FieldValue.serverTimestamp(), completedBy: m.uid }, { merge: true });
      await batch.commit();
      return { qualified: true };
    },

    async inviteAdmin(data) {
      const m = requireAdmin();
      const name = str(data.name), email = str(data.email);
      if (!name) throw httpsError('invalid-argument', 'Name is required.');
      if (!isValidEmail(email)) throw httpsError('invalid-argument', 'A valid email is required.');
      const uid = autoId();
      await db.collection('technicians').doc(uid).set({
        name, email, role: 'admin', companyId: m.companyId, active: true, canCalibrate: false, createdAt: FieldValue.serverTimestamp(),
      });
      notice('Demo: in the live app ' + email + ' gets an email with a link to set their password. Nothing was sent.');
      return { uid, emailWarning: null };
    },

    async addWorkshop(data) {
      const m = requireAdmin();
      const name = str(data.name);
      if (!name) throw httpsError('invalid-argument', 'Give the workshop a name.');
      const ref = db.collection('branches').doc();
      await ref.set({
        companyId: m.companyId, name, address: str(data.address), phone: str(data.phone), markPermitNo: str(data.markPermitNo),
        markPermitIssueDate: String(data.markPermitIssueDate || ''), markPermitExpiryDate: String(data.markPermitExpiryDate || ''),
        notes: str(data.notes), markPermitFileURL: '', active: true,
        createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
      });
      return { id: ref.id };
    },

    async completeMyProfile(data) {
      const t = me();
      requireActive(t);
      const isTrainee = t.role === 'trainee', isCompetent = t.role === 'competent';
      const f = {
        idNumber: str(data.idNumber), cellNumber: str(data.cellNumber), contactEmail: str(data.contactEmail),
        profilePhotoURL: str(data.profilePhotoURL), saqccCardPhotoURL: str(data.saqccCardPhotoURL),
        trainingCertificateDate: str(data.trainingCertificateDate), trainingCertificatePhotoURL: str(data.trainingCertificatePhotoURL),
        appointmentLetterPhotoURL: str(data.appointmentLetterPhotoURL), deviceId: str(data.deviceId),
      };
      if (!f.idNumber || !f.cellNumber || !f.contactEmail || !f.profilePhotoURL) throw httpsError('invalid-argument', 'ID number, cell number, email and a profile photo are required.');
      if (isTrainee) { if (!f.trainingCertificateDate || !f.trainingCertificatePhotoURL) throw httpsError('invalid-argument', 'Your training certificate date and photo are required.'); }
      else if (isCompetent) { if (!f.appointmentLetterPhotoURL) throw httpsError('invalid-argument', 'A photo of your appointment letter is required.'); }
      else if (!f.saqccCardPhotoURL) throw httpsError('invalid-argument', 'A photo of your SAQCC registration card is required.');
      if (!isValidEmail(f.contactEmail)) throw httpsError('invalid-argument', 'Enter a valid email address.');
      if (!f.deviceId) throw httpsError('invalid-argument', 'Missing device id — reload the app and try again.');
      const update = Object.assign({
        idNumber: f.idNumber, cellNumber: f.cellNumber, contactEmail: f.contactEmail, profilePhotoURL: f.profilePhotoURL,
        trustedDeviceId: f.deviceId, profileCompletedAt: FieldValue.serverTimestamp(), profileCompletedIp: IP, profileCompletedUserAgent: ua(),
      }, isTrainee ? { trainingCertificateDate: f.trainingCertificateDate, trainingCertificatePhotoURL: f.trainingCertificatePhotoURL }
        : isCompetent ? { appointmentLetterPhotoURL: f.appointmentLetterPhotoURL } : { saqccCardPhotoURL: f.saqccCardPhotoURL });
      if (t.profileCompletedAt) {
        update.deviceHistory = FieldValue.arrayUnion({
          trustedDeviceId: t.trustedDeviceId || null, profileCompletedAt: t.profileCompletedAt,
          profileCompletedIp: t.profileCompletedIp || null, replacedAt: Date.now(),
        });
      }
      await db.collection('technicians').doc(t.uid).update(update);
      return { completed: true };
    },

    async createLogbookEntry(data) {
      const t = me();
      requireProfileComplete(t, 'log an entry');
      if (t.role !== 'trainee') throw httpsError('permission-denied', 'Only a trainee can log a logbook entry.');
      const date = str(data.date), technicianId = str(data.technicianId), deviceId = str(data.deviceId);
      const fields = readLogbookFields(data);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw httpsError('invalid-argument', 'Pick a date.');
      const problem = logbookContentProblem(fields);
      if (problem) throw httpsError('invalid-argument', problem);
      if (!technicianId) throw httpsError('invalid-argument', 'Choose the technician who witnessed this.');
      if (!deviceId) throw httpsError('invalid-argument', 'Missing device id — reload the app and try again.');
      const today = sastDate(Date.now());
      const lateDays = daysBetween(date, today);
      if (lateDays < 0) throw httpsError('invalid-argument', 'That date is in the future. Log an entry on or after the day the work was done.');
      if (lateDays > LOGBOOK.MAX_BACKDATE_DAYS) {
        throw httpsError('invalid-argument', `That date is ${lateDays} days ago. Entries can't be logged more than ${LOGBOOK.MAX_BACKDATE_DAYS} days after the work — record it in your handwritten logbook and speak to your supervisor.`);
      }
      const w = getDoc('technicians/' + technicianId);
      if (!w || w.role !== 'technician' || w.companyId !== t.companyId) throw httpsError('invalid-argument', 'Choose a registered technician from your own company.');
      const ref = db.collection('logbookEntries').doc();
      await ref.set(Object.assign({
        traineeId: t.uid, traineeName: t.name || '', traineeNumber: t.techNumber || '',
        date, trainingType: data.trainingType === 'workshop' ? 'workshop' : 'on-the-job', siteClient: str(data.siteClient),
        workPerformed: composeWorkPerformed(fields),
      }, fields, {
        paperPages: [], evidence: [], createdDate: today, lateDays, lateEntry: lateDays > LOGBOOK.LATE_ENTRY_FLAG_DAYS,
        technicianId, technicianName: w.name || '', technicianSaqcc: w.saqcc || '', status: 'draft', companyId: t.companyId,
        createdAt: FieldValue.serverTimestamp(), createdBy: t.uid, updatedAt: FieldValue.serverTimestamp(),
        createdIp: IP, createdDeviceId: deviceId, createdUserAgent: ua(),
      }));
      return { id: ref.id };
    },

    async signLogbookEntry(data) {
      const t = me();
      requireProfileComplete(t, 'sign off a logbook entry');
      const entryId = str(data.id), comments = str(data.comments), deviceId = str(data.deviceId);
      if (!entryId) throw httpsError('invalid-argument', 'Missing entry id.');
      if (!deviceId) throw httpsError('invalid-argument', 'Missing device id — reload the app and try again.');
      const entry = getDoc('logbookEntries/' + entryId);
      if (!entry) throw httpsError('not-found', 'Entry not found.');
      if (entry.technicianId !== t.uid) throw httpsError('permission-denied', 'You are not the named witness for this entry.');
      if (entry.status !== 'draft') throw httpsError('failed-precondition', 'This entry has already been signed.');
      const problem = logbookContentProblem(readLogbookFields(entry));
      if (problem) throw httpsError('failed-precondition', `The trainee needs to complete this entry before it can be signed. ${problem}`);
      if (!Array.isArray(entry.paperPages) || !entry.paperPages.length) {
        throw httpsError('failed-precondition', "The trainee hasn't attached a photo of their handwritten logbook page for this day yet. Ask them to add it, then sign.");
      }
      if (comments.length < LOGBOOK.MIN_COMMENTS) {
        throw httpsError('invalid-argument', `Add your own comments on the trainee's work (at least ${LOGBOOK.MIN_COMMENTS} characters): what they did well, what to improve, any safety points.`);
      }
      const nowMs = Date.now();
      const signDelayDays = daysBetween(entry.date, sastDate(nowMs));
      const windowStart = nowMs - LOGBOOK.BATCH_WINDOW_MINUTES * 60000;
      const recentSnap = await db.collection('logbookEntries').where('technicianId', '==', t.uid).where('status', '==', 'signed').get();
      const recent = recentSnap.docs.filter((d) => { const s = d.data().signedAt; return s && s.toMillis && s.toMillis() >= windowStart; });
      const batchCount = recent.length + 1;
      const batchSigned = batchCount >= LOGBOOK.BATCH_COUNT;
      const linked = linkedServiceRecords(entry);
      const batch = db.batch();
      if (batchSigned) recent.forEach((d) => batch.update(d.ref, { batchSigned: true, batchCount }));
      batch.update(db.collection('logbookEntries').doc(entryId), {
        signDelayDays, lateSignoff: signDelayDays > LOGBOOK.LATE_SIGNOFF_FLAG_DAYS, batchSigned, batchCount,
        linkedRecords: linked.records, linkedRecordCount: linked.count, technicianComments: comments,
        technicianName: t.name || '', technicianSaqcc: t.saqcc || '', status: 'signed',
        signedAt: FieldValue.serverTimestamp(), signedBy: t.uid, updatedAt: FieldValue.serverTimestamp(),
        signedIp: IP, signedDeviceId: deviceId, signedUserAgent: ua(),
      });
      await batch.commit();
      return { signed: true, batchSigned, lateSignoff: signDelayDays > LOGBOOK.LATE_SIGNOFF_FLAG_DAYS };
    },

    async saveMonthlyCheck(data) {
      const t = me();
      requireProfileComplete(t, 'save a monthly check');
      const siteId = str(data.siteId), month = str(data.month), deviceId = str(data.deviceId);
      if (!siteId) throw httpsError('invalid-argument', 'Missing site.');
      if (!/^\d{4}-\d{2}$/.test(month)) throw httpsError('invalid-argument', 'Pick a month.');
      if (!deviceId) throw httpsError('invalid-argument', 'Missing device id — reload the app and try again.');
      const site = getDoc('sites/' + siteId);
      if (!site || site.companyId !== t.companyId) throw httpsError('not-found', 'Site not found.');
      if (!(site.assignedCompetentPersons || []).includes(t.uid)) throw httpsError('permission-denied', 'You are not assigned to this site.');
      const payload = {
        siteId, companyId: t.companyId, month, checkedByName: str(data.checkedByName), checkedBy: t.uid, recordedByName: t.name || '',
        results: isPlain(data.results) ? data.results : {}, faultNotes: isPlain(data.faultNotes) ? data.faultNotes : {}, notes: str(data.notes),
        updatedAt: FieldValue.serverTimestamp(), savedIp: IP, savedDeviceId: deviceId, savedUserAgent: ua(),
      };
      await db.collection('monthlyChecks').doc(`${siteId}_${month}`).set(payload, { mergeFields: Object.keys(payload) });
      return { saved: true };
    },

    async signToolboxTalk(data) {
      const t = me();
      requireProfileComplete(t, 'sign a toolbox talk');
      const talkId = str(data.talkId), deviceId = str(data.deviceId);
      if (!talkId) throw httpsError('invalid-argument', 'Missing talk id.');
      if (!deviceId) throw httpsError('invalid-argument', 'Missing device id — reload the app and try again.');
      const talk = getDoc('toolboxTalks/' + talkId);
      if (!talk || talk.companyId !== t.companyId) throw httpsError('not-found', 'Talk not found.');
      if (t.role !== 'admin' && !(talk.invitedIds || []).includes(t.uid)) throw httpsError('permission-denied', 'You are not invited to this talk.');
      const path = `toolboxTalks/${talkId}/attendees/${t.uid}`;
      if (store.has(path)) return { signed: true, alreadySigned: true };
      await db.doc(path).set({
        companyId: t.companyId, name: t.name || '', role: t.role || '', mandatoryTopicId: talk.mandatoryTopicId || null,
        signedAt: FieldValue.serverTimestamp(), signedIp: IP, signedDeviceId: deviceId, signedUserAgent: ua(),
      });
      return { signed: true, alreadySigned: false };
    },
  };
  const functionsApi = {
    httpsCallable(name) {
      return async (data) => {
        await new Promise((r) => setTimeout(r, 350));   // feels like a server round trip
        const fn = CALLABLES[name];
        if (!fn) throw httpsError('unimplemented', 'That action isn\'t available in the demo.');
        return { data: await fn(data || {}) };
      };
    },
    useEmulator() {},
  };

  /* ===================================================================
     window.firebase replacement
     =================================================================== */
  const app = { name: '[DEFAULT]', options: { projectId: 'vigil-fire-demo' } };
  const fb = {
    apps: [app],
    initializeApp: () => app,
    app: () => app,
    auth: () => auth,
    firestore: () => db,
    storage: () => storage,
    functions: () => functionsApi,
    __demo: true,
  };
  fb.auth.EmailAuthProvider = { credential: (email, password) => ({ providerId: 'password', email, password }) };
  fb.auth.Auth = { Persistence: { LOCAL: 'local', SESSION: 'session', NONE: 'none' } };
  fb.firestore.FieldValue = FieldValue;
  fb.firestore.Timestamp = Timestamp;
  fb.firestore.FieldPath = { documentId: () => ({ _documentId: true }) };
  window.firebase = fb;

  /* ===================================================================
     State: kept per browser tab, so a reload keeps the walk-through but a
     new tab (or Reset) starts fresh
     =================================================================== */
  function enc(v) {
    if (v instanceof Timestamp) return { __ts: [v.seconds, v.nanoseconds] };
    if (Array.isArray(v)) return v.map(enc);
    if (isPlain(v)) { const o = {}; for (const k of Object.keys(v)) o[k] = enc(v[k]); return o; }
    return v;
  }
  function dec(v) {
    if (Array.isArray(v)) return v.map(dec);
    if (isPlain(v)) {
      if (Array.isArray(v.__ts) && Object.keys(v).length === 1) return new Timestamp(v.__ts[0], v.__ts[1]);
      const o = {}; for (const k of Object.keys(v)) o[k] = dec(v[k]); return o;
    }
    return v;
  }
  const today = () => new Date().toISOString().slice(0, 10);
  let saveTimer = null;
  function saveState() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        const keptFiles = [...files].filter(([, u]) => typeof u === 'string' && u.startsWith('data:'));
        sessionStorage.setItem(STATE_KEY, JSON.stringify({
          v: STATE_VERSION, builtOn: today(), role: currentRoleKey, users,
          docs: [...store].map(([p, d]) => [p, enc(d)]), files: keptFiles,
        }));
      } catch (e) { /* storage full or blocked — the demo still works, it just won't survive a reload */ }
    }, 250);
  }
  function restoreState() {
    try {
      const raw = sessionStorage.getItem(STATE_KEY);
      if (!raw) return false;
      const s = JSON.parse(raw);
      if (s.v !== STATE_VERSION || s.builtOn !== today()) return false;   // rebuilt daily so relative dates stay right
      s.docs.forEach(([p, d]) => store.set(p, dec(d)));
      (s.files || []).forEach(([p, u]) => files.set(p, u));
      users = s.users || {};
      currentRoleKey = s.role || null;
      return true;
    } catch (e) { return false; }
  }
  function resetDemo() {
    try { sessionStorage.removeItem(STATE_KEY); } catch (e) {}
    location.replace(location.pathname + '?demo');
  }

  /* ===================================================================
     Sample images (inline SVG, so the demo needs no network)
     =================================================================== */
  const svgUrl = (svg) => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function avatar(name, bg) {
    const initials = name.split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
    return svgUrl(`<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240" viewBox="0 0 240 240"><rect width="240" height="240" fill="${bg}"/><circle cx="120" cy="96" r="44" fill="#fff" fill-opacity="0.22"/><path d="M40 240c8-52 42-80 80-80s72 28 80 80z" fill="#fff" fill-opacity="0.22"/><text x="120" y="108" font-family="Segoe UI,Arial,sans-serif" font-size="44" font-weight="700" fill="#fff" text-anchor="middle">${esc(initials)}</text></svg>`);
  }
  function documentImage(title, lines, accent) {
    const rows = lines.map((l, i) => `<text x="40" y="${150 + i * 34}" font-family="Segoe UI,Arial,sans-serif" font-size="20" fill="#3F454C">${esc(l)}</text>`).join('');
    return svgUrl(`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="420" viewBox="0 0 640 420"><rect width="640" height="420" rx="14" fill="#fff" stroke="#D5D9DE" stroke-width="2"/><rect width="640" height="78" rx="14" fill="${accent}"/><rect y="64" width="640" height="14" fill="${accent}"/><text x="40" y="50" font-family="Segoe UI,Arial,sans-serif" font-size="26" font-weight="700" fill="#fff">${esc(title)}</text>${rows}<text x="600" y="396" font-family="Segoe UI,Arial,sans-serif" font-size="14" fill="#63696F" text-anchor="end">SAMPLE — demo data</text></svg>`);
  }
  function handwrittenPage(lines) {
    const ruled = Array.from({ length: 16 }, (_, i) => `<line x1="30" x2="570" y1="${120 + i * 40}" y2="${120 + i * 40}" stroke="#BFD3E6" stroke-width="1.5"/>`).join('');
    const text = lines.map((l, i) => `<text x="44" y="${112 + i * 40}" font-family="Segoe Print,Bradley Hand,Comic Sans MS,cursive" font-size="21" fill="#1F3A8A">${esc(l)}</text>`).join('');
    return svgUrl(`<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800" viewBox="0 0 600 800"><rect width="600" height="800" fill="#FFFDF5"/><line x1="80" x2="80" y1="0" y2="800" stroke="#F2A7A7" stroke-width="2"/>${ruled}<text x="44" y="64" font-family="Segoe UI,Arial,sans-serif" font-size="16" font-weight="700" fill="#63696F">SAQCC Fire trainee logbook — daily record</text>${text}</svg>`);
  }
  const DEMO_LOGO = svgUrl('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400" viewBox="0 0 24 24"><rect width="24" height="24" rx="5" fill="#C8102E"/><g transform="translate(3.6 3.6) scale(0.7)" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/></g></svg>');

  /* ===================================================================
     Build the sample company
     =================================================================== */
  async function buildFresh() {
    store.clear(); files.clear();
    const uids = { admin: 'demo-admin', technician: 'demo-tech', trainee: 'demo-trainee', competent: 'demo-cp' };
    users = {};
    const r = await D.buildDemoTenant({
      db,
      ts: (d) => Timestamp.fromDate(d),
      createAccount: async ({ key, email, displayName }) => { users[key] = { uid: uids[key], email, displayName }; return uids[key]; },
      contactEmail: 'facilities@example.com',
      logo: DEMO_LOGO,
    });

    // Complete everyone's self-service profile, so every sign-off works
    // straight away (the live seed leaves these for the user to fill in).
    const daysAgoTs = (n) => Timestamp.fromMillis(Date.now() - n * 86400000);
    const profile = (uid, name, colour, extra, completedDaysAgo) => db.collection('technicians').doc(uid).update(Object.assign({
      idNumber: '8001015009087', cellNumber: (store.get('technicians/' + uid) || {}).phone || '082 555 0100',
      contactEmail: name.toLowerCase().replace(/[^a-z]+/g, '.') + '@demo.vigilfire.invalid',
      profilePhotoURL: avatar(name, colour), trustedDeviceId: 'demo-device-' + uid.slice(5),
      profileCompletedAt: daysAgoTs(completedDaysAgo), profileCompletedIp: '102.65.10.55', profileCompletedUserAgent: 'Mozilla/5.0 (demo)',
    }, extra));
    await profile(r.techUid, D.TECH_NAME, '#1C7A46', {
      saqccCardPhotoURL: documentImage('SAQCC Fire — registration card', [D.TECH_NAME, 'Registration no. ' + D.TECH_SAQCC, 'Category: Portable fire extinguishers', 'Valid until ' + new Date(Date.now() + 210 * 86400000).toISOString().slice(0, 10)], '#1A1D21'),
    }, 300);
    await profile(r.traineeUid, D.TRAINEE_NAME, '#6B4FBB', {
      trainingCertificateDate: new Date(Date.now() - 125 * 86400000).toISOString().slice(0, 10),
      trainingCertificatePhotoURL: documentImage('Certificate of training', [D.TRAINEE_NAME, 'Fire extinguisher maintenance — theory', 'Accredited training provider (sample)', 'Issued ' + new Date(Date.now() - 125 * 86400000).toISOString().slice(0, 10)], '#C8102E'),
    }, 118);
    await profile(r.competentUid, D.COMPETENT_NAME, '#A85D00', {
      appointmentLetterPhotoURL: documentImage('Letter of appointment', [D.COMPETENT_NAME, 'Appointed as the responsible person for', 'monthly fire equipment checks', 'under SANS 10105-1 — Riverside Office Park'], '#3F454C'),
    }, 260);

    // The trainee's draft entry is completed in the structured format, with a
    // photo of the handwritten page, so the technician can sign it live.
    if (r.draftEntryId) {
      const f = {
        task: 'Final inspection and labelling of maintained extinguishers',
        equipment: '9kg DCP and 5kg CO2 extinguishers',
        procedure: 'Checked the gauge and seal on each DCP unit, weighed the CO2 unit against its stamped mass, confirmed the pressure-test date, then fitted a new maintenance label and recorded the details.',
        standardRef: 'SANS 1475-1 clause 6',
        findings: 'All units passed. One CO2 horn was loose and was tightened before labelling.',
        learned: 'How to read the stamped tare mass on a CO2 cylinder and why the label must match the register.',
      };
      await db.collection('logbookEntries').doc(r.draftEntryId).update(Object.assign({}, f, {
        workPerformed: composeWorkPerformed(f),
        paperPages: [{ url: handwrittenPage(['Final inspection + labelling, Blue Harbour', '9kg DCP — gauge OK, seal OK', '5kg CO2 — weighed vs tare, OK', 'CO2 horn loose — tightened', 'New labels fitted on all units', 'Learned: reading the stamped tare mass']), path: 'demo/logbook-page-1.svg' }],
        evidence: [],
      }));
    }
    triggersOn = false;
    // staffDirectory is normally kept in step by a Cloud Function trigger.
    for (const [p, t] of [...store]) {
      if (p.startsWith('technicians/') && p.split('/').length === 2) store.set('staffDirectory/' + p.split('/')[1], staffEntry(t));
    }
  }

  /* ===================================================================
     Demo chrome: role picker, demo bar, notices
     =================================================================== */
  const css = `
    #authScreen .card > *:not(.vf-demo-picker){display:none !important;}
    #authScreen .card.vf-demo-card{max-width:440px;}
    .vf-demo-picker h1{margin-top:2px;}
    .vf-demo-picker .vf-lead{text-align:center; color:var(--grey); font-size:0.88rem; margin:0 0 18px;}
    .vf-roles{display:flex; flex-direction:column; gap:10px;}
    .vf-role{display:flex; align-items:center; gap:12px; width:100%; text-align:left; background:var(--surface); border:1px solid var(--line-strong);
      border-radius:var(--radius); padding:12px 14px; cursor:pointer; font:inherit; color:var(--ink);}
    .vf-role:hover{border-color:var(--red);}
    .vf-role:focus-visible{outline:none; box-shadow:var(--focus); border-color:var(--red);}
    .vf-role .vf-ico{width:38px; height:38px; border-radius:9px; background:var(--paper-dim); color:var(--red); display:flex; align-items:center; justify-content:center; flex-shrink:0;}
    .vf-role .vf-ico svg{width:20px; height:20px;}
    .vf-role b{display:block; font-size:0.95rem;}
    .vf-role span.vf-b{display:block; font-size:0.8rem; color:var(--grey); line-height:1.35;}
    .vf-role .vf-go{margin-left:auto; color:var(--grey); flex-shrink:0;}
    .vf-foot{text-align:center; color:var(--grey); font-size:0.76rem; margin-top:16px; line-height:1.45;}
    .vf-demo-bar{background:#2A2E33; color:#E6E8EB; font-size:0.78rem; padding:7px 16px; display:flex; align-items:center; gap:10px; flex-wrap:wrap;}
    .vf-demo-tag{background:var(--red); color:#fff; font-weight:700; font-size:0.62rem; letter-spacing:0.08em; text-transform:uppercase; padding:3px 7px; border-radius:4px;}
    .vf-demo-note{color:#AEB4BA; flex:1 1 180px; min-width:0;}
    .vf-demo-bar label{display:flex; align-items:center; gap:6px; color:#AEB4BA; margin:0; white-space:nowrap;
      text-transform:none; letter-spacing:0; font-weight:400; font-size:0.78rem;}
    #logoutBtn{display:none !important;}   /* the demo bar switches roles instead */
    .vf-demo-bar select{background:#1A1D21; color:#fff; border:1px solid rgba(255,255,255,0.28); border-radius:6px; padding:4px 6px; font:inherit; font-size:0.78rem;}
    .vf-demo-bar button{background:none; border:1px solid rgba(255,255,255,0.28); color:#fff; border-radius:6px; padding:4px 10px; font:inherit; font-size:0.74rem; font-weight:600; cursor:pointer;}
    .vf-demo-bar select:focus-visible, .vf-demo-bar button:focus-visible{outline:none; box-shadow:var(--focus);}
    @media (max-width:520px){ .vf-demo-note, .vf-as-text{display:none;} .vf-demo-bar{justify-content:space-between;} .vf-demo-bar label{flex:1; justify-content:flex-end;} }
    .vf-notice{position:fixed; left:50%; bottom:96px; transform:translateX(-50%); z-index:1000; max-width:min(92vw,460px); background:#1A1D21; color:#fff;
      border-left:4px solid var(--red); border-radius:8px; padding:11px 14px; font-size:0.84rem; line-height:1.4; box-shadow:0 8px 28px rgba(0,0,0,0.3); display:none;}
    .vf-notice.show{display:block;}
  `;
  const styleEl = document.createElement('style');
  styleEl.textContent = css;
  document.head.appendChild(styleEl);

  const ICONS = {
    admin: '<path d="M6 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18Z"/><path d="M6 12H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2"/><path d="M18 9h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2"/><path d="M10 6h4M10 10h4M10 14h4M10 18h4"/>',
    technician: '<path d="M15 6.5V3a1 1 0 0 0-1-1h-2a1 1 0 0 0-1 1v3.5"/><path d="M18 3h-3"/><path d="M11 3a6 6 0 0 0-6 6v11"/><path d="M5 13h4"/><path d="M9 18h8"/><path d="M17 10a4 4 0 0 0-8 0v10a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2Z"/>',
    trainee: '<path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/>',
    competent: '<path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>',
  };
  const svgIcon = (p) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${p}</svg>`;

  let noticeTimer = null;
  function notice(msg) {
    const el = document.getElementById('vfDemoNotice');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => el.classList.remove('show'), 6500);
  }
  function syncRoleSelect() {
    const sel = document.getElementById('vfDemoRole');
    if (sel && currentRoleKey) sel.value = currentRoleKey;
  }

  function buildChrome() {
    // Role picker, in place of the sign-in form.
    const card = document.querySelector('#authScreen .card');
    if (card) {
      card.classList.add('vf-demo-card');
      const picker = document.createElement('div');
      picker.className = 'vf-demo-picker';
      picker.innerHTML = `
        <div class="logo">${svgIcon('<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>')}</div>
        <h1>Vigil Fire</h1>
        <p class="vf-lead">Interactive demo — choose who to explore the app as.</p>
        <div class="vf-roles">${ROLES.map((r) => `
          <button type="button" class="vf-role" data-role="${r.key}">
            <span class="vf-ico">${svgIcon(ICONS[r.key])}</span>
            <span><b>${r.label}</b><span class="vf-b">${r.blurb}</span></span>
            <span class="vf-go">${svgIcon('<polyline points="9 18 15 12 9 6"/>')}</span>
          </button>`).join('')}
        </div>
        <p class="vf-foot">Sample company: <strong>Vigil Fire Demo (Pty) Ltd</strong>. Everything here is sample data — nothing is sent, and changes reset when you close this tab. Switch roles any time from the bar at the top.</p>`;
      picker.querySelectorAll('.vf-role').forEach((b) => b.addEventListener('click', () => signInAs(b.dataset.role)));
      card.appendChild(picker);
    }

    // Demo bar above the app header.
    const shell = document.getElementById('appShell');
    if (shell) {
      const bar = document.createElement('div');
      bar.className = 'vf-demo-bar';
      bar.setAttribute('role', 'region');
      bar.setAttribute('aria-label', 'Demo controls');
      bar.innerHTML = `
        <span class="vf-demo-tag">Demo</span>
        <span class="vf-demo-note">Sample data — nothing is sent or saved to a real account.</span>
        <label for="vfDemoRole"><span class="vf-as-text">Viewing as</span>
          <select aria-label="Viewing as" id="vfDemoRole">${ROLES.map((r) => `<option value="${r.key}">${r.label}</option>`).join('')}</select>
        </label>
        <button type="button" id="vfDemoReset" title="Start the demo again from its original sample data">Reset</button>`;
      shell.insertBefore(bar, shell.firstChild);
      bar.querySelector('#vfDemoRole').addEventListener('change', (e) => signInAs(e.target.value));
      bar.querySelector('#vfDemoReset').addEventListener('click', () => {
        if (confirm('Reset the demo? Anything added or changed in this tab goes back to the original sample data.')) resetDemo();
      });
    }
    const n = document.createElement('div');
    n.id = 'vfDemoNotice';
    n.className = 'vf-notice';
    n.setAttribute('role', 'status');
    document.body.appendChild(n);
    document.title = 'Vigil Fire — Demo';
    syncRoleSelect();
  }

  /* ===================================================================
     Boot
     =================================================================== */
  const domReady = new Promise((r) => (document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', r, { once: true }) : r()));
  const ready = (async () => {
    if (!restoreState()) {
      try { sessionStorage.removeItem(STATE_KEY); } catch (e) {}
      await buildFresh();
      currentRoleKey = null;
    }
    triggersOn = true;
    // ?demo=technician (etc.) opens straight into that role — handy for links.
    const asked = new URLSearchParams(location.search).get('demo');
    const alias = { tech: 'technician', cp: 'competent', competentperson: 'competent', administrator: 'admin' };
    const want = alias[String(asked || '').toLowerCase()] || String(asked || '').toLowerCase();
    if (users[want] && !currentRoleKey) currentRoleKey = want;
    if (currentRoleKey && users[currentRoleKey]) currentUserObj = makeUser(users[currentRoleKey]);
    await domReady;
    buildChrome();
    saveState();
  })();
  ready.catch((e) => console.error('[demo] could not start', e));
  window.__vfDemo = { reset: resetDemo, signInAs, store };
})();
