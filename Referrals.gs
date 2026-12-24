// =====================================================================
// JELLIIBEAN Cars referral flow (Dec 24, 2026) — ADD-ON.
// Buyer taps "I'm interested" on cars.html -> lead goes to Legend FIRST
// (email alert + Airtable CAR REFERRALS), Legend introduces/forwards to
// the seller/dealer and tracks the referral fee (default: $39.99 per
// qualified lead whether they buy or not, plus a $159.01 sale bonus if
// they buy = $199 total, Legend picked Dec 24, 2026). The seller's phone is
// NOT shown publicly, so buyers cannot bypass JELLIIBEAN.
//
// NO SCRAPING: listings only come from (a) sellers who submit on
// list.html and pay/consent, or (b) dealer inventory feeds imported
// with the dealer's written permission (see Listings.gs). Publicly
// visible cars on AutoTrader/CarGurus/dealer sites are NOT copied —
// their photos/descriptions/database are theirs, and scraping breaks
// their terms. Inventory grows by signed dealers + paid listings.
//
// Dispatch lines to add in Code.gs dispatchApi, before "Unknown action":
//   if (action === 'submitCarInterest') return submitCarInterest(api);
//   if (action === 'carReferralsList') return carReferralsList(api);
//   if (action === 'carReferralUpdate') return carReferralUpdate(api);
//
// Airtable: NEW table "CAR REFERRALS" in JelliiBean CRM base.
// Fields: REFERRAL CODE, BUYER NAME, BUYER PHONE, BUYER EMAIL,
// BUYER ZIP, MESSAGE, PREFERRED CONTACT, HAS TRADE-IN [checkbox],
// LISTING ID, LISTING SOURCE, EXTERNAL ID, VIN, YEAR, MAKE, MODEL,
// PRICE [number], SELLER TYPE, DEALER NAME, SELLER NAME, SELLER PHONE,
// SELLER EMAIL, CITY, STATE, ZIP, PAGE SOURCE, CONSENT [checkbox],
// CONSENT TEXT, STATUS [New,Sent to dealer,Appointment,Sold,Fee paid,Dead],
// FEE AMOUNT [number], FEE STATUS [Not set,Owed,Paid,Waived],
// NOTES, CREATED AT [datetime], UPDATED AT [datetime].
// Optional Script Property CAR_REFERRALS_TABLE = table id (tbl...).
// Safety net: every referral is ALSO emailed to Legend, so no lead is
// lost even before the table exists.
// Uses helpers from CustomerLeads.gs / Listings.gs / Code.gs:
// clClean_, clNum_, clEmail_, listingsTable_(), customerAdminOk_(),
// BASE_ID, airtableGet, airtablePost, airtablePatch.
// =====================================================================

function carReferralsTable_() {
  return PropertiesService.getScriptProperties()
    .getProperty('CAR_REFERRALS_TABLE') || 'CAR REFERRALS';
}

function refCode_() {
  var chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789', s = '';
  for (var i = 0; i < 6; i++) s += chars.charAt(Math.floor(Math.random() * chars.length));
  return 'JB-' + s;
}

function submitCarInterest(api) {
  api = api || {};
  if (api.website) return { ok: true }; // honeypot: silently drop bots
  var name = clClean_(api.name, 120), phone = clClean_(api.phone, 40);
  var zip = clClean_(api.zip, 5);
  if (!name || !phone || !/^\d{5}$/.test(zip)) {
    return { ok: false, error: 'Please add your name, phone, and 5-digit ZIP.' };
  }
  if (api.consent !== true) {
    return { ok: false, error: 'Consent is required so JELLIIBEAN and the seller/dealer may contact you about this car.' };
  }
  var email = clEmail_(api.email);
  if (clClean_(api.email, 160) && !email) {
    return { ok: false, error: 'That email looks off — check it, or leave it blank.' };
  }
  var listingId = clClean_(api.listingId, 40);
  if (!/^rec[A-Za-z0-9]+$/.test(listingId)) {
    return { ok: false, error: 'Pick a car first, then tap I\'m interested.' };
  }
  // Snapshot the listing SERVER-SIDE — never trust client-sent car
  // details, price, dealer, or source. Only Approved listings count.
  var rec;
  try {
    rec = airtableGet('/' + BASE_ID + '/' + encodeURIComponent(listingsTable_()) + '/' + listingId);
  } catch (e) {
    return { ok: false, error: 'That car could not be found — it may have sold. Refresh and pick another.' };
  }
  var f = (rec && rec.fields) || {};
  if (f['STATUS'] !== 'Approved') {
    return { ok: false, error: 'That car is no longer available. Refresh and pick another.' };
  }
  var code = refCode_(), now = new Date().toISOString();
  var fields = {
    'REFERRAL CODE': code,
    'BUYER NAME': name,
    'BUYER PHONE': phone,
    'BUYER EMAIL': email,
    'BUYER ZIP': zip,
    'MESSAGE': clClean_(api.message, 1000),
    'PREFERRED CONTACT': ['Call', 'Text', 'Email'].indexOf(api.preferredContact) >= 0 ? api.preferredContact : 'Call',
    'HAS TRADE-IN': api.hasTradeIn === true,
    'LISTING ID': listingId,
    'LISTING SOURCE': f['SOURCE'] || '',
    'EXTERNAL ID': f['EXTERNAL ID'] || '',
    'VIN': f['VIN'] || '',
    'YEAR': f['YEAR'] || '',
    'MAKE': f['MAKE'] || '',
    'MODEL': f['MODEL'] || '',
    'PRICE': f['PRICE'] == null ? null : f['PRICE'],
    'SELLER TYPE': f['SELLER TYPE'] || 'Private',
    'DEALER NAME': f['DEALER NAME'] || '',
    'SELLER NAME': f['NAME'] || '',
    'SELLER PHONE': f['PHONE'] || '',
    'SELLER EMAIL': f['EMAIL'] || '',
    'CITY': f['CITY'] || '',
    'STATE': f['STATE'] || '',
    'ZIP': f['ZIP'] || '',
    'PAGE SOURCE': clClean_(api.pageSource, 120) || 'cars-page',
    'CONSENT': true,
    'CONSENT TEXT': clClean_(api.consentText, 500),
    'STATUS': 'New',
    // Default $39.99 per qualified lead (buy or not); +$159.01 sale bonus
    // on Sold = $199 total. Not owed until Legend qualifies and
    // sends/introduces the lead (admin Set fee / Sent to dealer).
    'FEE AMOUNT': 39.99,
    'FEE STATUS': 'Not set',
    'CREATED AT': now,
    'UPDATED AT': now
  };
  Object.keys(fields).forEach(function (k) {
    if (fields[k] === '' || fields[k] === null) delete fields[k];
  });
  var stored = false, recordId = '';
  try {
    var created = airtablePost('/' + BASE_ID + '/' + encodeURIComponent(carReferralsTable_()),
      { fields: fields, typecast: true });
    stored = true; recordId = created.id || '';
  } catch (err) {
    Logger.log('car referral Airtable failed (email still sent): ' + err);
  }
  // Email Legend immediately — buyer + car + seller contact + code.
  try {
    var car = [fields['YEAR'], fields['MAKE'], fields['MODEL']].filter(Boolean).join(' ');
    var lines = [
      'New JELLIIBEAN car referral ' + code, '',
      'Buyer: ' + name + ' · ' + phone + (email ? ' · ' + email : '') + ' · ZIP ' + zip,
      'Prefers: ' + fields['PREFERRED CONTACT'] + (fields['HAS TRADE-IN'] ? ' · HAS TRADE-IN' : ''),
      fields['MESSAGE'] ? 'Message: ' + fields['MESSAGE'] : '',
      '',
      'Car: ' + car + (fields['PRICE'] ? ' · $' + Number(fields['PRICE']).toLocaleString() : ''),
      'Where: ' + [fields['CITY'], fields['STATE']].filter(Boolean).join(', ') + ' ' + (fields['ZIP'] || ''),
      'VIN: ' + (fields['VIN'] || '—') + ' · Listing: ' + listingId +
        ' · Source: ' + (fields['LISTING SOURCE'] || '—') +
        (fields['EXTERNAL ID'] ? ' · External ID: ' + fields['EXTERNAL ID'] : ''),
      'Seller: ' + (fields['DEALER NAME'] || fields['SELLER NAME'] || '—') +
        ' (' + fields['SELLER TYPE'] + ') · ' + (fields['SELLER PHONE'] || 'no phone') +
        (fields['SELLER EMAIL'] ? ' · ' + fields['SELLER EMAIL'] : ''),
      'Page source: ' + fields['PAGE SOURCE'],
      '',
      'Default fee: $39.99 per qualified lead buy-or-not (not owed until qualified + sent); +$159.01 if they buy = $199 total.',
      stored ? 'Saved in Airtable CAR REFERRALS. Forward/introduce, then mark status + fee in Admin.'
             : 'NOT saved in Airtable yet — this email is the record. Create the CAR REFERRALS table.'
    ].filter(function (x) { return x !== ''; });
    GmailApp.sendEmail('legendthompsoncleaning@gmail.com',
      '🚗 Car referral ' + code + ': ' + car + ' — ' + name, lines.join('\n'));
  } catch (err2) { Logger.log('car referral email failed: ' + err2); }
  if (recordId && typeof crmAutoRouteLead_ === 'function') crmAutoRouteLead_('referral', recordId);
  return { ok: true, referralCode: code, id: recordId };
}

function refMap_(r) {
  var f = r.fields || {};
  return {
    id: r.id, code: f['REFERRAL CODE'] || '',
    buyerName: f['BUYER NAME'] || '', buyerPhone: f['BUYER PHONE'] || '',
    buyerEmail: f['BUYER EMAIL'] || '', buyerZip: f['BUYER ZIP'] || '',
    message: f['MESSAGE'] || '', preferredContact: f['PREFERRED CONTACT'] || '',
    hasTradeIn: !!f['HAS TRADE-IN'],
    listingId: f['LISTING ID'] || '', listingSource: f['LISTING SOURCE'] || '',
    externalId: f['EXTERNAL ID'] || '', vin: f['VIN'] || '',
    year: f['YEAR'] || '', make: f['MAKE'] || '', model: f['MODEL'] || '',
    price: f['PRICE'] || 0, sellerType: f['SELLER TYPE'] || '',
    dealerName: f['DEALER NAME'] || '', sellerName: f['SELLER NAME'] || '',
    sellerPhone: f['SELLER PHONE'] || '', sellerEmail: f['SELLER EMAIL'] || '',
    city: f['CITY'] || '', state: f['STATE'] || '', zip: f['ZIP'] || '',
    pageSource: f['PAGE SOURCE'] || '',
    status: f['STATUS'] || 'New',
    feeAmount: f['FEE AMOUNT'] == null ? 39.99 : f['FEE AMOUNT'], // $39.99 default
    feeStatus: f['FEE STATUS'] || 'Not set',
    notes: f['NOTES'] || '',
    createdAt: f['CREATED AT'] || r.createdTime, updatedAt: f['UPDATED AT'] || '',
    assignedDealerId: f['ASSIGNED DEALER ID'] || '',
    assignedDealerName: f['ASSIGNED DEALER NAME'] || '',
    assignedAt: f['ASSIGNED AT'] || '',
    dealerStatus: f['DEALER STATUS'] || '', dealerNotes: f['DEALER NOTES'] || ''
  };
}

function carReferralsList(api) {
  var d = customerAdminOk_(api); if (d) return d;
  try {
    var x = airtableGet('/' + BASE_ID + '/' + encodeURIComponent(carReferralsTable_()) + '?pageSize=100');
    var rows = (x.records || []).map(refMap_);
    rows.sort(function (a, b) { return String(b.createdAt).localeCompare(String(a.createdAt)); });
    return {
      ok: true, referrals: rows,
      newCount: rows.filter(function (r) { return r.status === 'New'; }).length,
      soldCount: rows.filter(function (r) { return r.status === 'Sold' || r.status === 'Fee paid'; }).length,
      feeOwed: rows.filter(function (r) { return r.feeStatus === 'Owed'; })
        .reduce(function (s, r) { return s + (Number(r.feeAmount) || 0); }, 0)
    };
  } catch (e) {
    return { ok: false, error: 'CAR REFERRALS table not ready yet — email alerts are the record until then.' };
  }
}

// Legend tracks: status New -> Sent to dealer -> Appointment -> Sold
// -> Fee paid (or Dead). Default fee: $39.99 per qualified lead buy-or-
// not, plus $159.01 sale bonus on Sold = $199 total (not $238.99). A signed
// dealer agreement may set a different amount on the referral card;
// a custom amount is preserved and not auto-bumped.
function carReferralUpdate(api) {
  var d = customerAdminOk_(api); if (d) return d;
  var id = clClean_(api.referralId, 40);
  if (!/^rec[A-Za-z0-9]+$/.test(id)) return { ok: false, error: 'Bad referral id.' };
  var f = { 'UPDATED AT': new Date().toISOString() };
  if (api.status) {
    if (['New', 'Sent to dealer', 'Appointment', 'Sold', 'Fee paid', 'Dead'].indexOf(api.status) < 0) {
      return { ok: false, error: 'Bad status.' };
    }
    f['STATUS'] = api.status;
    if (api.status === 'Fee paid') f['FEE STATUS'] = 'Paid';
  }
  if (api.feeAmount != null && api.feeAmount !== '') {
    var amt = clNum_(api.feeAmount);
    if (amt == null || amt < 0) return { ok: false, error: 'Fee amount must be a number.' };
    f['FEE AMOUNT'] = amt;
    if (!f['FEE STATUS']) f['FEE STATUS'] = amt > 0 ? 'Owed' : 'Waived';
  }
  if (api.status && ['Sent to dealer', 'Appointment', 'Sold'].indexOf(api.status) >= 0 &&
      (api.feeAmount == null || api.feeAmount === '') && !api.feeStatus) {
    // Qualified + sent: default $39.99 lead fee owed. On Sold, the
    // default becomes $199 total ($39.99 lead + $159.01 sale bonus).
    // A custom amount saved under a signed dealer agreement is
    // preserved and not auto-bumped; Waived stays waived.
    try {
      var cur = airtableGet('/' + BASE_ID + '/' + encodeURIComponent(carReferralsTable_()) + '/' + id);
      var cf = (cur && cur.fields) || {};
      var curAmt = cf['FEE AMOUNT'] == null ? 39.99 : Number(cf['FEE AMOUNT']);
      if (cf['FEE STATUS'] === 'Waived') {
        // leave fee fields untouched
      } else if (api.status === 'Sold' && cf['FEE STATUS'] === 'Paid' && curAmt === 39.99) {
        // $39.99 lead fee already paid: only the $159.01 bonus is now owed.
        f['FEE AMOUNT'] = 159.01;
        f['FEE STATUS'] = 'Owed';
        if (api.notes == null) {
          f['NOTES'] = clClean_(((cf['NOTES'] || '') +
            ' Sale bonus $159.01 owed; $39.99 lead fee already paid; $199 total.').trim(), 1000);
        }
      } else if (cf['FEE STATUS'] !== 'Paid') {
        f['FEE AMOUNT'] = (api.status === 'Sold' && curAmt === 39.99) ? 199 : curAmt;
        f['FEE STATUS'] = 'Owed';
      }
    } catch (e0) {
      f['FEE AMOUNT'] = api.status === 'Sold' ? 199 : 39.99;
      f['FEE STATUS'] = 'Owed';
    }
  }
  if (api.feeStatus) {
    if (['Not set', 'Owed', 'Paid', 'Waived'].indexOf(api.feeStatus) < 0) {
      return { ok: false, error: 'Bad fee status.' };
    }
    f['FEE STATUS'] = api.feeStatus;
  }
  if (api.notes != null) f['NOTES'] = clClean_(api.notes, 1000);
  try {
    airtablePatch('/' + BASE_ID + '/' + encodeURIComponent(carReferralsTable_()) + '/' + id,
      { fields: f, typecast: true });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: 'Update failed — check the CAR REFERRALS table fields.' };
  }
}
