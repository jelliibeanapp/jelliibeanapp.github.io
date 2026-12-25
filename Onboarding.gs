// =====================================================================
// Jelliibean automatic member onboarding — ADD-ON FILE (not yet deployed)
// =====================================================================
// Paste this as a NEW file (Onboarding.gs) in the same Apps Script
// project as Code.gs. It reuses Code.gs helpers: BASE_ID,
// MEMBERSHIP_TABLE, airtableGet, airtablePost, airtablePatch,
// sha256hex, dashboardUrlFor. Do NOT paste over Code.gs.
//
// HOW IT WORKS (route c: polling, chosen Dec 15, 2026)
// A time trigger runs checkNewStripeMembers() every 5 minutes. It asks
// Stripe for subscriptions created in the last 2 days, and for each
// trialing/active subscription it has not processed:
//   1. dedupes against Airtable MEMBERSHIP (by Stripe subscription id
//      stored in DESCRIPTION, then by email),
//   2. creates the MEMBERSHIP record (fruit tier from the price id,
//      temporary dashboard password stored only as SHA-256 hash),
//   3. generates the member's personal QR image,
//   4. emails the welcome email with the QR attached.
//
// WHY POLLING, NOT A STRIPE WEBHOOK
// - Apps Script web apps cannot read request headers, so the
//   Stripe-Signature header can never be verified in doPost.
// - Apps Script /exec answers with a 302 redirect; Stripe does not
//   follow redirects for webhook delivery, so deliveries would fail
//   and eventually disable the endpoint.
// - Zapier Free is 2-step only and Webhooks by Zapier is a premium
//   action; member creation + QR + password + email cannot fit.
// Polling costs nothing, needs no public endpoint, and the welcome
// email lands within ~5 minutes of signup. Dedupe makes overlap safe.
//
// SECRETS (Script Properties only — never in code, never in chat)
// - STRIPE_RESTRICTED_KEY : restricted key rk_live_... with READ access
//   to Subscriptions and Customers only. Legend creates it in the
//   Stripe dashboard and pastes it into Script Properties himself.
// - AIRTABLE_TOKEN        : already set (used by Code.gs). NOTE: the
//   current token scope must include data.records:write on the
//   JelliiBean CRM base, or member creation will 403.
//
// DUPLICATE SIGNUPS (the Laressa case: same person, two trials)
// If the email already has a member record, NO second record and NO
// second welcome email is created. Instead an alert email goes to
// Legend naming both subscription ids so he can cancel the duplicate
// in Stripe (or tell Jewel to). Auto-canceling is deliberately NOT
// done: a second subscription could be a legit second seat/upgrade.
// =====================================================================

var STRIPE_API = 'https://api.stripe.com/v1';
var ONBOARDING_ALERT_EMAIL = 'jelliibeanapp@gmail.com';
var ONBOARDING_PROCESSED_KEY = 'PROCESSED_STRIPE_SUB_IDS';
var FORM_BASE_URL = 'https://jelliibeanapp.github.io/form.html?member=';
var DASHBOARD_URL = 'https://jelliibeanapp.github.io/dashboard.html';

// Fruit tiers keyed by Stripe price id (Dec 14, 2026 pricing).
var FRUIT_TIERS_BY_PRICE = {
  'price_1UmnWZ8XgDFl1e713hjMjy5B': { fruit: 'Grape',      price: '9.99',   leads: 25,  trial: false },
  'price_1UmnWj8XgDFl1e71uctbQqAG': { fruit: 'Cherry',     price: '19.99',  leads: 50,  trial: true  },
  'price_1UmnWu8XgDFl1e718VCYM5jW': { fruit: 'Strawberry', price: '29.99',  leads: 75,  trial: false },
  'price_1UiSvT8XgDFl1e719zv6ycQZ': { fruit: 'Peach',      price: '39.99',  leads: 100, trial: false },
  'price_1UiSvT8XgDFl1e71Ijoow3E5': { fruit: 'Orange',     price: '49.99',  leads: 150, trial: false },
  'price_1UiSvT8XgDFl1e71nVgxTGtQ': { fruit: 'Apple',      price: '79.99',  leads: 200, trial: false },
  'price_1Umnfp8XgDFl1e71r1VY3vLs': { fruit: 'Mango',      price: '89.99',  leads: 250, trial: false },
  'price_1UiSvU8XgDFl1e71967irf2K': { fruit: 'Pineapple',  price: '99.99',  leads: 300, trial: false },
  'price_1Umng48XgDFl1e71XRC0uf95': { fruit: 'Watermelon', price: '149.99', leads: 500, trial: false },
  'price_1UqIXH8XgDFl1e71F6nscPCE': { fruit: 'Watermelon', price: '349', leads: 500, trial: false } // Corporate/franchise/dealer association only; lead generation integration, access only
};

// ---------- one-time setup (run once from the editor) ----------

function installOnboardingTrigger() {
  // Remove any existing onboarding trigger first so re-running is safe.
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'checkNewStripeMembers') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('checkNewStripeMembers').timeBased().everyMinutes(5).create();
  Logger.log('Onboarding trigger installed: checkNewStripeMembers every 5 minutes.');
}

function seedProcessedSubscriptions() {
  // Run ONCE before enabling the trigger if members were already set up
  // by hand (e.g. Laressa, Member 9), so history is not re-onboarded.
  // Dedupe by email/subscription id also protects them; this is belt
  // and suspenders. Edit the list, run, then delete the ids again.
  var alreadyHandled = [
    // 'sub_...'  // Laressa kept trial — add before first live run
  ];
  var map = getProcessedSubMap();
  alreadyHandled.forEach(function (id) { map[id] = 'seeded'; });
  saveProcessedSubMap(map);
  Logger.log('Seeded ' + alreadyHandled.length + ' subscription ids.');
}

// ---------- main poller ----------

function checkNewStripeMembers() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return; // another run is in flight
  try {
    var subs = fetchRecentStripeSubscriptions();
    var processed = getProcessedSubMap();
    subs.forEach(function (sub) {
      if (processed[sub.id]) return;
      try {
        var outcome = onboardSubscription(sub);
        processed[sub.id] = outcome; // e.g. 'member:9', 'duplicate-email', 'skipped:canceled'
      } catch (err) {
        // Do NOT mark processed: next poll retries. Alert so a paying
        // customer is never silently stuck without a welcome email.
        Logger.log('Onboarding failed for ' + sub.id + ': ' + err);
        sendOnboardingAlert('Jelliibean onboarding FAILED for ' + sub.id,
          'Subscription ' + sub.id + ' could not be onboarded and will be retried ' +
          'on the next poll.\n\nError: ' + err);
      }
    });
    saveProcessedSubMap(processed);
  } finally {
    lock.releaseLock();
  }
}

function fetchRecentStripeSubscriptions() {
  var key = PropertiesService.getScriptProperties().getProperty('STRIPE_RESTRICTED_KEY');
  if (!key) throw new Error('STRIPE_RESTRICTED_KEY is not set in Script Properties.');
  var since = Math.floor(Date.now() / 1000) - 2 * 24 * 3600; // 2-day overlap; dedupe handles repeats
  var url = STRIPE_API + '/subscriptions?status=all&limit=50' +
    '&created[gte]=' + since +
    '&expand[]=data.customer';
  var res = UrlFetchApp.fetch(url, {
    headers: { Authorization: 'Bearer ' + key },
    muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) {
    throw new Error('Stripe list subscriptions failed (' + res.getResponseCode() + '): ' + res.getContentText());
  }
  return JSON.parse(res.getContentText()).data || [];
}

// ---------- per-subscription onboarding ----------

function onboardSubscription(sub) {
  if (sub.status !== 'trialing' && sub.status !== 'active') {
    return 'skipped:' + sub.status; // canceled / incomplete / past_due handled manually
  }
  var item = sub.items && sub.items.data && sub.items.data[0];
  var priceId = item && item.price && item.price.id;
  var tier = FRUIT_TIERS_BY_PRICE[priceId];
  if (!tier) {
    sendOnboardingAlert('Jelliibean signup on unknown price',
      'Subscription ' + sub.id + ' uses price ' + priceId +
      ', which is not a known fruit tier. Member NOT created — set up manually.');
    return 'skipped:unknown-price';
  }
  var customer = (sub.customer && typeof sub.customer === 'object') ? sub.customer : {};
  var email = (customer.email || '').toString().trim().toLowerCase();
  var name = (customer.name || '').toString().trim();
  var phone = (customer.phone || '').toString().trim();
  if (!email) {
    sendOnboardingAlert('Jelliibean signup with no email',
      'Subscription ' + sub.id + ' has no customer email. Member NOT created.');
    return 'skipped:no-email';
  }

  // Dedupe 1: this exact subscription already onboarded (id in DESCRIPTION).
  var bySub = findMembershipByFormula('FIND("' + sub.id + '", {DESCRIPTION})');
  if (bySub) return 'member:' + bySub.fields['UNIQUE MEMBER ID'];

  // Dedupe 2: email already a member (duplicate trial / second signup).
  var byEmail = findMembershipByFormula(
    'LOWER({MEMBERSHIP EMAIL ADDRESS})="' + email.replace(/"/g, '') + '"');
  if (byEmail) {
    sendOnboardingAlert('Possible duplicate Jelliibean signup — ' + email,
      email + ' already has Member ID ' + byEmail.fields['UNIQUE MEMBER ID'] +
      ' but a new ' + tier.fruit + ' subscription (' + sub.id + ') just started.\n\n' +
      'No second member record or welcome email was created. If this is a ' +
      'duplicate, cancel subscription ' + sub.id + ' in Stripe so they are ' +
      'not charged twice. If it is a real second seat/upgrade, set it up manually.');
    return 'duplicate-email';
  }

  // Create the member. Temporary password is emailed once and stored
  // only as its SHA-256 hash, same as manual setup.
  var preset = generatePresetPassword();
  var trialEnd = sub.trial_end ? new Date(sub.trial_end * 1000) : null;
  var renewal = sub.current_period_end ? new Date(sub.current_period_end * 1000) : trialEnd;
  var fields = {
    'MEMBERSHIP NAME': name || email,
    'MEMBERSHIP EMAIL ADDRESS': email,
    // Exact status strings in Airtable — note the trailing space.
    'STATUS': sub.status === 'trialing' ? 'FREE TRIAL 7 DAYS ' : 'ACTIVE',
    'SUBSCRIPTION PRICES': [tier.fruit.toUpperCase() + ' $' + tier.price],
    'START DATE': Utilities.formatDate(new Date(sub.created * 1000), 'America/Los_Angeles', 'yyyy-MM-dd'),
    'DASHBOARD PASSWORD': sha256hex(preset),
    'DESCRIPTION': tier.fruit + ' plan $' + tier.price + '/mo, ' + tier.leads + ' leads. ' +
      (trialEnd ? '14-day free trial ends ' + fmtDateLong(trialEnd) + '. ' : '') +
      'Stripe subscription ' + sub.id + ', customer ' + customer.id +
      '. Auto-onboarded ' + fmtDateLong(new Date()) + '.'
  };
  if (phone) fields['MEMEMBERSHIP PHONE NUMBER'] = phone; // field name is misspelled in Airtable
  if (renewal) fields['RENEWAL DATE'] = renewal.toISOString();

  // typecast:true lets Airtable add the fruit option to SUBSCRIPTION
  // PRICES the first time each tier sells (same as manual Member 9).
  var created = airtablePost('/' + BASE_ID + '/' + MEMBERSHIP_TABLE, {
    records: [{ fields: fields }],
    typecast: true
  });
  var record = created.records[0];
  var memberId = record.fields['UNIQUE MEMBER ID'];

  var qrBlob = fetchQrBlob(memberId);
  attachQrToMembership(record.id, memberId); // best-effort, never blocks the email
  sendWelcomeEmail(email, name, tier, memberId, preset, trialEnd, qrBlob);
  sendOnboardingAlert('New Jelliibean member: ' + (name || email) + ' (' + tier.fruit + ')',
    (name || email) + ' signed up for ' + tier.fruit + ' $' + tier.price + '/mo' +
    (trialEnd ? ' (free trial until ' + fmtDateLong(trialEnd) + ')' : '') +
    '. Member ID ' + memberId + '. Welcome email sent automatically.');
  return 'member:' + memberId;
}

function findMembershipByFormula(formula) {
  var data = airtableGet('/' + BASE_ID + '/' + MEMBERSHIP_TABLE +
    '?filterByFormula=' + encodeURIComponent(formula) + '&pageSize=1');
  return (data.records && data.records.length) ? data.records[0] : null;
}

function generatePresetPassword() {
  // Friendly but not guessable: Bean + 6 digits (1,000,000 combos),
  // changed by the member after first login; reset is self-service.
  var n = Math.floor(Math.random() * 900000) + 100000;
  return 'Bean' + n;
}

// ---------- QR generation ----------
// The QR encodes only https://jelliibeanapp.github.io/form.html?member=<id>
// — no personal data — so a public QR image API is safe here. Primary:
// api.qrserver.com (free, no key). Fallback: quickchart.io. If both
// fail, the welcome email still sends with the form link in the body
// and Legend gets an alert to send the QR manually.

function qrImageUrl(memberId) {
  return 'https://api.qrserver.com/v1/create-qr-code/?size=600x600&margin=16&data=' +
    encodeURIComponent(FORM_BASE_URL + memberId);
}

function fetchQrBlob(memberId) {
  var urls = [
    qrImageUrl(memberId),
    'https://quickchart.io/qr?size=600&margin=2&text=' + encodeURIComponent(FORM_BASE_URL + memberId)
  ];
  for (var i = 0; i < urls.length; i++) {
    try {
      var res = UrlFetchApp.fetch(urls[i], { muteHttpExceptions: true });
      if (res.getResponseCode() === 200) {
        return res.getBlob().setName('jelliibean-qr-member-' + memberId + '.png');
      }
    } catch (e) { /* try next provider */ }
  }
  sendOnboardingAlert('QR generation failed for Member ' + memberId,
    'Both QR providers failed. The welcome email was sent with the form ' +
    'link but no QR attachment — send Member ' + memberId + ' their QR manually.');
  return null;
}

function attachQrToMembership(recordId, memberId) {
  try {
    airtablePatch('/' + BASE_ID + '/' + MEMBERSHIP_TABLE + '/' + recordId, {
      fields: { 'BARCODE IMAGE': [{ url: qrImageUrl(memberId), filename: 'jelliibean-qr-member-' + memberId + '.png' }] }
    });
  } catch (e) {
    Logger.log('BARCODE IMAGE attach failed for Member ' + memberId + ': ' + e);
  }
}

// ---------- welcome email (approved template, Dec 14) ----------
// Sent by GmailApp as the script owner (klutchmobile@gmail.com) with
// reply-to jelliibeanapp@gmail.com, so "Cancel" replies land
// in the business inbox Legend/Jewel watch. Display name keeps it
// member-facing as Jelliibean customer service.

function sendWelcomeEmail(email, name, tier, memberId, preset, trialEnd, qrBlob) {
  var billing = trialEnd
    ? 'Billing: Your free trial runs until ' + fmtDateLong(trialEnd) +
      '. When it ends, your card is charged $' + tier.price +
      ' automatically and your plan renews monthly, unless you cancel first. ' +
      'To cancel, reply to this email with "Cancel" before your trial ends — ' +
      'or any time after. No cancellation fees. Keep this email as your ' +
      'record of the trial terms.'
    : 'Billing: Your plan renews monthly at $' + tier.price +
      ' until canceled. To cancel, reply to this email with "Cancel" any ' +
      'time and we\'ll stop your subscription. No cancellation fees.';
  var lines = [
    'Welcome to Jelliibean!',
    '',
    'Your plan: ' + tier.fruit + ' — $' + tier.price + '/month',
    '- Up to ' + tier.leads + ' leads a month',
    '- Your own personal QR code (attached)',
    '- Leads land in your email instantly',
    '- CRM dashboard to manage every lead',
    '',
    'How it works',
    '1. Put your QR code where customers can scan it: your shirt, business card, desk, or car window.',
    '2. A customer scans it and fills in the quick form.',
    '3. Their name, number, and details land in your email instantly — and in your dashboard.',
    '',
    'Your dashboard: ' + DASHBOARD_URL,
    'Log in with this email and your temporary password: ' + preset,
    'Change it after your first login. Forgot it later? Tap "Forgot your password?" and we\'ll email you a reset link.',
    '',
    'Get the app: Open the dashboard link in Safari (iPhone) or Chrome (Android), tap Share -> "Add to Home Screen."',
    '',
    'Your Member ID: ' + memberId,
    'Your lead form link: ' + FORM_BASE_URL + memberId,
    '',
    billing,
    '',
    'Questions? Just reply to this email.',
    '',
    'Stop chasing. Let them scan you.',
    '— Jelliibean customer service'
  ];
  var opts = {
    name: 'Jelliibean customer service',
    replyTo: ONBOARDING_ALERT_EMAIL
  };
  if (qrBlob) opts.attachments = [qrBlob];
  GmailApp.sendEmail(email,
    'Welcome to Jelliibean — you\'re on the ' + tier.fruit + ' plan',
    lines.join('\n'), opts);
}

function sendOnboardingAlert(subject, body) {
  try {
    GmailApp.sendEmail(ONBOARDING_ALERT_EMAIL, subject, body,
      { name: 'Jelliibean onboarding' });
  } catch (e) {
    Logger.log('Alert email failed: ' + e);
  }
}

function fmtDateLong(d) {
  return Utilities.formatDate(d, 'America/Los_Angeles', 'MMM d, yyyy');
}

// ---------- processed-subscription bookkeeping ----------

function getProcessedSubMap() {
  var raw = PropertiesService.getScriptProperties().getProperty(ONBOARDING_PROCESSED_KEY);
  return raw ? JSON.parse(raw) : {};
}

function saveProcessedSubMap(map) {
  // Keep the map small: ids older than the 2-day poll window can never
  // reappear, but entries are tiny; prune only past ~500.
  var keys = Object.keys(map);
  if (keys.length > 500) {
    keys.slice(0, keys.length - 500).forEach(function (k) { delete map[k]; });
  }
  PropertiesService.getScriptProperties().setProperty(ONBOARDING_PROCESSED_KEY, JSON.stringify(map));
}

// ---------- dry-run test (no writes, no email) ----------
// Run from the editor before enabling the trigger: lists what the
// poller sees and what it WOULD do for each recent subscription.

function testOnboardingDryRun() {
  var subs = fetchRecentStripeSubscriptions();
  var processed = getProcessedSubMap();
  Logger.log('Recent subscriptions: ' + subs.length);
  subs.forEach(function (sub) {
    var item = sub.items && sub.items.data && sub.items.data[0];
    var priceId = item && item.price && item.price.id;
    var tier = FRUIT_TIERS_BY_PRICE[priceId];
    var email = sub.customer && sub.customer.email;
    Logger.log(sub.id + ' | ' + sub.status + ' | ' + (tier ? tier.fruit : 'UNKNOWN ' + priceId) +
      ' | ' + email + ' | processed=' + (processed[sub.id] || 'no'));
  });
}
