// =====================================================================
// JELLIIBEAN Dealer Portal (Dec 24, 2026) — ADD-ON.
// Corporate/Watermelon dealers do NOT get a barcode/QR. A dealer
// self-registers at dealer.html (Register button) -> account is
// created STATUS=Pending and CANNOT log in until Legend approves it
// in Admin (Pending -> Active, approval email sent automatically).
// INTERNAL OFFER (Dec 24, 2026 — DO NOT PUBLISH cap/price): first
// 200 approved dealerships get Dealer CRM free for 12 months from
// APPROVAL (pending time never burns it), then $9.99/month including
// inventory tools if they choose to continue. Dealer 201+ starts at
// $9.99/month. Public copy says only "free first year" and that paid
// details are emailed before billing. No card, no auto-charge.
// Public listings/leads/Watermelon integration stay separate unless
// a signed agreement expressly includes them.
// Legend can also create an account in Admin directly. Either way
// the dealer logs in at dealer.html with
// email + password and sees ONLY the lead queue Legend assigned to
// that dealer account: customer Sell/Buy/Trade-In leads, car referral
// leads, and finance pre-qual leads, in one queue.
//
// Queue is sorted HOT -> WARM -> COLD by a transparent heat score:
// recency (newer = hotter) + intent (finance/referral/trade, trade-in,
// down payment/budget, message) + appointment/status progress.
// Closed leads (Sold/Bought/Dead/Fee paid) sink to the bottom as
// "Closed". Labels + filters in dealer.html; score/reasons returned
// with each lead so the sort is explainable, never a black box.
//
// SECURITY: passwords stored ONLY as salted, iterated SHA-256 hash
// (PASSWORD HASH + PASSWORD SALT in Airtable — never plain text, never
// returned by any action). Login errors are generic (never reveal
// whether an email exists). Sessions are random UUID tokens in Script
// Cache (12h), dealer record id server-side only. Every queue read /
// status update re-checks ASSIGNED DEALER ID against the session
// dealer — a dealer can never see or touch another dealer's leads by
// guessing ids. Admin actions require ADMIN_TOKEN (customerAdminOk_).
// Login attempts are throttled per email. No SSN/DOB/bank anywhere;
// finance leads stay pre-qual only.
//
// Standalone CRM (dashboard/pipeline/tasks/appointments/inventory/
// reports/team roles) lives in DealerCrm.gs; this file keeps auth +
// queue. Dealer account login = Owner; team users have own logins.
// Dispatch lines to add in Code.gs dispatchApi, before "Unknown action":
//   if (action === 'dealerRegister') return dealerRegister(api);
//   if (action === 'dealerLogin') return dealerLogin(api);
//   if (action === 'dealerQueue') return dealerQueue(api);
//   if (action === 'dealerLeadUpdate') return dealerLeadUpdate(api);
//   if (action === 'dealerChangePassword') return dealerChangePassword(api);
//   if (action === 'dealerLogout') return dealerLogout(api);
//   if (action === 'dealerRequestReset') return dealerRequestReset(api);
//   if (action === 'dealerResetPassword') return dealerResetPassword(api);
//   if (action === 'dealerAccountsList') return dealerAccountsList(api);
//   if (action === 'dealerAccountCreate') return dealerAccountCreate(api);
//   if (action === 'dealerAccountUpdate') return dealerAccountUpdate(api);
//   if (action === 'dealerAssignLead') return dealerAssignLead(api);
//
// Airtable (JelliiBean CRM base):
// NEW table "DEALER ACCOUNTS": DEALER NAME (primary text), EMAIL,
// CONTACT NAME, PHONE, ADDRESS, CITY, STATE, ZIP, PASSWORD HASH
// (long text), PASSWORD SALT, STATUS [Active,Pending,Disabled],
// PLAN, FOUNDER DEALER NUMBER [number], APPROVED AT [datetime],
// FREE YEAR STARTS AT [datetime], FREE YEAR ENDS AT [datetime],
// BILLING STARTS AT [datetime],
// BILLING STATUS [Pending approval,Free year,Payment due,Paid,Past due,Cancelled,Waived],
// PUBLIC DIRECTORY CONSENT (checkbox), PUBLIC PHONE, PUBLIC EMAIL,
// PUBLIC WEBSITE (text) — phone/email/website publish in dealer
// autocomplete ONLY when consent is checked; name/address/city/state/ZIP
// publish for every Active dealer. Login EMAIL is never published
// unless consent is checked and PUBLIC EMAIL is blank.
// PAID PLAN PRICE [number], LAST LOGIN AT [datetime],
// CREATED AT [datetime], UPDATED AT [datetime], NOTES (long text).
// Billing writes fall back to core fields if Airtable fields are not
// created yet, so registration/approval never break; Admin warns
// billingSaved=false and founder slots must not be trusted until the
// fields exist.
// Add to EACH of CUSTOMER LEADS / CAR REFERRALS / FINANCE LEADS:
// ASSIGNED DEALER ID, ASSIGNED DEALER NAME (single line text),
// ASSIGNED AT [datetime], DEALER STATUS
// [New,Contacted,Appointment,Working,Sold,Dead],
// DEALER NOTES (long text), DEALER UPDATED AT [datetime].
// Optional Script Property DEALER_ACCOUNTS_TABLE = table id (tbl...).
// Uses helpers: clClean_, clNum_, clEmail_, customerAdminOk_(),
// customerLeadsTable_(), carReferralsTable_(), financeLeadsTable_(),
// sha256hex(), BASE_ID, airtableGet, airtablePost, airtablePatch.
// =====================================================================

function dealerAccountsTable_() {
  return PropertiesService.getScriptProperties()
    .getProperty('DEALER_ACCOUNTS_TABLE') || 'DEALER ACCOUNTS';
}

var DEALER_SESSION_HOURS = 12;
var DEALER_HASH_ROUNDS = 2000;
// INTERNAL ONLY: never render these two numbers on public pages.
var DEALER_FREE_YEAR_LIMIT = 200;
var DEALER_FREE_YEAR_MONTHS = 12;
var DEALER_PAID_MONTHLY_PRICE = 9.99;
var DEALER_BILLING_FIELDS = ['FOUNDER DEALER NUMBER', 'APPROVED AT',
  'FREE YEAR STARTS AT', 'FREE YEAR ENDS AT', 'BILLING STARTS AT',
  'BILLING STATUS', 'PAID PLAN PRICE',
  'PUBLIC DIRECTORY CONSENT', 'PUBLIC PHONE', 'PUBLIC EMAIL',
  'PUBLIC WEBSITE'];

function dealerAddMonthsIso_(iso, months) {
  var d = new Date(iso || Date.now());
  if (isNaN(d.getTime())) d = new Date();
  var day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + Number(months || 0));
  var lastDay = new Date(Date.UTC(d.getUTCFullYear(),
    d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  return d.toISOString();
}
function dealerDateLabel_(iso) {
  var d = new Date(iso || '');
  return isNaN(d.getTime()) ? '' :
    Utilities.formatDate(d, 'America/Los_Angeles', 'MMM d, yyyy');
}
function dealerFounderCount_(excludeId) {
  var count = 0, offset = '', pages = 0;
  do {
    var url = '/' + BASE_ID + '/' +
      encodeURIComponent(dealerAccountsTable_()) + '?pageSize=100' +
      (offset ? '&offset=' + encodeURIComponent(offset) : '');
    var data = airtableGet(url);
    (data.records || []).forEach(function (r) {
      var f = r.fields || {};
      if (r.id !== excludeId &&
          (Number(f['FOUNDER DEALER NUMBER'] || 0) > 0 ||
           f['FREE YEAR STARTS AT'])) count++;
    });
    offset = data.offset || '';
    pages++;
  } while (offset && pages < 20);
  return count;
}
// Allocate the internal offer at first activation. Caller should hold
// LockService lock across allocation + save when possible.
function dealerBillingFieldsForActivation_(excludeId, startIso) {
  var start = startIso || new Date().toISOString();
  var claimed = dealerFounderCount_(excludeId);
  if (claimed < DEALER_FREE_YEAR_LIMIT) {
    var end = dealerAddMonthsIso_(start, DEALER_FREE_YEAR_MONTHS);
    return { 'PLAN': 'Dealer CRM — Free first year',
      'FOUNDER DEALER NUMBER': claimed + 1,
      'APPROVED AT': start, 'FREE YEAR STARTS AT': start,
      'FREE YEAR ENDS AT': end, 'BILLING STARTS AT': end,
      'BILLING STATUS': 'Free year',
      'PAID PLAN PRICE': DEALER_PAID_MONTHLY_PRICE };
  }
  return { 'PLAN': 'Dealer CRM',
    'APPROVED AT': start, 'BILLING STARTS AT': start,
    'BILLING STATUS': 'Payment due',
    'PAID PLAN PRICE': DEALER_PAID_MONTHLY_PRICE };
}
function dealerStripBillingFields_(fields) {
  var out = {};
  Object.keys(fields || {}).forEach(function (k) {
    if (DEALER_BILLING_FIELDS.indexOf(k) < 0) out[k] = fields[k];
  });
  return out;
}
function dealerSaveAccount_(id, fields) {
  var table = encodeURIComponent(dealerAccountsTable_());
  try {
    var rec = id
      ? airtablePatch('/' + BASE_ID + '/' + table + '/' + id,
          { fields: fields, typecast: true })
      : airtablePost('/' + BASE_ID + '/' + table,
          { fields: fields, typecast: true });
    return { record: rec, billingSaved: true };
  } catch (e) {
    var core = dealerStripBillingFields_(fields);
    var rec2 = id
      ? airtablePatch('/' + BASE_ID + '/' + table + '/' + id,
          { fields: core, typecast: true })
      : airtablePost('/' + BASE_ID + '/' + table,
          { fields: core, typecast: true });
    return { record: rec2, billingSaved: false };
  }
}

// Salted iterated SHA-256. Plain passwords are never stored/returned.
function dealerHash_(password, salt) {
  var h = sha256hex(salt + '|' + String(password));
  for (var i = 1; i < DEALER_HASH_ROUNDS; i++) h = sha256hex(h + '|' + salt);
  return h;
}
function dealerTempPassword_() {
  var chars = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  var s = 'Bean-';
  for (var i = 0; i < 10; i++) s += chars.charAt(Math.floor(Math.random() * chars.length));
  return s;
}
function dealerByEmail_(email) {
  var data = airtableGet('/' + BASE_ID + '/' +
    encodeURIComponent(dealerAccountsTable_()) +
    '?filterByFormula=' + encodeURIComponent(
      'LOWER({EMAIL})="' + email.replace(/"/g, '') + '"') + '&pageSize=1');
  return (data.records && data.records.length) ? data.records[0] : null;
}
// includeInternal=true ONLY for Admin responses. Dealer-facing
// login/queue responses omit founder number, future price, and notes.
function dealerPublic_(rec, includeInternal) {
  var f = (rec && rec.fields) || {};
  var out = { id: rec.id, dealerName: f['DEALER NAME'] || '',
    email: f['EMAIL'] || '', contactName: f['CONTACT NAME'] || '',
    phone: f['PHONE'] || '', address: f['ADDRESS'] || '',
    city: f['CITY'] || '', state: f['STATE'] || '', zip: f['ZIP'] || '',
    status: f['STATUS'] || 'Pending', plan: f['PLAN'] || '',
    approvedAt: f['APPROVED AT'] || '',
    freeYearStartsAt: f['FREE YEAR STARTS AT'] || '',
    freeYearEndsAt: f['FREE YEAR ENDS AT'] || '',
    billingStartsAt: f['BILLING STARTS AT'] || '',
    billingStatus: f['BILLING STATUS'] || '',
    freeDaysRemaining: f['FREE YEAR ENDS AT']
      ? Math.ceil((new Date(f['FREE YEAR ENDS AT']).getTime() -
          Date.now()) / 86400000) : null,
    lastLoginAt: f['LAST LOGIN AT'] || '',
    createdAt: f['CREATED AT'] || rec.createdTime || '' };
  if (includeInternal) {
    out.founderDealerNumber =
      Number(f['FOUNDER DEALER NUMBER'] || 0) || null;
    out.paidPlanPrice = f['PAID PLAN PRICE'] == null
      ? DEALER_PAID_MONTHLY_PRICE : Number(f['PAID PLAN PRICE']);
    out.notes = f['NOTES'] || '';
  }
  return out;
}
function dealerSession_(api) {
  var auth = dealerAuth_(api);
  return auth ? auth.dealerId : null;
}
// Session carries who is signed in: the dealer account itself (Owner)
// or a team user (DealerCrm.gs DEALER USERS). Old plain-id sessions
// still parse as Owner so nobody gets logged out by the upgrade.
function dealerAuth_(api) {
  var token = clClean_(api && api.dealerToken, 80);
  if (!token) return null;
  var raw = CacheService.getScriptCache().get('DEALER_' + token);
  if (!raw) return null;
  try {
    var o = JSON.parse(raw);
    if (o && o.dealerId) {
      return { dealerId: o.dealerId, userId: o.userId || '',
        role: o.role || 'Owner', name: o.name || '', email: o.email || '' };
    }
  } catch (e) {}
  return { dealerId: raw, userId: '', role: 'Owner', name: '', email: '' };
}

// ---------- dealer auth ----------

function dealerLogin(api) {
  api = api || {};
  var email = clEmail_(api.email);
  var password = String(api.password || '');
  var generic = { ok: false, error: 'Email or password is wrong.' };
  if (!email || !password) return generic;
  // Throttle: max 10 failed attempts per email per hour.
  var cache = CacheService.getScriptCache();
  var failKey = 'DEALER_FAIL_' + sha256hex(email);
  var fails = Number(cache.get(failKey) || 0);
  if (fails >= 10) {
    return { ok: false, error: 'Too many tries. Wait an hour, or use Forgot password.' };
  }
  var rec;
  try { rec = dealerByEmail_(email); } catch (e) { return generic; }
  var f = (rec && rec.fields) || {};
  var pwMatches = rec && f['PASSWORD HASH'] && f['PASSWORD SALT'] &&
    dealerHash_(password, f['PASSWORD SALT']) === f['PASSWORD HASH'];
  if (pwMatches && f['STATUS'] === 'Pending') {
    return { ok: false, error: 'Registration received — your dealer account is still Pending approval. We will email you when it is approved, then log in here.' };
  }
  if (pwMatches && f['STATUS'] !== 'Active') {
    return { ok: false, error: 'This dealer account is not active. Contact JELLIIBEAN.' };
  }
  var ok = pwMatches && f['STATUS'] === 'Active';
  if (!ok) {
    // Team user login (DealerCrm.gs): own email + password + role.
    var userAuth = (typeof dealerUserLogin_ === 'function')
      ? dealerUserLogin_(email, password) : null;
    if (!userAuth) {
      cache.put(failKey, String(fails + 1), 3600);
      return generic;
    }
    cache.remove(failKey);
    var utoken = Utilities.getUuid() + Utilities.getUuid();
    cache.put('DEALER_' + utoken, JSON.stringify({
      dealerId: userAuth.dealerId, userId: userAuth.userId,
      role: userAuth.role, name: userAuth.name, email: userAuth.email }),
      DEALER_SESSION_HOURS * 3600);
    return { ok: true, dealerToken: utoken, dealer: userAuth.dealer,
      user: { id: userAuth.userId, name: userAuth.name,
        email: userAuth.email, role: userAuth.role } };
  }
  cache.remove(failKey);
  var token = Utilities.getUuid() + Utilities.getUuid();
  cache.put('DEALER_' + token, JSON.stringify({
    dealerId: rec.id, userId: '', role: 'Owner',
    name: f['CONTACT NAME'] || f['DEALER NAME'] || '', email: email }),
    DEALER_SESSION_HOURS * 3600);
  try {
    airtablePatch('/' + BASE_ID + '/' +
      encodeURIComponent(dealerAccountsTable_()) + '/' + rec.id,
      { fields: { 'LAST LOGIN AT': new Date().toISOString() }, typecast: true });
  } catch (e2) { /* login still works */ }
  return { ok: true, dealerToken: token, dealer: dealerPublic_(rec),
    user: { id: '', name: f['CONTACT NAME'] || f['DEALER NAME'] || '',
      email: email, role: 'Owner' } };
}

// ---------- dealer self-registration (Pending approval) ----------
// Public Register form on dealer.html. Creates the account as
// STATUS=Pending with the password the dealer chose (salted hash
// only). Pending accounts cannot log in, see no leads, and get no
// CRM access. Legend approves in Admin (Pending -> Active), which
// emails the dealer that they can log in. Registering charges
// nothing and takes no card. Internal first-200 free-year allocation
// happens at approval; public/email copy never shows cap or price.
function dealerRegister(api) {
  api = api || {};
  if (api.website) { // honeypot: silently drop bots
    return { ok: true, status: 'Pending',
      message: 'Registration received ✓ Your account is Pending approval.' };
  }
  var dealerName = clClean_(api.dealerName, 160);
  var contactName = clClean_(api.contactName, 120);
  var email = clEmail_(api.email);
  var phone = clClean_(api.phone, 40);
  var city = clClean_(api.city, 80);
  var state = clClean_(api.state, 2).toUpperCase();
  var zip = clClean_(api.zip, 5);
  var password = String(api.password || '');
  // Easy register: only dealership, name, email, phone, password.
  // Address/city/state/ZIP are optional now, added later at onboarding.
  if (!dealerName || !contactName || !email ||
      phone.replace(/\D/g, '').length < 10) {
    return { ok: false, error: 'Just fill dealership, your name, valid email and phone — address can wait.' };
  }
  if ((state && !/^[A-Z]{2}$/.test(state)) ||
      (zip && !/^\d{5}$/.test(zip))) {
    return { ok: false, error: 'State is 2 letters and ZIP is 5 digits — or leave them blank for now.' };
  }
  if (password.length < 8 || password.length > 128) {
    return { ok: false, error: 'Password needs at least 8 characters.' };
  }
  // Confirm field removed from the easy form; only check if sent.
  if (api.confirmPassword && String(api.confirmPassword) !== password) {
    return { ok: false, error: 'Passwords do not match.' };
  }
  if (api.consent !== true) {
    return { ok: false, error: 'Agree to the Terms so we can review your registration.' };
  }
  // Throttle registration attempts per email.
  var cache = CacheService.getScriptCache();
  var regKey = 'DEALER_REG_' + sha256hex(email);
  var tries = Number(cache.get(regKey) || 0);
  if (tries >= 3) {
    return { ok: false, error: 'Too many registration tries for that email. Wait an hour, or log in / use Forgot password.' };
  }
  cache.put(regKey, String(tries + 1), 3600);
  var existing;
  try { existing = dealerByEmail_(email); } catch (e) { existing = null; }
  if (existing) {
    var st = (existing.fields || {})['STATUS'] || 'Pending';
    return { ok: false, error: st === 'Pending'
      ? 'That email already registered and is Pending approval — watch your inbox, no need to register again.'
      : 'That email already has a dealer account — log in, or use Forgot password.' };
  }
  if (typeof dcrmUserByEmail_ === 'function') {
    var teamUser = null;
    try { teamUser = dcrmUserByEmail_(email); } catch (e2) { teamUser = null; }
    if (teamUser) {
      return { ok: false, error: 'That email already has a Dealer CRM team login — log in with it, or register the dealership with a different email.' };
    }
  }
  var salt = Utilities.getUuid();
  var now = new Date().toISOString();
  var notes = 'Self-registered ' + now + ' via dealer.html Register. ' +
    'Terms consent: yes. Authorized-to-register confirmed by registrant. ' +
    'INTERNAL offer: first 200 approved free 12 months from approval, ' +
    'then $9.99/month incl. inventory tools if they continue; dealer ' +
    '201+ starts $9.99/month. Do not publish cap/price.';
  var msg = clClean_(api.notes, 1000);
  if (msg) notes += '\nRegistrant message: ' + msg;
  if (!city && !state && !zip && !clClean_(api.address, 200)) {
    notes += '\nAddress details: not provided at register — collect at onboarding.';
  }
  var fields = {
    'DEALER NAME': dealerName, 'EMAIL': email,
    'CONTACT NAME': contactName, 'PHONE': phone,
    'ADDRESS': clClean_(api.address, 200),
    'CITY': city, 'STATE': state, 'ZIP': zip,
    'PASSWORD SALT': salt,
    'PASSWORD HASH': dealerHash_(password, salt),
    'STATUS': 'Pending',
    'PLAN': 'Dealer CRM — Free first year (pending approval)',
    'BILLING STATUS': 'Pending approval',
    'PAID PLAN PRICE': DEALER_PAID_MONTHLY_PRICE,
    'NOTES': notes, 'CREATED AT': now, 'UPDATED AT': now
  };
  if (api.publicDirectoryConsent === true) {
    fields['PUBLIC DIRECTORY CONSENT'] = true;
    fields['PUBLIC PHONE'] = phone;
    fields['PUBLIC EMAIL'] = email;
    var pubSite = clClean_(api.website, 200);
    if (pubSite) fields['PUBLIC WEBSITE'] = pubSite;
    fields['NOTES'] += '\nPublic directory consent: yes (name/address/' +
      'phone/email may publish in dealer autocomplete once Active).';
  }
  Object.keys(fields).forEach(function (k) {
    if (fields[k] === '') delete fields[k];
  });
  var created, billingSaved = true;
  try {
    var saved = dealerSaveAccount_(null, fields);
    created = saved.record; billingSaved = saved.billingSaved;
  } catch (e3) {
    return { ok: false, error: 'Registration could not be saved yet — try again in a minute.' };
  }
  var alertTo = (typeof ONBOARDING_ALERT_EMAIL !== 'undefined')
    ? ONBOARDING_ALERT_EMAIL : 'jelliibeanapp@gmail.com';
  try {
    GmailApp.sendEmail(alertTo,
      'JELLIIBEAN dealer registration PENDING: ' + dealerName,
      'New dealer self-registration — approve or leave Pending in Admin > Dealer portal accounts.\n\n' +
      'Dealership: ' + dealerName + '\nContact: ' + contactName +
      '\nEmail: ' + email + '\nPhone: ' + phone +
      '\nLocation: ' + [fields['ADDRESS'], city, state, zip].filter(Boolean).join(', ') +
      (msg ? '\nMessage: ' + msg : '') +
      '\n\nStatus: Pending (cannot log in until you approve). ' +
      'INTERNAL: approval allocates a first-200 free-year spot if one ' +
      'remains, then $9.99/month incl. inventory tools. Approving in ' +
      'Admin starts the dates and emails their login link.\n' +
      'Record: ' + created.id,
      { name: 'JELLIIBEAN', replyTo: email });
  } catch (e4) { Logger.log('dealer register alert failed: ' + e4); }
  try {
    GmailApp.sendEmail(email, 'JELLIIBEAN dealer registration received — pending approval',
      'Hi ' + contactName + ',\n\nThanks for registering ' + dealerName +
      ' for the JELLIIBEAN Dealer CRM.\n\nYour account is Pending approval. ' +
      'We will email you at this address as soon as it is approved — then ' +
      'log in at https://jelliibeanapp.github.io/dealer.html with this ' +
      'email and the password you just created (no barcode needed).\n\n' +
      'Your Dealer CRM is free for your first year, starting on the day ' +
      'your account is approved, including inventory tools to add and ' +
      'manage your vehicles. No card was taken and there is no surprise ' +
      'auto-charge. Before the free year ends, we will email you the ' +
      'paid-plan details if you want to continue. Public listings, ' +
      'leads, and integration are separate unless a signed agreement ' +
      'includes them.\n\nJELLIIBEAN',
      { name: 'JELLIIBEAN' });
  } catch (e5) { Logger.log('dealer register confirm failed: ' + e5); }
  return { ok: true, status: 'Pending', billingSaved: billingSaved,
    message: 'Registration received ✓ Your account is Pending approval. Your free year starts when approved — we will email you, then log in here with the password you just created. No card, no charge today.' };
}

function dealerLogout(api) {
  var token = clClean_(api && api.dealerToken, 80);
  if (token) CacheService.getScriptCache().remove('DEALER_' + token);
  return { ok: true };
}

function dealerChangePassword(api) {
  var auth = dealerAuth_(api);
  if (!auth) return { ok: false, error: 'login' };
  var dealerId = auth.dealerId;
  var current = String((api && api.currentPw) || '');
  var next = String((api && api.newPw) || '');
  if (next.length < 8) {
    return { ok: false, error: 'New password needs at least 8 characters.' };
  }
  var rec;
  var pwTable = auth.userId && typeof dealerUsersTable_ === 'function'
    ? dealerUsersTable_() : dealerAccountsTable_();
  var pwId = auth.userId || dealerId;
  try {
    rec = airtableGet('/' + BASE_ID + '/' +
      encodeURIComponent(pwTable) + '/' + pwId);
  } catch (e) { return { ok: false, error: 'Account not found.' }; }
  var f = (rec && rec.fields) || {};
  if (!f['PASSWORD SALT'] ||
      dealerHash_(current, f['PASSWORD SALT']) !== f['PASSWORD HASH']) {
    return { ok: false, error: 'Current password is wrong.' };
  }
  var salt = Utilities.getUuid();
  airtablePatch('/' + BASE_ID + '/' +
    encodeURIComponent(pwTable) + '/' + pwId,
    { fields: { 'PASSWORD SALT': salt,
        'PASSWORD HASH': dealerHash_(next, salt),
        'UPDATED AT': new Date().toISOString() }, typecast: true });
  return { ok: true };
}

// Neutral reply always — never reveals whether the email is a dealer.
function dealerRequestReset(api) {
  var email = clEmail_(api && api.email);
  var neutral = { ok: true, message: 'If that email has a dealer account, a reset link is on its way. Check inbox and spam.' };
  if (!email) return { ok: false, error: 'Enter your dealer login email.' };
  var props = PropertiesService.getScriptProperties();
  var throttleKey = 'DEALER_RESET_LAST_' + sha256hex(email);
  if (Date.now() - Number(props.getProperty(throttleKey) || 0) < 5 * 60 * 1000) {
    return neutral;
  }
  var rec;
  try { rec = dealerByEmail_(email); } catch (e) { return neutral; }
  if (!rec) return neutral;
  props.setProperty(throttleKey, String(Date.now()));
  var token = Utilities.getUuid() + Utilities.getUuid();
  props.setProperty('DEALER_RESET_' + token, JSON.stringify(
    { recId: rec.id, exp: Date.now() + 60 * 60 * 1000 }));
  GmailApp.sendEmail(email, 'Reset your JELLIIBEAN dealer password',
    'Hi,\n\nYou asked to reset your JELLIIBEAN dealer portal password.\n\n' +
    'Tap this link to set a new password:\n' +
    'https://jelliibeanapp.github.io/dealer.html?reset=' + token +
    '\n\nThe link works for 1 hour and can be used once. If you did not ' +
    'ask for this, ignore this email.\n\nJELLIIBEAN',
    { name: 'JELLIIBEAN' });
  return neutral;
}

function dealerResetPassword(api) {
  var token = clClean_(api && api.resetToken, 80);
  var next = String((api && api.newPw) || '');
  if (next.length < 8) {
    return { ok: false, error: 'New password needs at least 8 characters.' };
  }
  var props = PropertiesService.getScriptProperties();
  var raw = token ? props.getProperty('DEALER_RESET_' + token) : null;
  if (!raw) return { ok: false, error: 'This reset link is not valid. Request a new one.' };
  var info;
  try { info = JSON.parse(raw); } catch (e) { info = null; }
  if (!info || !info.recId || Date.now() > info.exp) {
    props.deleteProperty('DEALER_RESET_' + token);
    return { ok: false, error: 'This reset link expired. Request a new one.' };
  }
  var salt = Utilities.getUuid();
  airtablePatch('/' + BASE_ID + '/' +
    encodeURIComponent(dealerAccountsTable_()) + '/' + info.recId,
    { fields: { 'PASSWORD SALT': salt,
        'PASSWORD HASH': dealerHash_(next, salt),
        'UPDATED AT': new Date().toISOString() }, typecast: true });
  props.deleteProperty('DEALER_RESET_' + token);
  return { ok: true };
}

// ---------- heat score: Hot / Warm / Cold / Closed ----------
// Recency + intent + appointment/status. Transparent reasons returned.

function dealerHeat_(lead) {
  var closed = ['Sold', 'Bought', 'Dead', 'Fee paid'].indexOf(lead.status) >= 0 ||
    ['Sold', 'Dead'].indexOf(lead.dealerStatus) >= 0;
  if (closed) return { heat: 'Closed', heatScore: 0, heatReasons: ['Closed'] };
  var score = 0, reasons = [];
  var ageMs = Date.now() - new Date(lead.createdAt || 0).getTime();
  var ageH = ageMs / 3600000;
  if (!isNaN(ageH)) {
    if (ageH <= 1) { score += 40; reasons.push('Just in (<1h)'); }
    else if (ageH <= 4) { score += 35; reasons.push('New today (<4h)'); }
    else if (ageH <= 24) { score += 30; reasons.push('Last 24 hours'); }
    else if (ageH <= 72) { score += 20; reasons.push('Last 3 days'); }
    else if (ageH <= 168) { score += 10; reasons.push('Last 7 days'); }
    else reasons.push('Older than 7 days');
  }
  // Intent by lead type.
  if (lead.leadType === 'finance') { score += 25; reasons.push('Finance pre-qual'); }
  else if (lead.leadType === 'referral') { score += 20; reasons.push('Picked a vehicle'); }
  else if (lead.subType === 'Trade') { score += 20; reasons.push('Trade-In (switch cars)'); }
  else if (lead.subType === 'Sell') { score += 15; reasons.push('Wants to sell'); }
  else if (lead.subType === 'Buy') { score += 15; reasons.push('Wants to buy'); }
  if (lead.hasTradeIn) { score += 10; reasons.push('Has trade-in'); }
  if (lead.downPayment > 0) { score += 5; reasons.push('Down payment ready'); }
  if (lead.budget > 0 || lead.paymentGoal > 0) { score += 5; reasons.push('Budget / payment goal given'); }
  if (lead.message) { score += 5; reasons.push('Left a message'); }
  if (lead.timeline && /now|asap|week|today|immediately/i.test(lead.timeline)) {
    score += 10; reasons.push('Timeline: ' + lead.timeline);
  }
  // Appointment / progress.
  if (lead.appointmentAt) { score += 20; reasons.push('Appointment set'); }
  if (lead.dealerStatus === 'Appointment' || lead.status === 'Appointment') {
    score += 25; reasons.push('Appointment stage');
  } else if (['Contacted', 'Working'].indexOf(lead.dealerStatus) >= 0 ||
      lead.status === 'Dealer contacted') {
    score += 10; reasons.push('Already contacted / working');
  }
  if (lead.status === 'Quoted') { score += 10; reasons.push('Quote sent'); }
  var heat = score >= 60 ? 'Hot' : (score >= 35 ? 'Warm' : 'Cold');
  return { heat: heat, heatScore: score, heatReasons: reasons };
}

function dealerSortQueue_(leads) {
  var rank = { Hot: 0, Warm: 1, Cold: 2, Closed: 3 };
  leads.sort(function (a, b) {
    if (rank[a.heat] !== rank[b.heat]) return rank[a.heat] - rank[b.heat];
    if (b.heatScore !== a.heatScore) return b.heatScore - a.heatScore;
    return String(b.createdAt).localeCompare(String(a.createdAt));
  });
  return leads;
}

// ---------- unified queue mapping ----------

function dealerCustomerLead_(r) {
  var f = r.fields || {};
  var lead = { leadType: 'customer', id: r.id, code: '',
    subType: f['TYPE'] || '', name: f['NAME'] || '',
    phone: f['PHONE'] || '', email: f['EMAIL'] || '', zip: f['ZIP'] || '',
    car: [f['YEAR'], f['MAKE'], f['MODEL']].filter(Boolean).join(' '),
    miles: f['MILES'] || '', vin: f['VIN'] || '',
    plate: f['LICENSE PLATE'] || '', plateState: f['PLATE STATE'] || '',
    condition: f['CONDITION'] || '', askingPrice: f['ASKING PRICE'] || '',
    want: f['WANT'] || '', budget: Number(f['BUDGET'] || 0),
    paymentGoal: Number(f['PAYMENT GOAL'] || 0),
    downPayment: Number(f['DOWN PAYMENT'] || 0),
    timeline: f['TIMELINE'] || '', message: f['NOTES'] || '',
    hasTradeIn: f['TYPE'] === 'Trade',
    photoUrls: String(f['PHOTO URLS'] || '').split('\n').filter(Boolean),
    quoteAmount: f['QUOTE AMOUNT'] || '', quoteDealer: f['QUOTE DEALER'] || '',
    appointmentAt: f['APPOINTMENT AT'] || '',
    appointmentAddress: f['APPOINTMENT ADDRESS'] || '',
    status: f['STATUS'] || 'New',
    dealerStatus: f['DEALER STATUS'] || 'New',
    dealerNotes: f['DEALER NOTES'] || '',
    assignedAt: f['ASSIGNED AT'] || '',
    createdAt: f['REQUESTED AT'] || r.createdTime || '' };
  var h = dealerHeat_(lead);
  lead.heat = h.heat; lead.heatScore = h.heatScore; lead.heatReasons = h.heatReasons;
  return lead;
}
function dealerReferralLead_(r) {
  var f = r.fields || {};
  var lead = { leadType: 'referral', id: r.id, code: f['REFERRAL CODE'] || '',
    subType: 'Interested', name: f['BUYER NAME'] || '',
    phone: f['BUYER PHONE'] || '', email: f['BUYER EMAIL'] || '',
    zip: f['BUYER ZIP'] || '',
    car: [f['YEAR'], f['MAKE'], f['MODEL']].filter(Boolean).join(' '),
    price: f['PRICE'] || 0, vin: f['VIN'] || '',
    preferredContact: f['PREFERRED CONTACT'] || '',
    message: f['MESSAGE'] || '', hasTradeIn: !!f['HAS TRADE-IN'],
    budget: 0, paymentGoal: 0, downPayment: 0, timeline: '',
    appointmentAt: '', status: f['STATUS'] || 'New',
    dealerStatus: f['DEALER STATUS'] || 'New',
    dealerNotes: f['DEALER NOTES'] || '',
    assignedAt: f['ASSIGNED AT'] || '',
    createdAt: f['CREATED AT'] || r.createdTime || '' };
  var h = dealerHeat_(lead);
  lead.heat = h.heat; lead.heatScore = h.heatScore; lead.heatReasons = h.heatReasons;
  return lead;
}
function dealerFinanceLead_(r) {
  var f = r.fields || {};
  var lead = { leadType: 'finance', id: r.id, code: f['LEAD CODE'] || '',
    subType: 'Finance pre-qual', name: f['BUYER NAME'] || '',
    phone: f['BUYER PHONE'] || '', email: f['BUYER EMAIL'] || '',
    zip: f['BUYER ZIP'] || '',
    car: [f['YEAR'], f['MAKE'], f['MODEL']].filter(Boolean).join(' '),
    price: f['PRICE'] || 0, vin: f['VIN'] || '',
    monthlyIncome: f['MONTHLY INCOME'] || 0,
    employment: f['EMPLOYMENT'] || '', employer: f['EMPLOYER'] || '',
    jobTime: f['JOB TIME'] || '',
    downPayment: Number(f['DOWN PAYMENT'] || 0),
    paymentGoal: Number(f['PAYMENT GOAL'] || 0), budget: 0,
    hasTradeIn: !!f['HAS TRADE-IN'], tradeDetails: f['TRADE DETAILS'] || '',
    tradePayoff: f['TRADE PAYOFF'] || 0,
    message: '', timeline: '', appointmentAt: '',
    status: f['STATUS'] || 'New',
    dealerStatus: f['DEALER STATUS'] || 'New',
    dealerNotes: f['DEALER NOTES'] || '',
    assignedAt: f['ASSIGNED AT'] || '',
    createdAt: f['CREATED AT'] || r.createdTime || '' };
  var h = dealerHeat_(lead);
  lead.heat = h.heat; lead.heatScore = h.heatScore; lead.heatReasons = h.heatReasons;
  return lead;
}

function dealerAssignedRecords_(table, dealerId) {
  // Fetch then filter server-side on ASSIGNED DEALER ID (exact record
  // id match only — dealer name text is never trusted for access).
  var x = airtableGet('/' + BASE_ID + '/' + encodeURIComponent(table) +
    '?pageSize=100');
  return (x.records || []).filter(function (r) {
    return ((r.fields || {})['ASSIGNED DEALER ID'] || '') === dealerId;
  });
}

function dealerQueue(api) {
  var auth = dealerAuth_(api);
  var dealerId = auth ? auth.dealerId : null;
  if (!dealerId) return { ok: false, error: 'login' };
  var dealer;
  try {
    dealer = dealerPublic_(airtableGet('/' + BASE_ID + '/' +
      encodeURIComponent(dealerAccountsTable_()) + '/' + dealerId));
  } catch (e) { return { ok: false, error: 'login' }; }
  if (dealer.status !== 'Active') return { ok: false, error: 'login' };
  var leads = [];
  var errors = [];
  try {
    leads = leads.concat(dealerAssignedRecords_(customerLeadsTable_(), dealerId)
      .map(dealerCustomerLead_));
  } catch (e1) { errors.push('customer'); }
  try {
    leads = leads.concat(dealerAssignedRecords_(carReferralsTable_(), dealerId)
      .map(dealerReferralLead_));
  } catch (e2) { errors.push('referral'); }
  try {
    leads = leads.concat(dealerAssignedRecords_(financeLeadsTable_(), dealerId)
      .map(dealerFinanceLead_));
  } catch (e3) { errors.push('finance'); }
  dealerSortQueue_(leads);
  function count(heat) {
    return leads.filter(function (l) { return l.heat === heat; }).length;
  }
  return { ok: true, dealer: dealer, user: auth, leads: leads,
    counts: { total: leads.length, hot: count('Hot'), warm: count('Warm'),
      cold: count('Cold'), closed: count('Closed'),
      customer: leads.filter(function (l) { return l.leadType === 'customer'; }).length,
      referral: leads.filter(function (l) { return l.leadType === 'referral'; }).length,
      finance: leads.filter(function (l) { return l.leadType === 'finance'; }).length },
    partialErrors: errors };
}

// Dealer updates ONLY their own assigned lead: dealer status + notes.
// Main STATUS is synced where the lead type has a matching stage.
function dealerLeadUpdate(api) {
  var auth = dealerAuth_(api);
  if (!auth) return { ok: false, error: 'login' };
  if (auth.role === 'Viewer') {
    return { ok: false, error: 'Viewer role is read-only.' };
  }
  var dealerId = auth.dealerId;
  var type = clClean_(api && api.leadType, 20);
  var id = clClean_(api && api.leadId, 40);
  var tables = { customer: customerLeadsTable_(),
    referral: carReferralsTable_(), finance: financeLeadsTable_() };
  if (!tables[type] || !/^rec[A-Za-z0-9]+$/.test(id)) {
    return { ok: false, error: 'Lead not found.' };
  }
  var rec;
  try {
    rec = airtableGet('/' + BASE_ID + '/' +
      encodeURIComponent(tables[type]) + '/' + id);
  } catch (e) { return { ok: false, error: 'Lead not found.' }; }
  if (((rec.fields || {})['ASSIGNED DEALER ID'] || '') !== dealerId) {
    return { ok: false, error: 'Lead not found.' };
  }
  // Sales/Finance work their own + unassigned leads; Owner/Manager all.
  var ownerUser = (rec.fields || {})['ASSIGNED USER ID'] || '';
  if (['Owner', 'Manager'].indexOf(auth.role) < 0 && ownerUser &&
      ownerUser !== auth.userId) {
    return { ok: false, error: 'That lead is assigned to a teammate. Ask your Manager to reassign it.' };
  }
  var fields = { 'DEALER UPDATED AT': new Date().toISOString() };
  if (api.dealerStatus != null) {
    var st = clClean_(api.dealerStatus, 30);
    if (['New', 'Contacted', 'Appointment', 'Working', 'Sold', 'Dead']
        .indexOf(st) < 0) {
      return { ok: false, error: 'Bad status.' };
    }
    fields['DEALER STATUS'] = st;
    // Sync the main pipeline status where it maps cleanly. Fee fields
    // are never touched by the dealer — Legend controls fees.
    if (type === 'referral') {
      if (st === 'Appointment') fields['STATUS'] = 'Appointment';
      else if (st === 'Sold') fields['STATUS'] = 'Sold';
      else if (st === 'Dead') fields['STATUS'] = 'Dead';
      fields['UPDATED AT'] = new Date().toISOString();
    } else if (type === 'finance') {
      if (st === 'Contacted') fields['STATUS'] = 'Dealer contacted';
      else if (st === 'Appointment') fields['STATUS'] = 'Appointment';
      else if (st === 'Sold') fields['STATUS'] = 'Bought';
      else if (st === 'Dead') fields['STATUS'] = 'Dead';
      fields['UPDATED AT'] = new Date().toISOString();
    } else if (type === 'customer') {
      if (st === 'Sold') fields['STATUS'] = 'Sold';
      else if (st === 'Dead') fields['STATUS'] = 'Dead';
    }
  }
  if (api.dealerNotes != null) {
    fields['DEALER NOTES'] = clClean_(api.dealerNotes, 2000);
  }
  try {
    airtablePatch('/' + BASE_ID + '/' + encodeURIComponent(tables[type]) +
      '/' + id, { fields: fields, typecast: true });
    return { ok: true };
  } catch (e2) {
    return { ok: false, error: 'Update failed — try again.' };
  }
}

// ---------- admin: dealer accounts + assignment ----------

function dealerAccountsList(api) {
  var d = customerAdminOk_(api); if (d) return d;
  try {
    var x = airtableGet('/' + BASE_ID + '/' +
      encodeURIComponent(dealerAccountsTable_()) + '?pageSize=100');
    var dealers = (x.records || []).map(function (r) {
      return dealerPublic_(r, true);
    });
    dealers.sort(function (a, b) {
      var pa = a.status === 'Pending' ? 0 : 1, pb = b.status === 'Pending' ? 0 : 1;
      if (pa !== pb) return pa - pb;
      return a.dealerName.toLowerCase() < b.dealerName.toLowerCase() ? -1 : 1;
    });
    return { ok: true, dealers: dealers };
  } catch (e) {
    return { ok: false, error: 'DEALER ACCOUNTS table not ready yet — create it in Airtable (see DealerPortal.gs header).' };
  }
}

// Legend creates the account (corporate signup / Watermelon onboarding).
// Temporary password is generated, emailed to the dealer once, and
// returned once to Admin so Legend can hand it over in person if email
// fails. Only the salted hash is stored.
function dealerAccountCreate(api) {
  var d = customerAdminOk_(api); if (d) return d;
  var dealerName = clClean_(api && api.dealerName, 160);
  var email = clEmail_(api && api.email);
  if (!dealerName || !email) {
    return { ok: false, error: 'Dealer name + valid login email required.' };
  }
  var existing;
  try { existing = dealerByEmail_(email); } catch (e) { existing = null; }
  if (existing) {
    return { ok: false, error: 'A dealer account already uses that email.' };
  }
  var tempPassword = dealerTempPassword_();
  var salt = Utilities.getUuid();
  var now = new Date().toISOString();
  var fields = {
    'DEALER NAME': dealerName, 'EMAIL': email,
    'CONTACT NAME': clClean_(api.contactName, 120),
    'PHONE': clClean_(api.phone, 40),
    'ADDRESS': clClean_(api.address, 200),
    'CITY': clClean_(api.city, 80),
    'STATE': clClean_(api.state, 2).toUpperCase(),
    'ZIP': clClean_(api.zip, 5),
    'PASSWORD SALT': salt,
    'PASSWORD HASH': dealerHash_(tempPassword, salt),
    'STATUS': 'Active',
    'PLAN': clClean_(api.plan, 60) || 'Dealer CRM — Free first year',
    'CREATED AT': now, 'UPDATED AT': now
  };
  Object.keys(fields).forEach(function (k) {
    if (fields[k] === '') delete fields[k];
  });
  var created, billingSaved = true, billingFields = null;
  var createLock = LockService.getScriptLock();
  try {
    createLock.waitLock(10000);
    billingFields = dealerBillingFieldsForActivation_(null, now);
    Object.keys(billingFields).forEach(function (k) {
      if (k !== 'PLAN' || !api.plan) fields[k] = billingFields[k];
    });
    var savedCreate = dealerSaveAccount_(null, fields);
    created = savedCreate.record; billingSaved = savedCreate.billingSaved;
  } catch (e2) {
    return { ok: false, error: 'Could not create — check the DEALER ACCOUNTS table fields.' };
  } finally {
    try { createLock.releaseLock(); } catch (eLock) {}
  }
  var emailed = false;
  try {
    GmailApp.sendEmail(email, 'Your JELLIIBEAN dealer portal login',
      'Welcome to JELLIIBEAN, ' + dealerName + '.\n\n' +
      'Your dealer portal (no barcode needed — just log in):\n' +
      'https://jelliibeanapp.github.io/dealer.html\n\n' +
      'Login email: ' + email + '\n' +
      'Temporary password: ' + tempPassword + '\n\n' +
      'Log in, then change your password in the portal. Your assigned ' +
      'leads will appear in your queue, hottest first.\n\n' +
      (fields['FREE YEAR ENDS AT']
        ? 'Your Dealer CRM is free until ' +
          dealerDateLabel_(fields['FREE YEAR ENDS AT']) +
          ', including inventory tools. No card is on file and there ' +
          'is no surprise auto-charge; we will email paid-plan details ' +
          'before the free year ends.\n\n'
        : 'We will email you the paid-plan details for continued ' +
          'Dealer CRM access. No card is on file and there is no ' +
          'surprise auto-charge.\n\n') +
      'JELLIIBEAN',
      { name: 'JELLIIBEAN' });
    emailed = true;
  } catch (e3) { Logger.log('dealer welcome email failed: ' + e3); }
  return { ok: true, dealer: dealerPublic_(created, true),
    tempPassword: tempPassword, emailed: emailed,
    billingSaved: billingSaved,
    founderDealerNumber: fields['FOUNDER DEALER NUMBER'] || null,
    freeYearEndsAt: fields['FREE YEAR ENDS AT'] || '',
    billingStartsAt: fields['BILLING STARTS AT'] || '' };
}

function dealerAccountUpdate(api) {
  var d = customerAdminOk_(api); if (d) return d;
  var id = clClean_(api && api.dealerId, 40);
  if (!/^rec[A-Za-z0-9]+$/.test(id)) return { ok: false, error: 'Bad dealer id.' };
  var fields = { 'UPDATED AT': new Date().toISOString() };
  if (api.status != null) {
    if (['Active', 'Pending', 'Disabled'].indexOf(api.status) < 0) {
      return { ok: false, error: 'Bad status.' };
    }
    fields['STATUS'] = api.status;
  }
  if (api.plan != null) fields['PLAN'] = clClean_(api.plan, 60);
  var tempPassword = '';
  if (api.resetPassword === true) {
    tempPassword = dealerTempPassword_();
    var salt = Utilities.getUuid();
    fields['PASSWORD SALT'] = salt;
    fields['PASSWORD HASH'] = dealerHash_(tempPassword, salt);
  }
  var before = null;
  if (fields['STATUS'] === 'Active') {
    try {
      before = airtableGet('/' + BASE_ID + '/' +
        encodeURIComponent(dealerAccountsTable_()) + '/' + id);
    } catch (e0) { before = null; }
  }
  var bf0 = (before && before.fields) || {};
  var approvalFields = null, billingSaved = true;
  var updateLock = LockService.getScriptLock();
  try {
    updateLock.waitLock(10000);
    if (fields['STATUS'] === 'Active' && !bf0['APPROVED AT'] &&
        !bf0['FREE YEAR STARTS AT']) {
      // First activation allocates internal offer + dates. Re-enabling
      // later preserves them; toggling status never resets the clock.
      approvalFields =
        dealerBillingFieldsForActivation_(id, new Date().toISOString());
      Object.keys(approvalFields).forEach(function (k) {
        if (k !== 'PLAN' || api.plan == null) fields[k] = approvalFields[k];
      });
    }
    billingSaved = dealerSaveAccount_(id, fields).billingSaved;
  } catch (e) {
    return { ok: false, error: 'Update failed — check the DEALER ACCOUNTS table.' };
  } finally {
    try { updateLock.releaseLock(); } catch (eLock2) {}
  }
  // Approving a self-registration (Pending -> Active): tell the
  // dealer they can log in with the password they chose.
  var approvedEmailed = false;
  var bf = (before && before.fields) || {};
  if (fields['STATUS'] === 'Active' && bf['STATUS'] === 'Pending' && bf['EMAIL']) {
    try {
      GmailApp.sendEmail(bf['EMAIL'],
        'Approved ✓ Your JELLIIBEAN Dealer CRM login is ready',
        'Hi ' + (bf['CONTACT NAME'] || bf['DEALER NAME'] || '') + ',\n\n' +
        'Your JELLIIBEAN Dealer CRM account for ' +
        (bf['DEALER NAME'] || 'your dealership') + ' is approved.\n\n' +
        'Log in (no barcode — just email + password):\n' +
        'https://jelliibeanapp.github.io/dealer.html\n\n' +
        'Login email: ' + bf['EMAIL'] + '\n' +
        'Password: the one you created when you registered ' +
        '(use Forgot password on the login page if you need a new one).\n\n' +
        'Your assigned leads, pipeline, tasks, appointments, inventory ' +
        'and team logins are inside.\n\n' +
        (((approvalFields && approvalFields['FREE YEAR ENDS AT']) ||
          bf0['FREE YEAR ENDS AT'])
          ? 'Your Dealer CRM free year starts today and runs until ' +
            dealerDateLabel_((approvalFields &&
              approvalFields['FREE YEAR ENDS AT']) ||
              bf0['FREE YEAR ENDS AT']) +
            ', including inventory tools to add and manage your ' +
            'vehicles. No card is on file and there is no surprise ' +
            'auto-charge; we will email paid-plan details before the ' +
            'free year ends.\n\n'
          : 'We will email you the paid-plan details for continued ' +
            'Dealer CRM access. No card is on file and there is no ' +
            'surprise auto-charge.\n\n') +
        'JELLIIBEAN',
        { name: 'JELLIIBEAN' });
      approvedEmailed = true;
    } catch (e6) { Logger.log('dealer approval email failed: ' + e6); }
  }
  return { ok: true, tempPassword: tempPassword,
    approvedEmailed: approvedEmailed, billingSaved: billingSaved,
    founderDealerNumber: (approvalFields &&
      approvalFields['FOUNDER DEALER NUMBER']) ||
      bf0['FOUNDER DEALER NUMBER'] || null,
    approvedAt: (approvalFields && approvalFields['APPROVED AT']) ||
      bf0['APPROVED AT'] || '',
    freeYearStartsAt: (approvalFields &&
      approvalFields['FREE YEAR STARTS AT']) ||
      bf0['FREE YEAR STARTS AT'] || '',
    freeYearEndsAt: (approvalFields &&
      approvalFields['FREE YEAR ENDS AT']) ||
      bf0['FREE YEAR ENDS AT'] || '',
    billingStartsAt: (approvalFields &&
      approvalFields['BILLING STARTS AT']) ||
      bf0['BILLING STARTS AT'] || '' };
}

// Legend assigns (or unassigns, dealerId='') one lead to a dealer.
// Assigning moves referral/finance to "Sent to dealer" and customer
// New/Grouped to "Offered" so the main pipeline shows it went out.
function dealerAssignLead(api) {
  var d = customerAdminOk_(api); if (d) return d;
  var type = clClean_(api && api.leadType, 20);
  var id = clClean_(api && api.leadId, 40);
  var dealerId = clClean_(api && api.dealerId, 40);
  var tables = { customer: customerLeadsTable_(),
    referral: carReferralsTable_(), finance: financeLeadsTable_() };
  if (!tables[type] || !/^rec[A-Za-z0-9]+$/.test(id)) {
    return { ok: false, error: 'Bad lead.' };
  }
  var dealerName = '';
  if (dealerId) {
    if (!/^rec[A-Za-z0-9]+$/.test(dealerId)) {
      return { ok: false, error: 'Bad dealer.' };
    }
    var dealerRec;
    try {
      dealerRec = airtableGet('/' + BASE_ID + '/' +
        encodeURIComponent(dealerAccountsTable_()) + '/' + dealerId);
    } catch (e) { return { ok: false, error: 'Dealer account not found.' }; }
    dealerName = (dealerRec.fields || {})['DEALER NAME'] || '';
    if ((dealerRec.fields || {})['STATUS'] !== 'Active') {
      return { ok: false, error: 'That dealer account is not Active.' };
    }
  }
  var leadRec;
  try {
    leadRec = airtableGet('/' + BASE_ID + '/' +
      encodeURIComponent(tables[type]) + '/' + id);
  } catch (e2) { return { ok: false, error: 'Lead not found.' }; }
  var curStatus = (leadRec.fields || {})['STATUS'] || 'New';
  var now = new Date().toISOString();
  var fields = {
    'ASSIGNED DEALER ID': dealerId,
    'ASSIGNED DEALER NAME': dealerName,
    'ASSIGNED AT': dealerId ? now : null,
    'DEALER STATUS': dealerId ? 'New' : null
  };
  if (dealerId) {
    if (type === 'referral' && curStatus === 'New') {
      fields['STATUS'] = 'Sent to dealer';
      fields['UPDATED AT'] = now;
      // Qualified + sent: default $39.99 lead fee owed (custom/waived kept).
      var cf = leadRec.fields || {};
      if (cf['FEE STATUS'] !== 'Waived' && cf['FEE STATUS'] !== 'Paid') {
        fields['FEE AMOUNT'] = cf['FEE AMOUNT'] == null ? 39.99 : cf['FEE AMOUNT'];
        fields['FEE STATUS'] = 'Owed';
      }
    } else if (type === 'finance' && curStatus === 'New') {
      fields['STATUS'] = 'Sent to dealer';
      fields['UPDATED AT'] = now;
    } else if (type === 'customer' &&
        ['New', 'Grouped'].indexOf(curStatus) >= 0) {
      fields['STATUS'] = 'Offered';
    }
  }
  try {
    airtablePatch('/' + BASE_ID + '/' + encodeURIComponent(tables[type]) +
      '/' + id, { fields: fields, typecast: true });
    // CRM routing/delivery hook (best-effort, never breaks assign).
    // Skipped when the assign itself came from auto-routing.
    if (dealerId && !api.fromAutoRoute &&
        typeof crmOnManualAssign_ === 'function') {
      crmOnManualAssign_(type, id, dealerId);
    }
    return { ok: true, assignedDealerId: dealerId,
      assignedDealerName: dealerName };
  } catch (e3) {
    return { ok: false, error: 'Assign failed — add ASSIGNED DEALER ID/NAME, ASSIGNED AT, DEALER STATUS, DEALER NOTES, DEALER UPDATED AT to that lead table first.' };
  }
}
