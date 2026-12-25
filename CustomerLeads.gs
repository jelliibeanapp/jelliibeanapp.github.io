// =====================================================================
// JELLIIBEAN customer Sell/Buy/Trade-In leads — ADD-ON feature (Dec 24, 2026).
// Does NOT change member QR leads, dashboard, signup, or pricing.
//
// New JSON actions (add these 4 lines in dispatchApi in Code.gs,
// before the "Unknown action" return):
//   if (action === 'submitCustomerLead') return submitCustomerLead(api);
//   if (action === 'customerLeadsList') return customerLeadsList(api);
//   if (action === 'customerLeadUpdate') return customerLeadUpdate(api);
//   if (action === 'customerLeadQuoteSend') return customerLeadQuoteSend(api);
//
// Written quote (Sell + Trade-In leads; Sell=no trade, Buy=no trade,
// Trade=switch current car for wanted car): Admin enters quote amount + dealer +
// valid days + Sell/Trade + appointment address + appointment
// date/time (address + date/time are a pair: both or neither).
// Backend saves QUOTE AMOUNT / QUOTE DEALER / QUOTE TYPE /
// APPOINTMENT ADDRESS / APPOINTMENT AT /
// QUOTE VALID UNTIL / QUOTE SENT, sets STATUS=Quoted, emails the
// written quote to the customer if an email is on file, and returns
// a text-ready quote for Admin's sms: link / copy button. There is
// NO SMS gateway (no Twilio etc.) in this system, so the text is
// NOT auto-sent — Legend taps "Open text app" in Admin and sends it
// from his own phone. Phone is required on the form; email is NOT
// required to submit or to get the text quote — email is only
// required for the email copy of the quote.
//
// Storage: NEW Airtable table "CUSTOMER LEADS" in the JelliiBean CRM
// base (create manually — see CUSTOMER-LEADS-DEPLOY.md beside this
// file for exact field names). Optional Script Property
// CUSTOMER_LEADS_TABLE can hold the table id (tbl...) once created;
// otherwise the table name is used.
// Sell leads may include VIN or license plate/tag (+ plate state) + up to 4 car photos (base64 from the form,
// compressed on the phone). Backend caps: 750KB/photo, 2MB total decoded,
// jpeg/png/webp only. Photos are saved PRIVATE (no link sharing) to the
// Drive folder "JELLIIBEAN Customer Car Photos" (auto-created; or set
// Script Property CUSTOMER_PHOTOS_FOLDER_ID), attached to Legend's email
// alert, and their Drive URLs/ids stored in Airtable PHOTO URLS /
// PHOTO FILE IDS. Optional Script Property
// CUSTOMER_PHOTOS_LINK_SHARING=true instead makes each photo
// anyone-with-the-link viewable and attaches it to Airtable PHOTOS
// [attachment] so dealer CSV links open without a Google login — only
// turn that on deliberately (anyone holding the link can view the photo).
// Safety net: every lead is ALSO emailed to Legend (photos attached), so
// no lead is lost even before the Airtable table exists.
// Admin list/update require ADMIN_TOKEN (same as Admin.gs).
// Uses globals/helpers: BASE_ID, airtableGet, airtablePost, airtablePatch.
// =====================================================================

function customerLeadsTable_() {
  return PropertiesService.getScriptProperties()
    .getProperty('CUSTOMER_LEADS_TABLE') || 'CUSTOMER LEADS';
}

function clClean_(v, max) {
  return String(v == null ? '' : v).trim().substring(0, max || 300);
}
function clNum_(v) {
  var n = parseFloat(String(v == null ? '' : v).replace(/[^0-9.]/g, ''));
  return isNaN(n) ? null : n;
}
function clVin_(v) {
  var vin = String(v == null ? '' : v).toUpperCase().replace(/[\s-]/g, '');
  return /^[A-HJ-NPR-Z0-9]{17}$/.test(vin) ? vin : '';
}
function clPlate_(v) {
  var plate = String(v == null ? '' : v).toUpperCase().replace(/[\s-]/g, '');
  return /^[A-Z0-9]{2,10}$/.test(plate) ? plate : '';
}
function clPlateState_(v) {
  var st = String(v == null ? '' : v).toUpperCase().trim();
  return /^[A-Z]{2}$/.test(st) ? st : '';
}
function clEmail_(v) {
  var e = clClean_(v, 160).toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) ? e : '';
}
function clMoney_(n) {
  return '$' + Number(n).toLocaleString('en-US',
    { minimumFractionDigits: (Number(n) % 1 ? 2 : 0), maximumFractionDigits: 2 });
}
function clDate_(d) {
  var tz = 'America/Los_Angeles';
  try { tz = Session.getScriptTimeZone() || tz; } catch (e) {}
  return Utilities.formatDate(d, tz, 'MMMM d, yyyy');
}
function clDateTime_(d) {
  var tz = 'America/Los_Angeles';
  try { tz = Session.getScriptTimeZone() || tz; } catch (e) {}
  return Utilities.formatDate(d, tz, 'EEEE, MMMM d, yyyy') +
    ' at ' + Utilities.formatDate(d, tz, 'h:mm a z');
}
function clQuoteType_(v) {
  var t = clClean_(v, 20);
  return (t === 'Sell' || t === 'Trade') ? t : '';
}

var CL_MAX_PHOTOS = 4, CL_MAX_PHOTO_BYTES = 750 * 1024, CL_MAX_TOTAL_BYTES = 2 * 1024 * 1024;

// Validate + decode photos from the form. Returns {blobs:[], error:''}.
function clDecodePhotos_(api) {
  var list = (api && api.photos) || [];
  if (!Array.isArray(list) || !list.length) return { blobs: [] };
  if (list.length > CL_MAX_PHOTOS) return { error: 'Up to 4 photos, please.' };
  var blobs = [], total = 0;
  for (var i = 0; i < list.length; i++) {
    var p = list[i] || {};
    var mime = clClean_(p.mime, 40).toLowerCase();
    if (['image/jpeg', 'image/png', 'image/webp'].indexOf(mime) < 0) {
      return { error: 'Photos must be JPG, PNG, or WebP.' };
    }
    var b64 = String(p.dataBase64 || '').replace(/^data:[^,]*,/, '');
    if (!b64 || b64.length > Math.ceil(CL_MAX_PHOTO_BYTES * 4 / 3) + 8) {
      return { error: 'One photo is too big — try again, it should shrink on your phone.' };
    }
    var bytes;
    try { bytes = Utilities.base64Decode(b64); } catch (e) {
      return { error: 'A photo did not upload cleanly — please try again.' };
    }
    if (bytes.length > CL_MAX_PHOTO_BYTES) return { error: 'One photo is too big.' };
    total += bytes.length;
    if (total > CL_MAX_TOTAL_BYTES) return { error: 'Photos are too big together — send fewer.' };
    var ext = mime === 'image/png' ? '.png' : (mime === 'image/webp' ? '.webp' : '.jpg');
    var base = clClean_(p.name, 80).replace(/[^\w.-]+/g, '_').replace(/\.[^.]*$/, '') || 'car';
    blobs.push(Utilities.newBlob(bytes, mime, base + ext));
  }
  return { blobs: blobs };
}

function clPhotoFolder_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('CUSTOMER_PHOTOS_FOLDER_ID');
  if (id) return DriveApp.getFolderById(id);
  var it = DriveApp.getFoldersByName('JELLIIBEAN Customer Car Photos');
  var folder = it.hasNext() ? it.next()
    : DriveApp.createFolder('JELLIIBEAN Customer Car Photos');
  props.setProperty('CUSTOMER_PHOTOS_FOLDER_ID', folder.getId());
  return folder;
}

// Save blobs to Drive (private by default). Returns [{id,url,name}].
function clSavePhotos_(blobs, label) {
  if (!blobs.length) return [];
  var folder = clPhotoFolder_();
  var linkSharing = PropertiesService.getScriptProperties()
    .getProperty('CUSTOMER_PHOTOS_LINK_SHARING') === 'true';
  return blobs.map(function (blob, i) {
    blob.setName(label + '-' + (i + 1) + blob.getName().substring(blob.getName().lastIndexOf('.')));
    var file = folder.createFile(blob);
    if (linkSharing) {
      file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    }
    return { id: file.getId(), url: file.getUrl(), name: file.getName() };
  });
}

function submitCustomerLead(api) {
  api = api || {};
  if (api.website) return { ok: true }; // honeypot: silently drop bots
  var type = clClean_(api.leadType, 10);
  if (type !== 'Sell' && type !== 'Buy' && type !== 'Trade') return { ok: false, error: 'Pick Sell, Buy, or Trade-In.' };
  var hasCar = (type === 'Sell' || type === 'Trade');
  var hasWant = (type === 'Buy' || type === 'Trade');
  var name = clClean_(api.name, 120), phone = clClean_(api.phone, 40);
  var zip = clClean_(api.zip, 5);
  if (!name || !phone || !/^\d{5}$/.test(zip)) {
    return { ok: false, error: 'Please add your name, phone, and 5-digit ZIP.' };
  }
  if (api.consent !== true) {
    return { ok: false, error: 'Consent is required so dealerships may contact you.' };
  }
  // Email is optional (phone is required; quote can go by text).
  // But if given it must be valid, or the written quote email bounces.
  var email = clEmail_(api.email);
  if (clClean_(api.email, 160) && !email) {
    return { ok: false, error: 'That email looks off — check it, or leave it blank and we will text your quote.' };
  }
  if (hasCar && (!clClean_(api.year, 4) || !clClean_(api.make, 60) || !clClean_(api.model, 60))) {
    return { ok: false, error: 'Please add your car year, make, and model.' };
  }
  if (hasWant && !clClean_(api.want, 200)) {
    return { ok: false, error: 'Tell us what kind of car you want.' };
  }
  var vin = hasCar ? clVin_(api.vin) : '';
  if (hasCar && clClean_(api.vin, 30) && !vin) {
    return { ok: false, error: 'VIN should be 17 characters (no I, O, or Q) — check it, or leave it blank and use your plate.' };
  }
  var plate = hasCar ? clPlate_(api.plate) : '';
  var plateState = hasCar ? clPlateState_(api.plateState) : '';
  if (hasCar && clClean_(api.plate, 20) && !plate) {
    return { ok: false, error: 'License plate should be 2-10 letters/numbers — check it, or leave it blank.' };
  }
  if (hasCar && clClean_(api.plateState, 10) && !plateState) {
    return { ok: false, error: 'Plate state should be 2 letters, like WA.' };
  }
  if (hasCar && plate && !plateState) {
    return { ok: false, error: 'Add your plate state (like WA), or clear the plate.' };
  }
  var decoded = hasCar ? clDecodePhotos_(api) : { blobs: [] };
  if (decoded.error) return { ok: false, error: decoded.error };
  var now = new Date().toISOString();
  // Photos to Drive first so their URLs can ride on the Airtable record.
  // If Drive fails, the email alert below still carries the photos.
  var savedPhotos = [];
  try {
    var label = now.substring(0, 10) + '-' +
      name.replace(/[^\w]+/g, '_').substring(0, 40) + (vin ? '-' + vin : '');
    savedPhotos = clSavePhotos_(decoded.blobs, label);
  } catch (errP) {
    Logger.log('customer photo Drive save failed (email still sent): ' + errP);
  }
  var fields = {
    'NAME': name,
    'TYPE': type,
    'PHONE': phone,
    'EMAIL': email,
    'ZIP': zip,
    'YEAR': hasCar ? clClean_(api.year, 4) : '',
    'MAKE': hasCar ? clClean_(api.make, 60) : '',
    'MODEL': hasCar ? clClean_(api.model, 60) : '',
    'MILES': hasCar ? clNum_(api.miles) : null,
    'VIN': vin,
    'VIN SPECS': hasCar && typeof liSpecs_ === 'function' ? liSpecs_(api.vinSpecs) : '',
    'LICENSE PLATE': plate,
    'PLATE STATE': plateState,
    'PHOTO URLS': savedPhotos.map(function (p) { return p.url; }).join('\n'),
    'PHOTO FILE IDS': savedPhotos.map(function (p) { return p.id; }).join(','),
    'CONDITION': hasCar ? clClean_(api.condition, 40) : '',
    'ASKING PRICE': type === 'Sell' ? clNum_(api.askingPrice) : null,
    'WANT': hasWant ? clClean_(api.want, 200) : '',
    'BUDGET': hasWant ? clNum_(api.budget) : null,
    'PAYMENT GOAL': hasWant ? clNum_(api.paymentGoal) : null,
    'DOWN PAYMENT': hasWant ? clNum_(api.downPayment) : null,
    'TIMELINE': hasWant ? clClean_(api.timeline, 40) : '',
    'NOTES': clClean_(api.notes, 1000),
    'CONSENT': true,
    'CONSENT TEXT': clClean_(api.consentText, 500),
    'SOURCE': clClean_(api.source, 60) || 'customer-page',
    'STATUS': 'New',
    'REQUESTED AT': now
  };
  Object.keys(fields).forEach(function (k) {
    if (fields[k] === '' || fields[k] === null) delete fields[k];
  });
  fields['CONSENT'] = true;

  var stored = false, recordId = '';
  try {
    var created = airtablePost('/' + BASE_ID + '/' +
      encodeURIComponent(customerLeadsTable_()),
      { fields: fields, typecast: true });
    stored = true;
    recordId = created && created.id ? created.id : '';
  } catch (err) {
    // If VIN/PLATE/PHOTO fields were not added to the table yet, retry without
    // them so the lead itself is never lost (email carries VIN/plate + photos).
    Logger.log('customer lead Airtable failed, retrying core fields: ' + err);
    try {
      var core = {};
      Object.keys(fields).forEach(function (k) {
        if (['VIN', 'VIN SPECS', 'LICENSE PLATE', 'PLATE STATE', 'PHOTO URLS', 'PHOTO FILE IDS'].indexOf(k) < 0) core[k] = fields[k];
      });
      var created2 = airtablePost('/' + BASE_ID + '/' +
        encodeURIComponent(customerLeadsTable_()),
        { fields: core, typecast: true });
      stored = true;
      recordId = created2 && created2.id ? created2.id : '';
    } catch (err2) {
      Logger.log('customer lead Airtable core retry failed (email backup still sent): ' + err2);
    }
  }
  // Optional link-sharing mode: also attach photos to Airtable PHOTOS.
  // Separate PATCH so a missing PHOTOS field can never lose the lead.
  if (stored && recordId && savedPhotos.length &&
      PropertiesService.getScriptProperties()
        .getProperty('CUSTOMER_PHOTOS_LINK_SHARING') === 'true') {
    try {
      airtablePatch('/' + BASE_ID + '/' + encodeURIComponent(customerLeadsTable_()) +
        '/' + recordId, { fields: { 'PHOTOS': savedPhotos.map(function (p) {
          return { url: 'https://drive.google.com/uc?export=download&id=' + p.id,
            filename: p.name };
        }) }, typecast: true });
    } catch (err3) {
      Logger.log('customer photo Airtable attachment failed (URLs still saved): ' + err3);
    }
  }

  // Email backup / alert to Legend — lead is never lost.
  try {
    var to = (typeof ONBOARDING_ALERT_EMAIL !== 'undefined')
      ? ONBOARDING_ALERT_EMAIL : 'jelliibeanapp@gmail.com';
    var lines = ['New JELLIIBEAN customer lead (' + type + ')', ''];
    Object.keys(fields).forEach(function (k) { lines.push(k + ': ' + fields[k]); });
    lines.push('', stored ? 'Saved in Airtable CUSTOMER LEADS.'
      : 'NOT saved in Airtable yet — this email is the record. Create the CUSTOMER LEADS table.');
    if (decoded.blobs.length) {
      lines.push(decoded.blobs.length + ' car photo(s) attached' +
        (savedPhotos.length ? ' and saved to Drive (links above).'
          : ' (Drive save failed — this email is the photo record).'));
    }
    lines.push('Group leads in Admin > Customer leads, then offer the bundle to dealerships.');
    GmailApp.sendEmail(to, 'JELLIIBEAN customer lead: ' + type + ' — ' + name +
      ' (' + zip + ')', lines.join('\n'),
      { name: 'JELLIIBEAN', attachments: decoded.blobs });
  } catch (err2) {
    Logger.log('customer lead email failed: ' + err2);
    if (!stored) return { ok: false, error: 'Something went wrong. Please try again.' };
  }
  if (recordId && typeof crmAutoRouteLead_ === 'function') crmAutoRouteLead_('customer', recordId);
  return { ok: true, stored: stored, id: recordId, photos: savedPhotos.length };
}

function customerAdminOk_(api) {
  var expected = PropertiesService.getScriptProperties().getProperty('ADMIN_TOKEN');
  if (!expected) return { ok: false, code: 'admin_token_not_set', error: 'Admin token is not set up yet.' };
  var given = String((api && (api.adminToken || api.token)) || '');
  var match = (typeof adminTokenMatches_ === 'function')
    ? adminTokenMatches_(given, expected) : (given === expected);
  if (!match) return { ok: false, code: 'unauthorized', error: 'Admin token is wrong.' };
  return null;
}

function customerLeadsList(api) {
  var denied = customerAdminOk_(api);
  if (denied) return denied;
  try {
    var path = '/' + BASE_ID + '/' + encodeURIComponent(customerLeadsTable_()) +
      '?pageSize=100&sort%5B0%5D%5Bfield%5D=' + encodeURIComponent('REQUESTED AT') +
      '&sort%5B0%5D%5Bdirection%5D=desc';
    var data = airtableGet(path);
    var leads = (data.records || []).map(function (rec) {
      var f = rec.fields || {};
      return { id: rec.id, createdTime: rec.createdTime, name: f['NAME'] || '',
        type: f['TYPE'] || '', phone: f['PHONE'] || '', email: f['EMAIL'] || '',
        zip: f['ZIP'] || '', year: f['YEAR'] || '', make: f['MAKE'] || '',
        model: f['MODEL'] || '', miles: f['MILES'] || '', vin: f['VIN'] || '',
        plate: f['LICENSE PLATE'] || '', plateState: f['PLATE STATE'] || '',
        photoUrls: String(f['PHOTO URLS'] || '').split('\n').filter(Boolean),
        photoFileIds: String(f['PHOTO FILE IDS'] || '').split(',').filter(Boolean),
        photos: (f['PHOTOS'] || []).map(function (a) {
          return { url: a.url || '',
            thumb: (a.thumbnails && a.thumbnails.large && a.thumbnails.large.url) || a.url || '' };
        }),
        condition: f['CONDITION'] || '',
        askingPrice: f['ASKING PRICE'] || '', want: f['WANT'] || '',
        budget: f['BUDGET'] || '', paymentGoal: f['PAYMENT GOAL'] || '',
        downPayment: f['DOWN PAYMENT'] || '', timeline: f['TIMELINE'] || '',
        notes: f['NOTES'] || '', source: f['SOURCE'] || '',
        status: f['STATUS'] || 'New', bundle: f['BUNDLE'] || '',
        soldTo: f['SOLD TO'] || '',
        quoteAmount: f['QUOTE AMOUNT'] || '', quoteDealer: f['QUOTE DEALER'] || '',
        quoteType: f['QUOTE TYPE'] || (f['TYPE'] === 'Trade' ? 'Trade' : 'Sell'),
        appointmentAddress: f['APPOINTMENT ADDRESS'] || '',
        appointmentAt: f['APPOINTMENT AT'] || '',
        quoteValidUntil: f['QUOTE VALID UNTIL'] || '', quoteSent: f['QUOTE SENT'] || '',
        requestedAt: f['REQUESTED AT'] || rec.createdTime || '',
        assignedDealerId: f['ASSIGNED DEALER ID'] || '',
        assignedDealerName: f['ASSIGNED DEALER NAME'] || '',
        assignedAt: f['ASSIGNED AT'] || '',
        dealerStatus: f['DEALER STATUS'] || '',
        dealerNotes: f['DEALER NOTES'] || '' };
    });
    return { ok: true, leads: leads,
      sellCount: leads.filter(function (l) { return l.type === 'Sell'; }).length,
      buyCount: leads.filter(function (l) { return l.type === 'Buy'; }).length,
      tradeCount: leads.filter(function (l) { return l.type === 'Trade'; }).length,
      newCount: leads.filter(function (l) { return l.status === 'New'; }).length,
      quotedCount: leads.filter(function (l) { return l.status === 'Quoted'; }).length };
  } catch (err) {
    Logger.log('customerLeadsList failed: ' + err);
    return { ok: false, code: 'airtable_error',
      error: 'Customer leads table not ready yet — create CUSTOMER LEADS in Airtable (see deploy note). Email alerts still work.' };
  }
}

// Legend groups/sells bundles: set STATUS
// (New/Grouped/Offered/Quoted/Sold/Dead), BUNDLE (e.g. "Tacoma Sell
// Dec 24"), SOLD TO (dealership name). Quoted is normally set by
// customerLeadQuoteSend below, not by hand.
function customerLeadUpdate(api) {
  var denied = customerAdminOk_(api);
  if (denied) return denied;
  var id = clClean_(api && api.leadId, 40);
  if (!/^rec[A-Za-z0-9]+$/.test(id)) return { ok: false, error: 'Bad lead id.' };
  var fields = {};
  if (api.status != null) {
    var st = clClean_(api.status, 40);
    if (['New', 'Grouped', 'Offered', 'Quoted', 'Sold', 'Dead'].indexOf(st) < 0) {
      return { ok: false, error: 'Status must be New, Grouped, Offered, Quoted, Sold, or Dead.' };
    }
    fields['STATUS'] = st;
  }
  if (api.bundle != null) fields['BUNDLE'] = clClean_(api.bundle, 120);
  if (api.soldTo != null) fields['SOLD TO'] = clClean_(api.soldTo, 160);
  if (!Object.keys(fields).length) return { ok: false, error: 'Nothing to update.' };
  try {
    airtablePatch('/' + BASE_ID + '/' + encodeURIComponent(customerLeadsTable_()) +
      '/' + id, { fields: fields, typecast: true });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: 'Update failed — check the CUSTOMER LEADS table fields.' };
  }
}

// Written quote for a Sell lead. Admin enters amount/dealer/validDays,
// quoteType (Sell = dealer buys the car outright; Trade = trade-in
// value toward another car), and optionally appointmentAddress +
// appointmentAt (ISO date/time from Admin's datetime picker; both or
// neither, must be in the future and on/before the quote valid-until).
// Saves QUOTE AMOUNT / QUOTE DEALER / QUOTE TYPE / APPOINTMENT ADDRESS /
// APPOINTMENT AT / QUOTE VALID UNTIL / QUOTE SENT +
// STATUS=Quoted, emails the quote if the customer left an email, and
// returns smsText for Admin's sms: link + copy button (no SMS gateway
// exists, so the text itself is sent by Legend from his phone).
// Re-sending overwrites the quote fields (new amount/dealer/dates).
function customerLeadQuoteSend(api) {
  var denied = customerAdminOk_(api);
  if (denied) return denied;
  var id = clClean_(api && api.leadId, 40);
  if (!/^rec[A-Za-z0-9]+$/.test(id)) return { ok: false, error: 'Bad lead id.' };
  var amount = clNum_(api && api.quoteAmount);
  if (!amount || amount <= 0 || amount > 10000000) {
    return { ok: false, error: 'Enter a quote amount over $0.' };
  }
  var dealer = clClean_(api && api.quoteDealer, 160);
  if (!dealer) return { ok: false, error: 'Enter the dealer making this quote.' };
  var validDays = parseInt(api && api.validDays, 10);
  if (isNaN(validDays) || validDays < 1 || validDays > 90) {
    return { ok: false, error: 'Valid days must be 1 to 90 (7 is typical).' };
  }
  var quoteType = clQuoteType_(api && api.quoteType) || 'Sell';
  var appointmentAddress = clClean_(api && api.appointmentAddress, 300);
  var appointmentAtRaw = clClean_(api && api.appointmentAt, 60);
  if ((appointmentAddress && !appointmentAtRaw) ||
      (!appointmentAddress && appointmentAtRaw)) {
    return { ok: false, error: 'Appointment needs BOTH an address and a date/time — or leave both blank.' };
  }
  var appointmentAt = appointmentAtRaw ? new Date(appointmentAtRaw) : null;
  if (appointmentAtRaw && isNaN(appointmentAt.getTime())) {
    return { ok: false, error: 'Appointment date/time looks off — pick it again.' };
  }
  if (appointmentAt && appointmentAt.getTime() <= Date.now()) {
    return { ok: false, error: 'Appointment must be in the future.' };
  }
  var rec;
  try {
    rec = airtableGet('/' + BASE_ID + '/' +
      encodeURIComponent(customerLeadsTable_()) + '/' + id);
  } catch (err) {
    return { ok: false, error: 'Lead not found — refresh Admin and try again.' };
  }
  var f = (rec && rec.fields) || {};
  if (f['TYPE'] !== 'Sell' && f['TYPE'] !== 'Trade') {
    return { ok: false, error: 'Written quotes are for Sell or Trade-In leads. This is a ' +
      (f['TYPE'] || 'non-Sell') + ' lead.' };
  }
  // Sell = no trade (purchase quote); Trade-In = trade-in value only.
  quoteType = f['TYPE'] === 'Trade' ? 'Trade' : 'Sell';
  var name = f['NAME'] || 'there';
  var email = clEmail_(f['EMAIL']);
  var phone = clClean_(f['PHONE'], 40);
  if (!email && !phone) {
    return { ok: false, error: 'No email or phone on this lead — cannot send a quote.' };
  }
  var car = [f['YEAR'], f['MAKE'], f['MODEL']].filter(Boolean).join(' ') || 'your car';
  var wantCar = clClean_(f['WANT'], 200);
  var now = new Date();
  var validUntil = new Date(now.getTime() + validDays * 24 * 60 * 60 * 1000);
  var validUntilText = clDate_(validUntil);
  var amountText = clMoney_(amount);
  if (appointmentAt && appointmentAt.getTime() > validUntil.getTime()) {
    return { ok: false, error: 'Appointment is after the quote expires (' +
      validUntilText + ') — add valid days or move the appointment up.' };
  }
  var appointmentText = appointmentAt ? clDateTime_(appointmentAt) : '';
  var actionText = quoteType === 'Trade'
    ? 'trade in your ' + car
    : 'sell your ' + car + ' to ' + dealer;

  // Record the quote FIRST, so a sent quote is never unrecorded.
  // If this fails, the QUOTE fields are probably missing in Airtable.
  try {
    airtablePatch('/' + BASE_ID + '/' + encodeURIComponent(customerLeadsTable_()) +
      '/' + id, { fields: {
        'QUOTE AMOUNT': amount,
        'QUOTE DEALER': dealer,
        'QUOTE TYPE': quoteType,
        'APPOINTMENT ADDRESS': appointmentAddress,
        'APPOINTMENT AT': appointmentAt ? appointmentAt.toISOString() : null,
        'QUOTE VALID UNTIL': validUntil.toISOString(),
        'STATUS': 'Quoted'
      }, typecast: true });
  } catch (err2) {
    Logger.log('quote save failed: ' + err2);
    return { ok: false, error: 'Quote NOT sent — could not save it. Add fields ' +
      'QUOTE AMOUNT, QUOTE DEALER, QUOTE TYPE (Sell, Trade), APPOINTMENT ' +
      'ADDRESS, APPOINTMENT AT, QUOTE VALID UNTIL, QUOTE SENT to CUSTOMER ' +
      'LEADS in Airtable (and Quoted to STATUS options), then try again.' };
  }

  var smsText = 'JELLIIBEAN written quote: ' + amountText +
    (quoteType === 'Trade' ? ' trade-in value for your ' + car + ' at ' + dealer + (wantCar ? ' toward: ' + wantCar : '')
      : ' to buy your ' + car + ' from ' + dealer) +
    '. Valid thru ' + validUntilText + '.' +
    (appointmentAt ? ' Appointment: ' + appointmentText + ' at ' +
      appointmentAddress + ' — bring your car, title, and ID to ' +
      actionText + '.' : '') +
    ' Subject to in-person inspection + title check. Reply here to accept, reschedule, or ask questions.';

  var emailSent = false, emailError = '';
  if (email) {
    try {
      var replyTo = (typeof ONBOARDING_ALERT_EMAIL !== 'undefined')
        ? ONBOARDING_ALERT_EMAIL : 'jelliibeanapp@gmail.com';
      var detail = [];
      if (f['MILES']) detail.push('Miles: ' + Number(f['MILES']).toLocaleString('en-US'));
      if (f['CONDITION']) detail.push('Condition: ' + f['CONDITION']);
      if (wantCar) detail.push('Wants to switch to: ' + wantCar +
        (f['BUDGET'] ? ' (budget ' + clMoney_(f['BUDGET']) + ')' : '') +
        (f['PAYMENT GOAL'] ? ' (payment goal ' + clMoney_(f['PAYMENT GOAL']) + '/mo)' : ''));
      if (f['VIN']) detail.push('VIN: ' + f['VIN']);
      else if (f['LICENSE PLATE']) detail.push('Plate: ' + f['LICENSE PLATE'] +
        (f['PLATE STATE'] ? ' (' + f['PLATE STATE'] + ')' : ''));
      var apptLines = appointmentAt ? [
        '',
        'Your appointment to ' + actionText + ':',
        'When: ' + appointmentText,
        'Where: ' + appointmentAddress,
        'Bring: your car, title (or payoff info), and photo ID.' +
        (quoteType === 'Trade'
          ? ' The ' + amountText + ' is your trade-in value toward your next car.'
          : ' The dealer will inspect the car and, if it matches, purchase it for ' + amountText + '.'),
        'Need a different time? Reply to this email or our text to reschedule.'
      ] : [];
      var lines = [
        'Hi ' + name + ',', '',
        'Here is your written quote through JELLIIBEAN:', '',
        (quoteType === 'Trade' ? 'Trade-in quote: ' : 'Purchase quote: ') + amountText,
        'Vehicle: ' + car
      ].concat(detail).concat([
        'Dealer: ' + dealer,
        'Valid until: ' + validUntilText + ' (' + validDays + ' days)'
      ]).concat(apptLines).concat([
        '',
        'This quote is based on the information and photos you submitted. ' +
        'Final amount is subject to in-person inspection, title/ownership ' +
        'verification, and payoff confirmation (if any) at the dealer.', '',
        'To accept' + (appointmentAt ? ', reschedule,' : '') +
        ' or ask questions, reply to this email or reply to our text.', '',
        '— JELLIIBEAN',
        'For individual salespeople. Watermelon corporate only.'
      ]);
      GmailApp.sendEmail(email,
        'Your written JELLIIBEAN quote: ' + amountText + ' for your ' + car,
        lines.join('\n'),
        { name: 'JELLIIBEAN', replyTo: replyTo });
      emailSent = true;
    } catch (err3) {
      Logger.log('quote email failed: ' + err3);
      emailError = 'Quote saved, but the email failed — send the text quote instead.';
    }
  }

  // QUOTE SENT = quote issued (email sent if email on file; text is
  // text-ready for Legend to send from Admin — no SMS gateway).
  var sentAt = new Date().toISOString();
  try {
    airtablePatch('/' + BASE_ID + '/' + encodeURIComponent(customerLeadsTable_()) +
      '/' + id, { fields: { 'QUOTE SENT': sentAt }, typecast: true });
  } catch (err4) {
    Logger.log('quote sent stamp failed (quote itself saved): ' + err4);
  }
  return { ok: true, status: 'Quoted', quoteAmount: amount, quoteDealer: dealer,
    quoteType: quoteType, appointmentAddress: appointmentAddress,
    appointmentAt: appointmentAt ? appointmentAt.toISOString() : '',
    quoteValidUntil: validUntil.toISOString(), quoteSent: sentAt,
    emailSent: emailSent, email: email, phone: phone, smsText: smsText,
    warning: email ? emailError
      : 'No email on file — email copy skipped. Send the text quote below.' };
}
