// Jelliibean lead email + lead form — free bridge until the paid plan.
//
// Architecture (Dec 2, 2026):
// - The lead form lives HERE (doGet serves it). A member's QR opens
//   this web app with ?member=<Member ID>.
// - A customer submits -> submitLead (google.script.run) -> the script
//   writes the lead to Airtable, uploads any photos to the IMAGES field,
//   and emails the lead to the member instantly via Gmail.
// - The hourly checkNewLeads() poll stays as a safety net: any lead whose
//   email failed gets picked up within the hour.
//
// PENDING DEPLOY (Version 5, written Dec 2 ~17:50 PST, NOT deployed yet —
// needs the editor sign-in): photo fix. The Dec 2 photo test hung because
// File objects passed through google.script.run never reach the server
// (button stuck on "Sending..." 18 min; Airtable check confirmed NO
// "Photo Test" record was ever created, so nothing was emailed and there
// is no duplicate to worry about). The form now reads photos with
// FileReader into base64 {name, type, data} and the server decodes them
// via imageToBlob(); a 2-minute client timeout re-enables Submit with a
// plain message instead of sitting stuck forever.
//
// Dec 2 ~18:17 PST — OWNER'S CALL: the photo upload is TAKEN OUT of the
// form for now (the Images input is removed; the form always submits with
// images=[]). The base64 FileReader fix + imageToBlob + upload code STAYS
// in this file, dormant, so photos can be re-enabled later just by
// restoring the Images input and the fileList block. Until then, photos
// can still come in through the OLD Airtable lead form (its IMAGES upload
// is native Airtable and works).
//
// DEPLOYED as Version 6, Dec 2 ~18:21 PST: member dashboard + LOGIN.
// doGet serves ?dashboard=<Member ID>, listing that member's own leads
// newest-first (name, phone, email, address, vehicle, trade-in, test drive
// only when requested, received date). The lead email includes a
// "View your dashboard: <short link>" line under the "saved in
// your dashboard" line (only when a Member ID is known). The dashboard
// link opens a LOGIN page: members log in with their membership email
// + a preset password, then change it to their own on the dashboard.
// Passwords are stored only as a SHA-256 hash in a new MEMBERSHIP field
// "DASHBOARD PASSWORD" (field must be ADDED in Airtable at deploy time;
// until it exists, login answers "not set up yet"). A login issues a
// 24-hour session token (Script Cache); the Member ID alone no longer
// opens anyone's leads. Editor helper setMemberPassword(email, password)
// sets a preset (run it, then tell the member the preset in the welcome
// email). This is a simple lock for the free bridge, not bank-grade auth;
// each dashboard load costs 2 Airtable calls against the 1,000/month
// free cap, and each login costs 1 more.
//
// DEPLOYED as Version 7, Dec 2 ~19:05 PST: dashboard links in
// lead emails are SHORT — dashboardUrlFor() builds is.gd/jelliibean<id>
// (creating the alias on the fly if it does not exist yet) instead of the
// long script URL. Member 8's short link (is.gd/jelliibean8) was verified
// Dec 2 ~18:48 PST (301 to /exec?dashboard=8). Verified end to end
// Dec 2 ~19:06 PST ("Short Link Test", record recCORG3ppmmjt2wI).
//
// DEPLOYED as Version 8, Dec 2 ~19:39 PST: JSON API live on the same
// deployment/URL; ping test PASSED in a signed-in browser (HTTP 200,
// {"ok":true}) — the GitHub Pages frontend can reach the script.
//
// Version 9 (DEPLOYED Dec 2 ~20:00 PST): dashboardData returns the full
// lead (added mileage, VIN, notes, request notes); dispatchApi exposes a
// logout action; dashboardUrlFor points at the GitHub Pages dashboard on
// the cleaning site with is.gd/jelliibean_dash<id> short links (the old
// is.gd/jelliibean<id> aliases keep pointing at the /exec dashboard page
// as backup — they cannot be repointed).
//
// Version 10 (written Dec 2 ~20:08 PST, updated ~20:19 PST, DEPLOYED Dec 2
// ~20:44 PST): Jelliibean gets its OWN site — form + dashboard move to the new
// GitHub account jelliibeanapp (jelliibeanapp.github.io), separate from the
// cleaning business site and its legendcleaning account. ("jelliibean" was
// already taken on GitHub; the owner picked jelliibeanapp Dec 2 ~20:21 PST.)
// dashboardUrlFor now points at the new dashboard URL with is.gd/jb_dash<id>
// short links (the is.gd/jelliibean_dash<id> aliases keep pointing at the
// cleaning-site dashboard page as backup — they cannot be repointed).
// doPost parses a JSON body whatever its content type and dispatches on
// `action` (ping / submitLead / login / dashboard / changePassword);
// doGet answers ?action=... with JSON the same way. The HTML form,
// dashboard and login pages stay live as backup. The frontend posts with
// Content-Type: text/plain (a simple request — no CORS preflight, which
// Apps Script does not answer); ContentService replies carry
// Access-Control-Allow-Origin: *. Login failures return one generic
// error so the API never leaks whether an email exists.
// - Airtable access: a personal access token in Script Properties as
//   AIRTABLE_TOKEN (never in this file). It needs data.records:read AND
//   data.records:write, access to the "JelliiBean CRM" base only.
// - API budget: ~1 list call per hour for the poll (~720/month) + 1 create
//   + 1 member lookup per lead (+1 per photo). Inside Airtable Free's
//   1,000 calls/month for the first ~100 leads/month with photos, ~280
//   without. The paid plan is the long-term answer.
//
// The doPost webhook endpoint is kept as-is (unused for now, handy later).

var BASE_ID = 'appfhi1hYsodpucn1';
var LEADS_TABLE = 'tblaV45S8IrBkNKEB';
var MEMBERSHIP_TABLE = 'tblaSzoO6S7i7vJrS';
var LEADS_IMAGES_FIELD_ID = 'fldsQ72iSFsjhky0D';
var AIRTABLE_API = 'https://api.airtable.com/v0';
var AIRTABLE_CONTENT_API = 'https://content.airtable.com/v0';

// ---------- shared email sender (used by doPost, submitLead, poller) ----------

function sendLeadEmail(d) {
  return sendLeadEmailInternal(d, null);
}

// Dashboard link: one short typeable link per member, is.gd/jb_dash<id>
// (owner-approved Dec 2 ~18:50 PST; the jb_dash pattern is new in
// Version 10 — the old is.gd/jelliibean_dash<id> aliases point at the
// cleaning-site dashboard page and cannot be repointed, so they stay live
// as backup). Tries to create the alias on the fly so new members get one
// automatically; if creation fails (e.g. the alias already exists), the
// pattern URL is still correct and is used as-is.
function dashboardUrlFor(memberId) {
  var shortUrl = 'https://is.gd/jb_dash' + memberId;
  try {
    var res = UrlFetchApp.fetch(
      'https://is.gd/create.php?format=simple&shorturl=jb_dash' + memberId +
      '&url=' + encodeURIComponent('https://jelliibeanapp.github.io/dashboard.html?member=' + memberId),
      { muteHttpExceptions: true });
    var body = (res.getContentText() || '').trim();
    if (body.indexOf('https://is.gd/') === 0) return body;
  } catch (e) { /* fall through to the pattern URL */ }
  return shortUrl;
}

function sendLeadEmailInternal(d, blobs) {
  var to = (d.memberEmail || '').toString().trim();
  if (!to) return { ok: false, error: 'missing memberEmail' };
  var lines = [
    'You got a new lead from your QR code!',
    '',
    'CUSTOMER NAME: ' + (d.customerName || ''),
    'PHONE NUMBER: ' + (d.customerPhone || ''),
    'EMAIL: ' + (d.customerEmail || ''),
    'ADDRESS: ' + (d.address || ''),
    'VEHICLE OF INTEREST: ' + (d.vehicleOfInterest || ''),
    'PAYMENT TYPE: ' + (d.paymentType || ''),
    'VEHICLE PRICE: ' + (d.vehiclePrice === '' || d.vehiclePrice == null ? '' : '$' + d.vehiclePrice),
    'DOWN PAYMENT: ' + (d.downPayment === '' || d.downPayment == null ? '' : '$' + d.downPayment),
    'TRADE-IN VALUE: ' + (d.tradeValue === '' || d.tradeValue == null ? '' : '$' + d.tradeValue),
    'DESIRED TERM MONTHS: ' + (d.desiredTermMonths || ''),
    'ESTIMATED APR: ' + (d.estimatedApr === '' || d.estimatedApr == null ? '' : d.estimatedApr + '%'),
    'YEAR: ' + (d.year || ''),
    'MAKE: ' + (d.make || ''),
    'MODEL: ' + (d.model || ''),
    'MILEAGE: ' + (d.mileage || ''),
    'VIN: ' + (d.vin || ''),
    'TEST DRIVE REQUEST: ' + (d.testDriveRequest || ''),
    'TEST DRIVE DATE / TIME: ' + (d.testDriveDateTime || ''),
    'NOTES: ' + (d.notes || ''),
    'REQUEST NOTES: ' + (d.requestNotes || ''),
    'SPECIAL REQUEST: ' + (d.specialRequest || ''),
    'REQUESTED AT: ' + (d.requestedAt || ''),
    '',
    'This lead is saved in your Jelliibean dashboard.',
    ''
  ];
  if (d.memberId) {
    lines.push('View your dashboard: ' + dashboardUrlFor(d.memberId));
    lines.push('');
  }
  lines.push('— Jelliibean Customer Service');
  // Display name so lead emails show as Jelliibean, not the script
  // owner's personal account name (matches reset/welcome emails).
  var opts = { name: 'Jelliibean' };
  if (blobs && blobs.length) opts.attachments = blobs;
  GmailApp.sendEmail(to, 'New lead from your Jelliibean QR code', lines.join('\n'), opts);
  return { ok: true, to: to };
}

function doPost(e) {
  try {
    // JSON API (phase 1): the static frontend on GitHub Pages posts JSON
    // with Content-Type: text/plain (a simple request — no CORS preflight,
    // which Apps Script does not answer). Parse the body as JSON whatever
    // the content type says; if it carries an `action`, dispatch on it.
    var body = (e.postData && e.postData.contents) || '';
    if (body) {
      try {
        var api = JSON.parse(body);
        if (api && typeof api === 'object' && typeof api.action === 'string') {
          return jsonOut(dispatchApi(api));
        }
      } catch (parseErr) { /* not JSON — fall through to the branches below */ }
    }
    var type = (e.postData && e.postData.type) || '';
    if (type.indexOf('application/json') !== -1) {
      var d = JSON.parse(e.postData.contents);
      return jsonOut(sendLeadEmail(d));
    }
    // Plain HTML form post (no-JS fallback): fields arrive in e.parameter.
    var p = e.parameter || {};
    if (p.testDriveDate && p.testDriveTime) {
      var t24 = to24hServer(p.testDriveTime);
      if (t24) p.testDriveDateTime = p.testDriveDate + 'T' + t24 + ':00';
    }
    var result = handleLeadSubmission(p);
    if (result.ok) {
      return ContentService.createTextOutput('<h1>Thank you!</h1><p>Your information has been sent.</p>');
    }
    return ContentService.createTextOutput('<h1>Something went wrong</h1><p>' + escapeHtml(result.error || 'Please try again.') + '</p>');
  } catch (err) {
    return jsonOut({ ok: false, error: String(err) });
  }
}

function doGet(e) {
  var params = (e && e.parameter) || {};
  // JSON API (phase 1): ?action=... answers with JSON, same actions as
  // the doPost API. The HTML pages below stay as the fallback.
  if (params.action) {
    return jsonOut(dispatchApi(params));
  }
  if ('dashboard' in params) {
    var dashId = (params.dashboard || '').toString().replace(/[^0-9]/g, '');
    var token = (params.token || '').toString();
    var sessionMember = token ? sessionMemberId(token) : '';
    if (sessionMember) {
      return HtmlService.createHtmlOutput(dashboardHtml(sessionMember, token))
        .setTitle('Your Jelliibean Dashboard')
        .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
    }
    return HtmlService.createHtmlOutput(loginHtml(dashId))
      .setTitle('Log in — Jelliibean')
      .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
  }
  var rawMember = params.member || params['prefill_Member ID'] || '';
  var memberId = (rawMember || '').toString().replace(/[^0-9]/g, '');
  return HtmlService.createHtmlOutput(leadFormHtml(memberId))
    .setTitle('Customer Submission Form')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// ---------- JSON API (phase 1: static frontend on GitHub Pages) ----------
// The frontend posts JSON with Content-Type: text/plain and dispatches on
// `action`. Reuses the existing handlers wherever possible; this section
// adds no new Airtable logic, only JSON-shaped wrappers around it.

function dispatchApi(api) {
  var action = api.action;
  if (action === 'ping') return { ok: true };
  if (action === 'submitLead') {
    try { return handleLeadSubmission(api); }
    catch (err) { return { ok: false, error: String(err) }; }
  }
  if (action === 'login') {
    var r = loginMember(api.email, api.password);
    // One generic error for every failure: never leak whether the email
    // exists, whether the login is set up, or whether the password was
    // the wrong part.
    if (!r.ok) return { ok: false, error: 'Email or password is wrong.' };
    var rec = memberRecord(r.memberId);
    return { ok: true, token: r.token, memberId: r.memberId, memberName: rec ? (rec['MEMBERSHIP NAME'] || '') : '' };
  }
  if (action === 'dashboard') {
    var memberId = sessionMemberId(api.token);
    if (!memberId) return { ok: false, error: 'login' };
    return dashboardData(memberId);
  }
  if (action === 'changePassword') {
    try { return changePassword(api.token, api.currentPw, api.newPw); }
    catch (err) { return { ok: false, error: String(err) }; }
  }
  if (action === 'logout') {
    try { return logoutMember(api.token); }
    catch (err) { return { ok: false, error: String(err) }; }
  }
  if (action === 'requestReset') {
    try { return requestPasswordReset(api.email); }
    catch (err) { return { ok: false, error: 'Something went wrong. Please try again.' }; }
  }
  if (action === 'resetPassword') {
    try { return resetPasswordWithToken(api.token, api.newPw); }
    catch (err) { return { ok: false, error: 'Something went wrong. Please try again.' }; }
  }
  if (action === 'updateLead') {
    try { return updateLead(api.token, api.leadId, api.status, api.memberNotes); }
    catch (err) { return { ok: false, error: 'Something went wrong. Please try again.' }; }
  }
  // Dec 24, 2026 add-ons (customer/listings/referral/finance/dealer CRM/
  // routing/analytics): action name = function name, defined in the
  // companion .gs files. Without these lines every add-on action
  // (incl. list.html submitListing) returns 'Unknown action.'
  if (action === 'adminStats') return adminStats(api);
  if (action === 'carReferralUpdate') return carReferralUpdate(api);
  if (action === 'carReferralsList') return carReferralsList(api);
  if (action === 'crmConfigList') return crmConfigList(api);
  if (action === 'crmConfigUpdate') return crmConfigUpdate(api);
  if (action === 'crmDeliveriesList') return crmDeliveriesList(api);
  if (action === 'crmRouteLead') return crmRouteLead(api);
  if (action === 'crmRoutePreview') return crmRoutePreview(api);
  if (action === 'crmRouteUnassigned') return crmRouteUnassigned(api);
  if (action === 'crmSendLead') return crmSendLead(api);
  if (action === 'crmTestPayload') return crmTestPayload(api);
  if (action === 'customerLeadQuoteSend') return customerLeadQuoteSend(api);
  if (action === 'customerLeadUpdate') return customerLeadUpdate(api);
  if (action === 'customerLeadsList') return customerLeadsList(api);
  if (action === 'dealerAccountCreate') return dealerAccountCreate(api);
  if (action === 'dealerAccountUpdate') return dealerAccountUpdate(api);
  if (action === 'dealerAccountsList') return dealerAccountsList(api);
  if (action === 'dealerActivityCreate') return dealerActivityCreate(api);
  if (action === 'dealerActivityList') return dealerActivityList(api);
  if (action === 'dealerAppointmentCreate') return dealerAppointmentCreate(api);
  if (action === 'dealerAppointmentList') return dealerAppointmentList(api);
  if (action === 'dealerAppointmentUpdate') return dealerAppointmentUpdate(api);
  if (action === 'dealerAssignLead') return dealerAssignLead(api);
  if (action === 'dealerChangePassword') return dealerChangePassword(api);
  if (action === 'dealerCrmConfig') return dealerCrmConfig(api);
  if (action === 'dealerCrmConfigUpdate') return dealerCrmConfigUpdate(api);
  if (action === 'dealerCrmDashboard') return dealerCrmDashboard(api);
  if (action === 'dealerCrmSendLead') return dealerCrmSendLead(api);
  if (action === 'dealerDealCreate') return dealerDealCreate(api);
  if (action === 'dealerDealList') return dealerDealList(api);
  if (action === 'dealerDealUpdate') return dealerDealUpdate(api);
  if (action === 'dealerInventoryCreate') return dealerInventoryCreate(api);
  if (action === 'dealerInventoryList') return dealerInventoryList(api);
  if (action === 'dealerInventoryUpdate') return dealerInventoryUpdate(api);
  if (action === 'dealerLeadAssignUser') return dealerLeadAssignUser(api);
  if (action === 'dealerLeadCreate') return dealerLeadCreate(api);
  if (action === 'dealerLeadUpdate') return dealerLeadUpdate(api);
  if (action === 'dealerLogin') return dealerLogin(api);
  if (action === 'dealerLogout') return dealerLogout(api);
  if (action === 'dealerNamesList') return dealerNamesList(api);
  if (action === 'dealerQueue') return dealerQueue(api);
  if (action === 'dealerRegister') return dealerRegister(api);
  if (action === 'dealerReports') return dealerReports(api);
  if (action === 'dealerRequestReset') return dealerRequestReset(api);
  if (action === 'dealerResetPassword') return dealerResetPassword(api);
  if (action === 'dealerTaskCreate') return dealerTaskCreate(api);
  if (action === 'dealerTaskList') return dealerTaskList(api);
  if (action === 'dealerTaskUpdate') return dealerTaskUpdate(api);
  if (action === 'dealerUserCreate') return dealerUserCreate(api);
  if (action === 'dealerUserUpdate') return dealerUserUpdate(api);
  if (action === 'dealerUsersList') return dealerUsersList(api);
  if (action === 'financeLeadUpdate') return financeLeadUpdate(api);
  if (action === 'financeLeadsList') return financeLeadsList(api);
  if (action === 'listingUpdate') return listingUpdate(api);
  if (action === 'listingsAdminList') return listingsAdminList(api);
  if (action === 'listingsImport') return listingsImport(api);
  if (action === 'listingsList') return listingsList(api);
  if (action === 'submitCarInterest') return submitCarInterest(api);
  if (action === 'submitCustomerLead') return submitCustomerLead(api);
  if (action === 'submitFinanceLead') return submitFinanceLead(api);
  if (action === 'submitListing') return submitListing(api);
  if (action === 'analyticsTrack') return analyticsTrack(api);
  if (action === 'analyticsStats') return analyticsStats(api);
  return { ok: false, error: 'Unknown action.' };
}

// One membership record's fields by UNIQUE MEMBER ID, or null.
function memberRecord(memberId) {
  var data = airtableGet('/' + BASE_ID + '/' + MEMBERSHIP_TABLE + '?filterByFormula=' + encodeURIComponent('{UNIQUE MEMBER ID}=' + memberId) + '&pageSize=1');
  if (data.records && data.records.length) return data.records[0].fields || null;
  return null;
}

// ---------- finance / cash lead fields (Dec 16) ----------
// Clean Airtable fields (to create in LEADS): PAYMENT TYPE (single
// select: Finance / Cash / Not sure yet), VEHICLE PRICE, DOWN PAYMENT,
// TRADE-IN VALUE, DESIRED TERM MONTHS, ESTIMATED APR (all number).
// Until those fields exist, handleLeadSubmission falls back to a
// structured FINANCE INFO line in REQUEST NOTES so no lead is lost,
// and leadFinanceFields parses it back for the dashboard/email.

function financeNumber(v) {
  if (v == null || v === '') return null;
  var n = parseFloat(String(v).replace(/[^0-9.\-]/g, ''));
  return (isNaN(n) || n < 0) ? null : n;
}

function sanitizeFinance(d) {
  var paymentType = (d.paymentType || '').toString().trim();
  if (['Finance', 'Cash', 'Not sure yet'].indexOf(paymentType) < 0) paymentType = '';
  var fin = {
    paymentType: paymentType,
    vehiclePrice: financeNumber(d.vehiclePrice),
    downPayment: financeNumber(d.downPayment),
    tradeValue: financeNumber(d.tradeValue),
    desiredTermMonths: paymentType === 'Cash' ? null : financeNumber(d.desiredTermMonths),
    estimatedApr: paymentType === 'Cash' ? null : financeNumber(d.estimatedApr)
  };
  return fin;
}

function financeInfoLine(fin) {
  var parts = [];
  if (fin.paymentType) parts.push('Payment: ' + fin.paymentType);
  if (fin.vehiclePrice != null) parts.push('Vehicle price: $' + fin.vehiclePrice);
  if (fin.downPayment != null) parts.push('Down payment: $' + fin.downPayment);
  if (fin.tradeValue != null) parts.push('Trade-in value: $' + fin.tradeValue);
  if (fin.desiredTermMonths != null) parts.push('Term: ' + fin.desiredTermMonths + ' months');
  if (fin.estimatedApr != null) parts.push('APR: ' + fin.estimatedApr + '%');
  return parts.length ? 'FINANCE INFO: ' + parts.join('; ') : '';
}

function parseFinanceInfo(text) {
  var out = {};
  var m = String(text || '').match(/FINANCE INFO:\s*([^\n]+)/);
  if (!m) return out;
  m[1].split(';').forEach(function (part) {
    var kv = part.split(':');
    if (kv.length < 2) return;
    var label = kv[0].trim().toLowerCase();
    var value = kv.slice(1).join(':').trim();
    if (label === 'payment') out.paymentType = value;
    else if (label === 'vehicle price') out.vehiclePrice = financeNumber(value);
    else if (label === 'down payment') out.downPayment = financeNumber(value);
    else if (label === 'trade-in value') out.tradeValue = financeNumber(value);
    else if (label === 'term') out.desiredTermMonths = financeNumber(value);
    else if (label === 'apr') out.estimatedApr = financeNumber(value);
  });
  return out;
}

function cleanRequestNotes(text) {
  return String(text || '').replace(/\n?FINANCE INFO:[^\n]*/, '').trim();
}

// Finance values for one LEADS record: clean fields win, FINANCE INFO
// fallback line fills any gaps.
function leadFinanceFields(f) {
  var parsed = parseFinanceInfo(f['REQUEST NOTES']);
  function pick(field, key) {
    if (f[field] != null && f[field] !== '') return f[field];
    return parsed[key] != null ? parsed[key] : '';
  }
  return {
    paymentType: pick('PAYMENT TYPE', 'paymentType'),
    vehiclePrice: pick('VEHICLE PRICE', 'vehiclePrice'),
    downPayment: pick('DOWN PAYMENT', 'downPayment'),
    tradeValue: pick('TRADE-IN VALUE', 'tradeValue'),
    desiredTermMonths: pick('DESIRED TERM MONTHS', 'desiredTermMonths'),
    estimatedApr: pick('ESTIMATED APR', 'estimatedApr')
  };
}

// Same member + leads the HTML dashboard shows, as JSON: newest first,
// plan from SUBSCRIPTION PRICES, lead count included.
function dashboardData(memberId) {
  try {
    var member = memberRecord(memberId);
    if (!member) return { ok: false, error: 'Member not found.' };
    var ldata = airtableGet('/' + BASE_ID + '/' + LEADS_TABLE + '?filterByFormula=' + encodeURIComponent('{Member ID}=' + memberId) + '&sort%5B0%5D%5Bfield%5D=' + encodeURIComponent('REQUESTED AT') + '&sort%5B0%5D%5Bdirection%5D=desc&pageSize=100');
    var leads = (ldata.records || []).map(function (rec) {
      var f = rec.fields || {};
      var tradeIn = [f['YEAR'] || '', f['MAKE'] || '', f['MODEL'] || ''].join(' ').replace(/ +/g, ' ').trim();
      var fin = leadFinanceFields(f);
      return {
        id: rec.id,
        status: f['LEAD STATUS'] || 'New',
        memberNotes: f['MEMBER NOTES'] || '',
        name: f['CUSTOMER NAME'] || 'Unnamed lead',
        phone: f['PHONE NUMBER'] || '',
        email: f['EMAIL'] || '',
        address: f['ADDRESS'] || '',
        vehicle: f['VEHICLE OF INTEREST'] || '',
        tradeIn: tradeIn,
        testDrive: f['TEST DRIVE REQUEST'] ? ('Requested' + (f['TEST DRIVE DATE / TIME'] ? ' — ' + fmtDate(f['TEST DRIVE DATE / TIME']) : '')) : '',
        mileage: f['MILEAGE'] || '',
        vin: f['VIN'] || '',
        notes: f['NOTES'] || '',
        requestNotes: cleanRequestNotes(f['REQUEST NOTES']),
        paymentType: fin.paymentType,
        vehiclePrice: fin.vehiclePrice,
        downPayment: fin.downPayment,
        tradeValue: fin.tradeValue,
        desiredTermMonths: fin.desiredTermMonths,
        estimatedApr: fin.estimatedApr,
        received: fmtDate(f['REQUESTED AT'] || rec.createdTime)
      };
    });
    var plan = (member['SUBSCRIPTION PRICES'] && member['SUBSCRIPTION PRICES'][0]) || '';
    return { ok: true, member: { name: member['MEMBERSHIP NAME'] || '', plan: String(plan).trim(), leadCount: leads.length }, leads: leads };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function to24hServer(t) {
  var m = String(t).match(/^(\d+):(\d+)(am|pm)$/i);
  if (!m) return null;
  var h = parseInt(m[1], 10);
  if (m[3].toLowerCase() === 'pm' && h !== 12) h += 12;
  if (m[3].toLowerCase() === 'am' && h === 12) h = 0;
  return ('0' + h).slice(-2) + ':' + m[2];
}

// Turn one submitted image into a server-side Blob, or null to skip it.
// Accepts a Blob directly, or {name, type, data} where data is a data URL
// or raw base64 string (the form's FileReader path). Passing File objects
// straight through google.script.run HANGS the call (Dec 2 photo test:
// button stuck on "Sending..." 18 min, no lead record ever created), so
// the form always sends base64 text now.
function imageToBlob(img) {
  if (!img) return null;
  if (img.getBytes) {
    var raw = img.getBytes();
    if (raw.length > 0 && raw.length <= 5 * 1024 * 1024) return img;
    return null;
  }
  if (img.data) {
    var b64 = String(img.data);
    var comma = b64.indexOf(',');
    if (comma !== -1) b64 = b64.substring(comma + 1);
    var bytes = Utilities.base64Decode(b64);
    if (bytes.length > 0 && bytes.length <= 5 * 1024 * 1024) {
      return Utilities.newBlob(bytes, img.type || 'image/jpeg', img.name || 'photo.jpg');
    }
  }
  return null;
}

// ---------- lead form (served by doGet) ----------

function timeOptionsHtml() {
  var opts = ['<option value="">-- Select a time --</option>'];
  for (var h = 0; h < 24; h++) {
    for (var m = 0; m < 60; m += 30) {
      var hour12 = h % 12 === 0 ? 12 : h % 12;
      var ampm = h < 12 ? 'am' : 'pm';
      var label = hour12 + ':' + (m === 0 ? '00' : '30') + ampm;
      opts.push('<option value="' + label + '">' + label + '</option>');
    }
  }
  return opts.join('');
}

function leadFormHtml(memberId) {
  var actionUrl = ScriptApp.getService().getUrl();
  var html = '<!DOCTYPE html><html><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>Customer Submission Form</title><style>' +
    'body{font-family:Arial,Helvetica,sans-serif;background:#f4f4f4;color:#222;margin:0;padding:16px;}' +
    '.wrap{max-width:560px;margin:0 auto;background:#fff;border-radius:12px;padding:24px;box-shadow:0 2px 8px rgba(0,0,0,.08);}' +
    '.brand{font-size:28px;font-weight:bold;color:#2f9e44;text-align:center;}' +
    '.brand span{color:#f08c00;}' +
    'h1{font-size:20px;text-align:center;margin:8px 0 20px;}' +
    'h2{font-size:16px;color:#2f9e44;border-bottom:2px solid #2f9e44;padding-bottom:4px;margin:24px 0 12px;}' +
    'label{display:block;font-weight:bold;font-size:14px;margin:12px 0 4px;}' +
    'label .req{color:#d00;}' +
    'input[type=text],input[type=email],input[type=tel],input[type=date],input[type=number],select,textarea{width:100%;box-sizing:border-box;padding:10px;font-size:16px;border:1px solid #ccc;border-radius:6px;margin-top:4px;}' +
    'textarea{resize:vertical;}' +
    '.help{display:block;font-weight:normal;font-size:12px;color:#666;margin-top:4px;}' +
    '.check{font-weight:normal;}' +
    '.check input{width:auto;margin-right:8px;}' +
    'button{width:100%;background:#f08c00;color:#fff;border:0;border-radius:8px;padding:14px;font-size:18px;font-weight:bold;margin-top:24px;cursor:pointer;}' +
    'button:disabled{background:#ccc;cursor:default;}' +
    '#status{margin-top:16px;font-size:15px;text-align:center;}' +
    '#status.err{color:#d00;}' +
    '</style></head><body><div class="wrap">' +
    '<div class="brand">Jellii<span>bean</span></div>' +
    '<h1>CUSTOMER SUBMISSION FORM</h1>' +
    '<form id="leadForm" method="post" action="' + actionUrl + '">' +
    '<label>Customer Name <span class="req">*</span><input id="customerName" name="customerName" type="text" required></label>' +
    '<label>Email<input id="email" name="email" type="email"></label>' +
    '<label>Phone Number <span class="req">*</span><input id="phoneNumber" name="phoneNumber" type="tel" required></label>' +
    '<label>Address <span class="req">*</span><input id="address" name="address" type="text" required></label>' +
    '<h2>Trade-in Information</h2>' +
    '<label>Vehicle Identification Number (VIN)<input id="vin" name="vin" type="text"></label>' +
    '<label>Year<input id="year" name="year" type="text" inputmode="numeric"></label>' +
    '<label>Mileage<input id="mileage" name="mileage" type="text" inputmode="numeric"></label>' +
    '<label>Make<input id="make" name="make" type="text"></label>' +
    '<label>Model<input id="model" name="model" type="text"></label>' +
    '<label>Estimated Trade-in Value ($)<input id="tradeValue" name="tradeValue" type="number" min="0" step="any" inputmode="decimal"></label>' +
    '<label>Notes<textarea id="notes" name="notes" rows="3"></textarea><span class="help">Please describe any damages or any records of the vehicle (optional)</span></label>' +
    '<h2>Finance / Cash</h2>' +
    '<span class="help">Optional &mdash; helps your salesperson prepare your numbers before you talk.</span>' +
    '<label>How do you plan to pay?<select id="paymentType" name="paymentType"><option value="">-- Select --</option><option value="Finance">Finance</option><option value="Cash">Cash</option><option value="Not sure yet">Not sure yet</option></select></label>' +
    '<label>Vehicle Price / Budget ($)<input id="vehiclePrice" name="vehiclePrice" type="number" min="0" step="any" inputmode="decimal"></label>' +
    '<label>Down Payment ($)<input id="downPayment" name="downPayment" type="number" min="0" step="any" inputmode="decimal"></label>' +
    '<label>Desired Term<select id="desiredTermMonths" name="desiredTermMonths"><option value="">-- Select --</option><option value="3">3 months</option><option value="6">6 months</option><option value="9">9 months</option><option value="12">12 months</option><option value="24">24 months</option><option value="36">36 months</option><option value="48">48 months</option><option value="60">60 months</option><option value="72">72 months</option></select></label>' +
    '<label>Estimated APR (%)<input id="estimatedApr" name="estimatedApr" type="number" min="0" step="any" inputmode="decimal"><span class="help">Only if you know it &mdash; leave blank if not.</span></label>' +
    '<h2>Test-Drive Appointment Request</h2>' +
    '<label class="check"><input id="testDriveRequest" name="testDriveRequest" type="checkbox"> Test Drive Request</label>' +
    '<span class="help">Tell us which vehicle(s) you are interested in. You may also request a test drive and specify your preferred appointment time. If you are interested in an incoming unit (not yet available), please specify.</span>' +
    '<label>Test Drive Date<input id="testDriveDate" name="testDriveDate" type="date"></label>' +
    '<label>Test Drive Time<select id="testDriveTime" name="testDriveTime">' + timeOptionsHtml() + '</select></label>' +
    '<label>Vehicle of Interest<input id="vehicleOfInterest" name="vehicleOfInterest" type="text"><span class="help">Vin number or stock number (optional)</span></label>' +
    '<label>Request Notes<input id="requestNotes" name="requestNotes" type="text"><span class="help">Add any additional notes or special requests related to your vehicle interest or test drive.</span></label>' +
    '<label>Member ID<input id="memberId" name="memberId" type="text" inputmode="numeric" value="' + memberId + '"></label>' +
    '<button id="submitBtn" type="submit">Submit</button>' +
    '<div id="status"></div>' +
    '</form></div>' +
    '<script>' +
    'function to24h(t){var m=t.match(/^(\\d+):(\\d+)(am|pm)$/);if(!m)return null;var h=parseInt(m[1],10);if(m[3]==="pm"&&h!==12)h+=12;if(m[3]==="am"&&h===12)h=0;return ("0"+h).slice(-2)+":"+m[2];}' +
    'function showError(msg){var s=document.getElementById("status");s.className="err";s.textContent=msg;var b=document.getElementById("submitBtn");b.disabled=false;b.textContent="Submit";}' +
    'document.getElementById("leadForm").addEventListener("submit",function(e){' +
    'e.preventDefault();' +
    'var btn=document.getElementById("submitBtn");btn.disabled=true;btn.textContent="Sending...";' +
    'var dateVal=document.getElementById("testDriveDate").value;' +
    'var timeVal=document.getElementById("testDriveTime").value;' +
    'var testDriveDateTime="";' +
    'if(dateVal&&timeVal){var t24=to24h(timeVal);if(t24){testDriveDateTime=new Date(dateVal+"T"+t24+":00").toISOString();}}' +
    'var fileList=[];' +
    'function sendPayload(images){' +
    'var payload={customerName:document.getElementById("customerName").value,' +
    'email:document.getElementById("email").value,' +
    'phoneNumber:document.getElementById("phoneNumber").value,' +
    'address:document.getElementById("address").value,' +
    'vin:document.getElementById("vin").value,' +
    'year:document.getElementById("year").value,' +
    'mileage:document.getElementById("mileage").value,' +
    'make:document.getElementById("make").value,' +
    'model:document.getElementById("model").value,' +
    'notes:document.getElementById("notes").value,' +
    'testDriveRequest:document.getElementById("testDriveRequest").checked,' +
    'testDriveDateTime:testDriveDateTime,' +
    'vehicleOfInterest:document.getElementById("vehicleOfInterest").value,' +
    'requestNotes:document.getElementById("requestNotes").value,' +
    'paymentType:document.getElementById("paymentType").value,' +
    'vehiclePrice:document.getElementById("vehiclePrice").value,' +
    'downPayment:document.getElementById("downPayment").value,' +
    'tradeValue:document.getElementById("tradeValue").value,' +
    'desiredTermMonths:document.getElementById("desiredTermMonths").value,' +
    'estimatedApr:document.getElementById("estimatedApr").value,' +
    'memberId:document.getElementById("memberId").value,' +
    'images:images};' +
    'var responded=false;' +
    'setTimeout(function(){if(!responded){showError("This is taking longer than usual. Please tap Submit again.");}},120000);' +
    'google.script.run.withSuccessHandler(function(res){responded=true;' +
    'if(res&&res.ok){document.getElementById("leadForm").innerHTML="<h2>Thank you!</h2><p>Your information has been sent. The salesperson will be in touch soon.</p>";}' +
    'else{showError((res&&res.error)||"Something went wrong. Please try again.");}' +
    '}).withFailureHandler(function(err){responded=true;showError(err&&err.message?err.message:"Something went wrong. Please try again.");}).submitLead(payload);' +
    '}' +
    'if(fileList.length===0){sendPayload([]);}' +
    '});' +
    '</script></body></html>';
  return html;
}

// ---------- member login (email + password, free version) ----------
// Members log in with their membership email and a preset password, which
// they change to their own on the dashboard. Passwords are stored only as
// a SHA-256 hash in the MEMBERSHIP "DASHBOARD PASSWORD" field — never plain
// text. A login issues a 24-hour session token (Script Cache); the token
// is what opens the dashboard, so the Member ID alone no longer does.
// This is a simple lock for the free bridge, not bank-grade auth.

function sha256hex(s) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(s));
  var hex = '';
  for (var i = 0; i < bytes.length; i++) {
    var v = bytes[i] < 0 ? bytes[i] + 256 : bytes[i];
    hex += ('0' + v.toString(16)).slice(-2);
  }
  return hex;
}

function sessionMemberId(token) {
  if (!token) return '';
  var v = CacheService.getScriptCache().get('DASH_' + token);
  return v || '';
}

function loginHtml(memberId) {
  var url = ScriptApp.getService().getUrl();
  var email = '';
  if (memberId) {
    try {
      var mdata = airtableGet('/' + BASE_ID + '/' + MEMBERSHIP_TABLE + '?filterByFormula=' + encodeURIComponent('{UNIQUE MEMBER ID}=' + memberId) + '&pageSize=1');
      if (mdata.records && mdata.records.length) email = mdata.records[0].fields['MEMBERSHIP EMAIL ADDRESS'] || '';
    } catch (e) { email = ''; }
  }
  var html = '<!DOCTYPE html><html><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>Log in — Jelliibean</title><style>' +
    'body{font-family:Arial,Helvetica,sans-serif;background:#f4f4f4;color:#222;margin:0;padding:16px;}' +
    '.wrap{max-width:420px;margin:0 auto;background:#fff;border-radius:12px;padding:24px;box-shadow:0 2px 8px rgba(0,0,0,.08);}' +
    '.brand{font-size:28px;font-weight:bold;color:#2f9e44;text-align:center;}' +
    '.brand span{color:#f08c00;}' +
    'h1{font-size:20px;text-align:center;margin:8px 0 20px;}' +
    '.muted{color:#666;font-size:14px;text-align:center;}' +
    'input{width:100%;box-sizing:border-box;padding:12px;font-size:16px;border:1px solid #ccc;border-radius:6px;margin-bottom:12px;}' +
    'button{width:100%;background:#f08c00;color:#fff;border:0;border-radius:8px;padding:14px;font-size:18px;font-weight:bold;cursor:pointer;}' +
    '#err{color:#c00;font-size:14px;text-align:center;margin-top:12px;}' +
    '</style></head><body><div class="wrap">' +
    '<div class="brand">Jellii<span>bean</span></div>' +
    '<h1>Log in to your dashboard</h1>' +
    '<input id="email" type="email" placeholder="Your email" value="' + escapeHtml(email) + '">' +
    '<input id="pw" type="password" placeholder="Your password">' +
    '<button id="loginBtn" onclick="doLogin()">Log in</button>' +
    '<div id="err"></div>' +
    '<p class="muted">First time? Use the preset password from your welcome email, then change it on your dashboard.</p>' +
    '<p class="muted">Forgot your password? Contact customer service.</p>' +
    '<script>' +
    'function doLogin(){' +
    '  var btn = document.getElementById("loginBtn"); btn.disabled = true; btn.textContent = "Logging in...";' +
    '  var err = document.getElementById("err"); err.textContent = "";' +
    '  google.script.run.withSuccessHandler(function(r){' +
    '    if (r.ok) { window.top.location.href = ' + JSON.stringify(url + '?dashboard&token=') + ' + r.token; }' +
    '    else { err.textContent = r.error || "Something went wrong."; btn.disabled = false; btn.textContent = "Log in"; }' +
    '  }).withFailureHandler(function(e){ err.textContent = "Something went wrong. Try again."; btn.disabled = false; btn.textContent = "Log in"; })' +
    '  .loginMember(document.getElementById("email").value, document.getElementById("pw").value);' +
    '}' +
    '</script></div></body></html>';
  return html;
}

function loginMember(email, password) {
  email = (email || '').toString().trim().toLowerCase();
  password = (password || '').toString();
  if (!email || !password) return { ok: false, error: 'Enter your email and password.' };
  var data;
  try {
    data = airtableGet('/' + BASE_ID + '/' + MEMBERSHIP_TABLE + '?filterByFormula=' + encodeURIComponent('{MEMBERSHIP EMAIL ADDRESS}="' + email.replace(/"/g, '') + '"') + '&pageSize=1');
  } catch (e) {
    return { ok: false, error: 'Something went wrong. Please try again.' };
  }
  if (!data.records || !data.records.length) return { ok: false, error: 'No member found for that email. Check the email you signed up with.' };
  var f = data.records[0].fields || {};
  var stored = (f['DASHBOARD PASSWORD'] || '').toString().trim();
  if (!stored) return { ok: false, error: 'Your login is not set up yet. Contact customer service and ask them to set your password.' };
  if (sha256hex(password) !== stored) return { ok: false, error: 'Wrong password. Try again.' };
  var memberId = String(f['UNIQUE MEMBER ID'] || '');
  var token = Utilities.getUuid();
  CacheService.getScriptCache().put('DASH_' + token, memberId, 60 * 60 * 24);
  return { ok: true, token: token, memberId: memberId };
}

function changePassword(token, currentPw, newPw) {
  var memberId = sessionMemberId(token);
  if (!memberId) return { ok: false, error: 'Your session expired. Log in again.' };
  newPw = (newPw || '').toString();
  if (newPw.length < 6) return { ok: false, error: 'Your new password needs at least 6 characters.' };
  var data = airtableGet('/' + BASE_ID + '/' + MEMBERSHIP_TABLE + '?filterByFormula=' + encodeURIComponent('{UNIQUE MEMBER ID}=' + memberId) + '&pageSize=1');
  if (!data.records || !data.records.length) return { ok: false, error: 'Member not found.' };
  var rec = data.records[0];
  var stored = ((rec.fields || {})['DASHBOARD PASSWORD'] || '').toString().trim();
  if (sha256hex((currentPw || '').toString()) !== stored) return { ok: false, error: 'Your current password is wrong.' };
  airtablePatch('/' + BASE_ID + '/' + MEMBERSHIP_TABLE + '/' + rec.id, { fields: { 'DASHBOARD PASSWORD': sha256hex(newPw) } });
  return { ok: true };
}

function logoutMember(token) {
  if (token) CacheService.getScriptCache().remove('DASH_' + token);
  return { ok: true };
}

// Self-service password reset: member enters their email on the
// dashboard, gets a one-time reset link by email (valid 1 hour), and
// sets a new password themselves — no customer-service round trip.
// The reply is always the same neutral message so the endpoint never
// reveals whether an email is a member.
function requestPasswordReset(email) {
  email = (email || '').toString().trim().toLowerCase();
  var neutral = { ok: true, message: 'If that email is a Jelliibean member, a reset link is on its way. Check your inbox and spam folder.' };
  if (!email || email.indexOf('@') < 0) return { ok: false, error: 'Enter the email you signed up with.' };
  var props = PropertiesService.getScriptProperties();
  var throttleKey = 'RESET_LAST_' + sha256hex(email);
  var last = Number(props.getProperty(throttleKey) || 0);
  if (Date.now() - last < 5 * 60 * 1000) return neutral;
  var data;
  try {
    data = airtableGet('/' + BASE_ID + '/' + MEMBERSHIP_TABLE + '?filterByFormula=' + encodeURIComponent('{MEMBERSHIP EMAIL ADDRESS}="' + email.replace(/"/g, '') + '"') + '&pageSize=1');
  } catch (e) { return neutral; }
  if (!data.records || !data.records.length) return neutral;
  props.setProperty(throttleKey, String(Date.now()));
  var token = Utilities.getUuid() + Utilities.getUuid();
  props.setProperty('RESET_' + token, JSON.stringify({ recId: data.records[0].id, exp: Date.now() + 60 * 60 * 1000 }));
  var link = 'https://jelliibeanapp.github.io/dashboard.html?reset=' + token;
  GmailApp.sendEmail(email, 'Reset your Jelliibean password',
    'Hi,\n\nYou asked to reset your Jelliibean dashboard password.\n\nTap this link to set a new password:\n' + link + '\n\nThe link works for 1 hour and can be used once. If you did not ask for this, ignore this email - your password stays the same.\n\nJelliibean customer service',
    { name: 'Jelliibean' });
  return neutral;
}

function resetPasswordWithToken(token, newPw) {
  token = (token || '').toString().trim();
  newPw = (newPw || '').toString();
  if (newPw.length < 6) return { ok: false, error: 'Your new password needs at least 6 characters.' };
  var props = PropertiesService.getScriptProperties();
  var raw = token ? props.getProperty('RESET_' + token) : null;
  if (!raw) return { ok: false, error: 'This reset link is not valid. Request a new one from the login page.' };
  var info;
  try { info = JSON.parse(raw); } catch (e) { info = null; }
  if (!info || !info.recId || Date.now() > info.exp) {
    props.deleteProperty('RESET_' + token);
    return { ok: false, error: 'This reset link expired. Request a new one from the login page.' };
  }
  airtablePatch('/' + BASE_ID + '/' + MEMBERSHIP_TABLE + '/' + info.recId, { fields: { 'DASHBOARD PASSWORD': sha256hex(newPw) } });
  props.deleteProperty('RESET_' + token);
  return { ok: true };
}

// CRM: member updates one of their own leads (pipeline status and/or
// their private notes). Ownership is checked server-side: the lead's
// Member ID must match the session member.
function updateLead(token, leadId, status, memberNotes) {
  var memberId = sessionMemberId(token);
  if (!memberId) return { ok: false, error: 'Your session expired. Log in again.' };
  leadId = (leadId || '').toString().trim();
  if (!leadId) return { ok: false, error: 'Lead not found.' };
  var allowed = ['New', 'Contacted', 'Working', 'Won', 'Lost'];
  var fields = {};
  if (status != null && status !== '') {
    if (allowed.indexOf(status) < 0) return { ok: false, error: 'That status is not valid.' };
    fields['LEAD STATUS'] = status;
  }
  if (memberNotes != null) fields['MEMBER NOTES'] = String(memberNotes).slice(0, 5000);
  if (!Object.keys(fields).length) return { ok: true };
  var data = airtableGet('/' + BASE_ID + '/' + LEADS_TABLE + '/' + leadId);
  var owner = data && data.fields ? String(data.fields['Member ID'] || '') : '';
  if (owner !== String(memberId)) return { ok: false, error: 'Lead not found.' };
  airtablePatch('/' + BASE_ID + '/' + LEADS_TABLE + '/' + leadId, { fields: fields });
  return { ok: true };
}

// Editor helper: set a member's preset dashboard password (run from the
// editor, then tell the member the preset — they change it on first login).
function setMemberPassword(email, plainPassword) {
  var data = airtableGet('/' + BASE_ID + '/' + MEMBERSHIP_TABLE + '?filterByFormula=' + encodeURIComponent('{MEMBERSHIP EMAIL ADDRESS}="' + String(email).trim().toLowerCase().replace(/"/g, '') + '"') + '&pageSize=1');
  if (!data.records || !data.records.length) throw new Error('No member found for ' + email);
  airtablePatch('/' + BASE_ID + '/' + MEMBERSHIP_TABLE + '/' + data.records[0].id, { fields: { 'DASHBOARD PASSWORD': sha256hex(plainPassword) } });
  return 'Password set for ' + email;
}

// ---------- member dashboard (opened from the link in the lead email) ----------

function dashboardHtml(memberId, token) {
  var url = ScriptApp.getService().getUrl();
  var head = '<!DOCTYPE html><html><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>Your Jelliibean Dashboard</title><style>' +
    'body{font-family:Arial,Helvetica,sans-serif;background:#f4f4f4;color:#222;margin:0;padding:16px;}' +
    '.wrap{max-width:560px;margin:0 auto;background:#fff;border-radius:12px;padding:24px;box-shadow:0 2px 8px rgba(0,0,0,.08);}' +
    '.brand{font-size:28px;font-weight:bold;color:#2f9e44;text-align:center;}' +
    '.brand span{color:#f08c00;}' +
    'h1{font-size:20px;text-align:center;margin:8px 0 20px;}' +
    '.lead{border:1px solid #ddd;border-radius:8px;padding:12px;margin:12px 0;}' +
    '.lead .nm{font-size:17px;font-weight:bold;}' +
    '.lead .row{font-size:14px;margin-top:4px;}' +
    '.lead .lbl{color:#666;}' +
    '.muted{color:#666;font-size:14px;text-align:center;}' +
    'input{width:100%;box-sizing:border-box;padding:10px;font-size:16px;border:1px solid #ccc;border-radius:6px;}' +
    'button{width:100%;background:#f08c00;color:#fff;border:0;border-radius:8px;padding:14px;font-size:18px;font-weight:bold;margin-top:12px;cursor:pointer;}' +
    '</style></head><body><div class="wrap">' +
    '<div class="brand">Jellii<span>bean</span></div>';
  if (!memberId) {
    return head + '<h1>Your Dashboard</h1>' +
      '<p class="muted">Enter your Member ID to see your leads.</p>' +
      '<form method="get" action="' + url + '">' +
      '<input name="dashboard" type="text" inputmode="numeric" placeholder="Member ID">' +
      '<button type="submit">View my leads</button></form></div></body></html>';
  }
  var member = null;
  var leads = [];
  var errMsg = '';
  try {
    var mdata = airtableGet('/' + BASE_ID + '/' + MEMBERSHIP_TABLE + '?filterByFormula=' + encodeURIComponent('{UNIQUE MEMBER ID}=' + memberId) + '&pageSize=1');
    if (mdata.records && mdata.records.length) member = mdata.records[0].fields;
    var ldata = airtableGet('/' + BASE_ID + '/' + LEADS_TABLE + '?filterByFormula=' + encodeURIComponent('{Member ID}=' + memberId) + '&sort%5B0%5D%5Bfield%5D=' + encodeURIComponent('REQUESTED AT') + '&sort%5B0%5D%5Bdirection%5D=desc&pageSize=100');
    leads = ldata.records || [];
  } catch (e) { errMsg = String(e); }
  if (errMsg) {
    return head + '<h1>Your Dashboard</h1><p class="muted">Something went wrong loading your leads. Please try again later.</p></div></body></html>';
  }
  if (!member) {
    return head + '<h1>Your Dashboard</h1><p class="muted">No member found for Member ID ' + escapeHtml(memberId) + '.</p></div></body></html>';
  }
  var plan = (member['SUBSCRIPTION PRICES'] && member['SUBSCRIPTION PRICES'][0]) || '';
  var html = head + '<h1>Your Dashboard</h1>' +
    '<p class="muted">' + escapeHtml(member['MEMBERSHIP NAME'] || '') + ' &middot; Member ID ' + escapeHtml(memberId) +
    (plan ? ' &middot; ' + escapeHtml(plan.trim()) : '') + ' &middot; ' + leads.length + ' lead' + (leads.length === 1 ? '' : 's') + '</p>';
  if (!leads.length) {
    html += '<p class="muted">No leads yet. Give your QR code to a customer and their details will show up here.</p>';
  }
  leads.forEach(function (rec) {
    var f = rec.fields || {};
    html += '<div class="lead"><div class="nm">' + escapeHtml(f['CUSTOMER NAME'] || 'Unnamed lead') + '</div>';
    html += dashRow('Phone', f['PHONE NUMBER']);
    html += dashRow('Email', f['EMAIL']);
    html += dashRow('Address', f['ADDRESS']);
    html += dashRow('Vehicle of interest', f['VEHICLE OF INTEREST']);
    var vehicle = [f['YEAR'] || '', f['MAKE'] || '', f['MODEL'] || ''].join(' ').replace(/ +/g, ' ').trim();
    html += dashRow('Trade-in vehicle', vehicle);
    html += dashRow('Mileage', f['MILEAGE']);
    html += dashRow('VIN', f['VIN']);
    if (f['TEST DRIVE REQUEST']) html += dashRow('Test drive', 'Requested' + (f['TEST DRIVE DATE / TIME'] ? ' — ' + fmtDate(f['TEST DRIVE DATE / TIME']) : ''));
    var fin = leadFinanceFields(f);
    html += dashRow('Payment type', fin.paymentType);
    html += dashRow('Vehicle price', fin.vehiclePrice === '' ? '' : '$' + fin.vehiclePrice);
    html += dashRow('Down payment', fin.downPayment === '' ? '' : '$' + fin.downPayment);
    html += dashRow('Trade-in value', fin.tradeValue === '' ? '' : '$' + fin.tradeValue);
    html += dashRow('Desired term', fin.desiredTermMonths === '' ? '' : fin.desiredTermMonths + ' months');
    html += dashRow('Estimated APR', fin.estimatedApr === '' ? '' : fin.estimatedApr + '%');
    html += dashRow('Notes', f['NOTES']);
    html += dashRow('Request notes', cleanRequestNotes(f['REQUEST NOTES']));
    html += dashRow('Received', fmtDate(f['REQUESTED AT'] || rec.createdTime));
    html += '</div>';
  });
  html += '<hr style="border:0;border-top:1px solid #ddd;margin:20px 0;">' +
    '<p style="font-size:15px;font-weight:bold;">Change your password</p>' +
    '<div id="pwMsg" class="muted"></div>' +
    '<input id="curPw" type="password" placeholder="Current password" style="margin-bottom:8px;">' +
    '<input id="newPw" type="password" placeholder="New password (at least 6 characters)" style="margin-bottom:8px;">' +
    '<button onclick="changePw()" style="background:#2f9e44;">Change password</button>' +
    '<p class="muted" style="margin-top:16px;"><a href="#" onclick="doLogout();return false;">Log out</a></p>' +
    '<script>' +
    'var TOKEN = ' + JSON.stringify(token || '') + ';' +
    'function changePw(){' +
    '  var m = document.getElementById("pwMsg"); m.textContent = "Changing...";' +
    '  google.script.run.withSuccessHandler(function(r){ m.textContent = r.ok ? "Password changed." : (r.error || "Something went wrong."); if (r.ok) { document.getElementById("curPw").value = ""; document.getElementById("newPw").value = ""; } }).withFailureHandler(function(e){ m.textContent = "Something went wrong. Try again."; }).changePassword(TOKEN, document.getElementById("curPw").value, document.getElementById("newPw").value);' +
    '}' +
    'function doLogout(){ google.script.run.logoutMember(TOKEN); window.top.location.href = ' + JSON.stringify(url + '?dashboard') + '; }' +
    '</script>';
  return html + '</div></body></html>';
}

function dashRow(label, value) {
  var v = (value || '').toString().trim();
  if (!v) return '';
  return '<div class="row"><span class="lbl">' + label + ':</span> ' + escapeHtml(v) + '</div>';
}

function fmtDate(iso) {
  try {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return iso;
    return d.toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  } catch (e) { return iso; }
}

// ---------- form submission handler (google.script.run entry: submitLead) ----------

function submitLead(d) {
  try {
    return handleLeadSubmission(d || {});
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

function handleLeadSubmission(d) {
  var customerName = (d.customerName || '').toString().trim();
  var phoneNumber = (d.phoneNumber || '').toString().trim();
  var address = (d.address || '').toString().trim();
  if (!customerName) return { ok: false, error: 'Customer name is required.' };
  if (!phoneNumber) return { ok: false, error: 'Phone number is required.' };
  if (!address) return { ok: false, error: 'Address is required.' };
  var memberId = parseInt((d.memberId || '').toString().trim(), 10);
  if (isNaN(memberId)) memberId = null;

  var fields = {
    'CUSTOMER NAME': customerName,
    'PHONE NUMBER': phoneNumber,
    'ADDRESS': address,
    'TEST DRIVE REQUEST': !!d.testDriveRequest
  };
  var optional = {
    'EMAIL': d.email, 'VIN': d.vin, 'YEAR': d.year, 'MILEAGE': d.mileage,
    'MAKE': d.make, 'MODEL': d.model, 'NOTES': d.notes,
    'VEHICLE OF INTEREST': d.vehicleOfInterest, 'REQUEST NOTES': d.requestNotes
  };
  Object.keys(optional).forEach(function (k) {
    var v = (optional[k] || '').toString().trim();
    if (v) fields[k] = v;
  });
  if (d.testDriveDateTime) fields['TEST DRIVE DATE / TIME'] = d.testDriveDateTime;
  if (memberId) fields['Member ID'] = memberId;

  var fin = sanitizeFinance(d);
  var financeFields = {};
  if (fin.paymentType) financeFields['PAYMENT TYPE'] = fin.paymentType;
  if (fin.vehiclePrice != null) financeFields['VEHICLE PRICE'] = fin.vehiclePrice;
  if (fin.downPayment != null) financeFields['DOWN PAYMENT'] = fin.downPayment;
  if (fin.tradeValue != null) financeFields['TRADE-IN VALUE'] = fin.tradeValue;
  if (fin.desiredTermMonths != null) financeFields['DESIRED TERM MONTHS'] = fin.desiredTermMonths;
  if (fin.estimatedApr != null) financeFields['ESTIMATED APR'] = fin.estimatedApr;
  Object.keys(financeFields).forEach(function (k) { fields[k] = financeFields[k]; });

  var created;
  try {
    created = airtablePost('/' + BASE_ID + '/' + LEADS_TABLE, { fields: fields, typecast: true });
  } catch (postErr) {
    // Clean finance fields may not exist in Airtable yet. Never lose a
    // lead over that: retry without them, keeping the finance answers
    // as a structured FINANCE INFO line in REQUEST NOTES.
    if (!Object.keys(financeFields).length) throw postErr;
    Object.keys(financeFields).forEach(function (k) { delete fields[k]; });
    var line = financeInfoLine(fin);
    if (line) fields['REQUEST NOTES'] = ((fields['REQUEST NOTES'] || '') + '\n' + line).trim();
    created = airtablePost('/' + BASE_ID + '/' + LEADS_TABLE, { fields: fields, typecast: true });
  }
  var recordId = created.id;

  // Photos: upload to Airtable (best effort) and attach to the email too.
  var images = d.images || [];
  var blobs = [];
  for (var i = 0; i < images.length && i < 5; i++) {
    try {
      var blob = imageToBlob(images[i]);
      if (blob) {
        blobs.push(blob);
        try { uploadImageToAirtable(recordId, blob); } catch (upErr) { Logger.log('image upload failed: ' + upErr); }
      }
    } catch (imgErr) { Logger.log('image read failed: ' + imgErr); }
  }

  var email = memberId ? findMemberEmail(memberId) : null;
  var emailed = false;
  var emailError = null;
  if (email) {
    var payload = leadPayload(fields);
    payload.memberEmail = email;
    payload.requestedAt = created.createdTime || '';
    try {
      var result = sendLeadEmailWithAttachments(payload, blobs);
      emailed = !!result.ok;
      if (!emailed) emailError = result.error;
    } catch (eErr) { emailError = String(eErr); }
  } else {
    Logger.log('handleLeadSubmission: no member email for lead ' + recordId + ' (Member ID ' + memberId + ')');
  }

  // Mark processed only when the email went out; if it failed, the hourly
  // poll retries the lead within the hour.
  if (emailed) {
    var processed = getProcessedMap();
    processed[recordId] = Date.now();
    saveProcessedMap(processed);
  }
  return { ok: true, recordId: recordId, emailed: emailed, error: emailError };
}

function sendLeadEmailWithAttachments(d, blobs) {
  try {
    return sendLeadEmailInternal(d, blobs && blobs.length ? blobs : null);
  } catch (err) {
    Logger.log('send with attachments failed, retrying without: ' + err);
    return sendLeadEmailInternal(d, null);
  }
}

// ---------- Airtable polling (safety net) ----------

function getToken() {
  var t = PropertiesService.getScriptProperties().getProperty('AIRTABLE_TOKEN');
  if (!t) throw new Error('AIRTABLE_TOKEN is not set in Script Properties.');
  return t;
}

function airtableGet(path) {
  var res = UrlFetchApp.fetch(AIRTABLE_API + path, {
    headers: { Authorization: 'Bearer ' + getToken() },
    muteHttpExceptions: true
  });
  var code = res.getResponseCode();
  if (code !== 200) {
    throw new Error('Airtable request failed (' + code + '): ' + res.getContentText());
  }
  return JSON.parse(res.getContentText());
}

function airtablePost(path, body) {
  var res = UrlFetchApp.fetch(AIRTABLE_API + path, {
    method: 'post',
    headers: { Authorization: 'Bearer ' + getToken(), 'Content-Type': 'application/json' },
    payload: JSON.stringify(body),
    muteHttpExceptions: true
  });
  var code = res.getResponseCode();
  if (code !== 200 && code !== 201) {
    throw new Error('Airtable request failed (' + code + '): ' + res.getContentText());
  }
  return JSON.parse(res.getContentText());
}

function airtablePatch(path, body) {
  var res = UrlFetchApp.fetch(AIRTABLE_API + path, {
    method: 'patch',
    headers: { Authorization: 'Bearer ' + getToken(), 'Content-Type': 'application/json' },
    payload: JSON.stringify(body),
    muteHttpExceptions: true
  });
  var code = res.getResponseCode();
  if (code !== 200) {
    throw new Error('Airtable request failed (' + code + '): ' + res.getContentText());
  }
  return JSON.parse(res.getContentText());
}

function uploadImageToAirtable(recordId, blob) {
  var url = AIRTABLE_CONTENT_API + '/' + BASE_ID + '/' + recordId + '/' + encodeURIComponent(LEADS_IMAGES_FIELD_ID) + '/uploadAttachment';
  var res = UrlFetchApp.fetch(url, {
    method: 'post',
    headers: { Authorization: 'Bearer ' + getToken(), 'Content-Type': 'application/json' },
    payload: JSON.stringify({
      contentType: blob.getContentType() || 'image/jpeg',
      file: Utilities.base64Encode(blob.getBytes()),
      filename: blob.getName() || 'photo.jpg'
    }),
    muteHttpExceptions: true
  });
  var code = res.getResponseCode();
  if (code !== 200 && code !== 201) {
    throw new Error('Airtable image upload failed (' + code + '): ' + res.getContentText());
  }
  return JSON.parse(res.getContentText());
}

function getProcessedMap() {
  var raw = PropertiesService.getScriptProperties().getProperty('PROCESSED_LEAD_IDS');
  return raw ? JSON.parse(raw) : {};
}

function saveProcessedMap(map) {
  PropertiesService.getScriptProperties().setProperty('PROCESSED_LEAD_IDS', JSON.stringify(map));
}

function findMemberEmail(memberId) {
  var data = airtableGet('/' + BASE_ID + '/' + MEMBERSHIP_TABLE +
    '?filterByFormula=' + encodeURIComponent('{UNIQUE MEMBER ID}=' + memberId) +
    '&fields%5B%5D=' + encodeURIComponent('MEMBERSHIP EMAIL ADDRESS'));
  if (!data.records || data.records.length === 0) return null;
  return data.records[0].fields['MEMBERSHIP EMAIL ADDRESS'] || null;
}

function leadPayload(f) {
  var fin = leadFinanceFields(f);
  return {
    customerName: f['CUSTOMER NAME'] || '',
    customerPhone: f['PHONE NUMBER'] || '',
    customerEmail: f['EMAIL'] || '',
    address: f['ADDRESS'] || '',
    vehicleOfInterest: f['VEHICLE OF INTEREST'] || '',
    year: f['YEAR'] || '',
    make: f['MAKE'] || '',
    model: f['MODEL'] || '',
    mileage: f['MILEAGE'] || '',
    vin: f['VIN'] || '',
    testDriveRequest: f['TEST DRIVE REQUEST'] ? 'Yes' : 'No',
    testDriveDateTime: f['TEST DRIVE DATE / TIME'] || '',
    notes: f['NOTES'] || '',
    requestNotes: cleanRequestNotes(f['REQUEST NOTES']),
    paymentType: fin.paymentType,
    vehiclePrice: fin.vehiclePrice,
    downPayment: fin.downPayment,
    tradeValue: fin.tradeValue,
    desiredTermMonths: fin.desiredTermMonths,
    estimatedApr: fin.estimatedApr,
    specialRequest: f['SPECIAL REQUEST'] || '',
    requestedAt: f['REQUESTED AT'] || '',
    memberId: f['Member ID'] || ''
  };
}

function checkNewLeads() {
  var now = Date.now();
  var processed = getProcessedMap();
  // Prune entries older than 3 hours so the stored list stays tiny.
  Object.keys(processed).forEach(function (id) {
    if (now - processed[id] > 3 * 3600 * 1000) delete processed[id];
  });
  // Leads from the last 2 hours (overlaps the hourly runs, so a missed
  // run does not lose a lead).
  var data = airtableGet('/' + BASE_ID + '/' + LEADS_TABLE +
    '?filterByFormula=' + encodeURIComponent("IS_AFTER({REQUESTED AT}, DATEADD(NOW(), -2, 'hours'))") +
    '&pageSize=100');
  var records = data.records || [];
  var sent = 0, skipped = 0, failed = 0;
  records.forEach(function (rec) {
    if (processed[rec.id]) { skipped++; return; }
    var f = rec.fields || {};
    var memberId = f['Member ID'];
    var email = memberId ? findMemberEmail(memberId) : null;
    if (!email) {
      // No member to email (missing Member ID or unknown member). Mark it
      // processed so it is not retried forever; log it for review.
      Logger.log('checkNewLeads: no member email for lead ' + rec.id + ' (Member ID ' + memberId + ')');
      processed[rec.id] = now;
      failed++;
      return;
    }
    var payload = leadPayload(f);
    payload.memberEmail = email;
    var result = sendLeadEmail(payload);
    processed[rec.id] = now;
    if (result.ok) { sent++; } else { failed++; Logger.log('checkNewLeads: send failed for ' + rec.id + ': ' + result.error); }
  });
  saveProcessedMap(processed);
  Logger.log('checkNewLeads: sent=' + sent + ' skipped=' + skipped + ' failed=' + failed + ' total=' + records.length);
  return { sent: sent, skipped: skipped, failed: failed, total: records.length };
}

// Run once after setup: creates the hourly trigger if it does not exist.
function initializePolling() {
  var triggers = ScriptApp.getProjectTriggers();
  var exists = triggers.some(function (t) { return t.getHandlerFunction() === 'checkNewLeads'; });
  if (!exists) {
    ScriptApp.newTrigger('checkNewLeads').timeBased().everyHours(1).create();
  }
  Logger.log('initializePolling: hourly trigger ' + (exists ? 'already exists' : 'created'));
  return { triggerExists: true };
}
