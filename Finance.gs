// =====================================================================
// JELLIIBEAN Cars finance pre-qualification (Dec 24, 2026) — ADD-ON.
// Buyer taps "Check Financing" on a car detail (cars.html) -> pre-qual
// lead goes to Legend FIRST (email alert + Airtable FINANCE LEADS),
// Legend forwards to the seller/dealer. Buyer consents on the form to
// sharing with the seller/dealer for that car + their finance partners.
//
// SAFETY / COMPLIANCE: NO SSN, NO date of birth, NO bank info is
// collected here, and NO credit check is run. This is NOT a loan
// application, NOT an approval, and NOT a guarantee of financing.
// JELLIIBEAN is not the lender/broker/seller — the dealer/lender takes
// the full application (and any SSN) directly from the buyer. Never
// add SSN/DOB/bank fields to this form.
//
// Dispatch lines to add in Code.gs dispatchApi, before "Unknown action":
//   if (action === 'submitFinanceLead') return submitFinanceLead(api);
//   if (action === 'financeLeadsList') return financeLeadsList(api);
//   if (action === 'financeLeadUpdate') return financeLeadUpdate(api);
//
// Airtable: NEW table "FINANCE LEADS" in JelliiBean CRM base.
// Fields: LEAD CODE, BUYER NAME, BUYER PHONE, BUYER EMAIL, BUYER ZIP,
// MONTHLY INCOME [number], EMPLOYMENT, EMPLOYER, JOB TIME,
// DOWN PAYMENT [number], PAYMENT GOAL [number], HAS TRADE-IN [checkbox],
// TRADE DETAILS, TRADE PAYOFF [number], LISTING ID, LISTING SOURCE,
// EXTERNAL ID, VIN, YEAR, MAKE, MODEL, PRICE [number], SELLER TYPE,
// DEALER NAME, SELLER NAME, SELLER PHONE, SELLER EMAIL, CITY, STATE,
// ZIP, PAGE SOURCE, CONSENT [checkbox], CONSENT TEXT,
// STATUS [New,Sent to dealer,Dealer contacted,Appointment,Bought,Dead],
// NOTES, CREATED AT [datetime], UPDATED AT [datetime].
// Optional Script Property FINANCE_LEADS_TABLE = table id (tbl...).
// Safety net: every lead is ALSO emailed to Legend, so no lead is
// lost even before the table exists.
// Uses helpers from CustomerLeads.gs / Listings.gs / Referrals.gs:
// clClean_, clNum_, clEmail_, listingsTable_(), customerAdminOk_(),
// refCode_(), BASE_ID, airtableGet, airtablePost, airtablePatch.
// =====================================================================

function financeLeadsTable_() {
  return PropertiesService.getScriptProperties()
    .getProperty('FINANCE_LEADS_TABLE') || 'FINANCE LEADS';
}

function submitFinanceLead(api) {
  api = api || {};
  if (api.website) return { ok: true }; // honeypot: silently drop bots
  // Hard guard: never accept/store SSN, DOB, or bank data on this form.
  if (api.ssn || api.socialSecurity || api.dob || api.dateOfBirth ||
      api.bankAccount || api.routingNumber) {
    return { ok: false, error: 'Do not enter SSN, date of birth, or bank info here — the dealer takes the full application directly.' };
  }
  var name = clClean_(api.name, 120), phone = clClean_(api.phone, 40);
  var zip = clClean_(api.zip, 5), email = clEmail_(api.email);
  if (!name || !phone || !/^\d{5}$/.test(zip)) {
    return { ok: false, error: 'Please add your name, phone, and 5-digit ZIP.' };
  }
  if (!email) return { ok: false, error: 'Please add a valid email so the dealer can reach you.' };
  var income = clNum_(api.monthlyIncome);
  var employment = clClean_(api.employment, 60);
  var employments = ['Employed full-time', 'Employed part-time', 'Self-employed',
    'Retired', 'Other income', 'Not employed'];
  if (income == null || income <= 0 || employments.indexOf(employment) < 0) {
    return { ok: false, error: 'Please add your monthly income and employment so the dealer can pre-qualify you.' };
  }
  if (api.hasTradeIn === true && !clClean_(api.tradeDetails, 300)) {
    return { ok: false, error: 'Please add your trade-in year / make / model / miles.' };
  }
  if (api.consent !== true) {
    return { ok: false, error: 'Consent is required so JELLIIBEAN may share this with the seller/dealer and their finance partners.' };
  }
  var listingId = clClean_(api.listingId, 40);
  if (!/^rec[A-Za-z0-9]+$/.test(listingId)) {
    return { ok: false, error: 'Pick a car first, then tap Check Financing.' };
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
  var code = 'JB-F' + refCode_().substring(3), now = new Date().toISOString();
  var fields = {
    'LEAD CODE': code,
    'BUYER NAME': name,
    'BUYER PHONE': phone,
    'BUYER EMAIL': email,
    'BUYER ZIP': zip,
    'MONTHLY INCOME': income,
    'EMPLOYMENT': employment,
    'EMPLOYER': clClean_(api.employer, 120),
    'JOB TIME': clClean_(api.jobTime, 40),
    'DOWN PAYMENT': clNum_(api.downPayment),
    'PAYMENT GOAL': clNum_(api.paymentGoal),
    'HAS TRADE-IN': api.hasTradeIn === true,
    'TRADE DETAILS': api.hasTradeIn === true ? clClean_(api.tradeDetails, 300) : '',
    'TRADE PAYOFF': api.hasTradeIn === true ? clNum_(api.tradePayoff) : null,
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
    'PAGE SOURCE': clClean_(api.pageSource, 120) || 'cars-detail',
    'CONSENT': true,
    'CONSENT TEXT': clClean_(api.consentText, 600),
    'STATUS': 'New',
    'CREATED AT': now,
    'UPDATED AT': now
  };
  Object.keys(fields).forEach(function (k) {
    if (fields[k] === '' || fields[k] === null) delete fields[k];
  });
  var stored = false, recordId = '';
  try {
    var created = airtablePost('/' + BASE_ID + '/' + encodeURIComponent(financeLeadsTable_()),
      { fields: fields, typecast: true });
    stored = true; recordId = created.id || '';
  } catch (err) {
    Logger.log('finance lead Airtable failed (email still sent): ' + err);
  }
  // Email Legend immediately — buyer pre-qual + car + seller contact.
  try {
    var car = [fields['YEAR'], fields['MAKE'], fields['MODEL']].filter(Boolean).join(' ');
    var lines = [
      'New JELLIIBEAN finance pre-qual lead ' + code, '',
      'Buyer: ' + name + ' · ' + phone + ' · ' + email + ' · ZIP ' + zip,
      'Income: $' + Number(income).toLocaleString() + '/mo · ' + employment +
        (fields['EMPLOYER'] ? ' · ' + fields['EMPLOYER'] : '') +
        (fields['JOB TIME'] ? ' · ' + fields['JOB TIME'] : ''),
      'Down payment: $' + Number(fields['DOWN PAYMENT'] || 0).toLocaleString() +
        (fields['PAYMENT GOAL'] ? ' · Payment goal: $' + Number(fields['PAYMENT GOAL']).toLocaleString() + '/mo' : ''),
      fields['HAS TRADE-IN']
        ? 'Trade-in: ' + fields['TRADE DETAILS'] +
          (fields['TRADE PAYOFF'] ? ' · owes $' + Number(fields['TRADE PAYOFF']).toLocaleString() : '')
        : 'No trade-in',
      '',
      'Car: ' + car + (fields['PRICE'] ? ' · $' + Number(fields['PRICE']).toLocaleString() : ''),
      'Where: ' + [fields['CITY'], fields['STATE']].filter(Boolean).join(', ') + ' ' + (fields['ZIP'] || ''),
      'VIN: ' + (fields['VIN'] || '—') + ' · Listing: ' + listingId +
        ' · Source: ' + (fields['LISTING SOURCE'] || '—'),
      'Seller: ' + (fields['DEALER NAME'] || fields['SELLER NAME'] || '—') +
        ' (' + fields['SELLER TYPE'] + ') · ' + (fields['SELLER PHONE'] || 'no phone') +
        (fields['SELLER EMAIL'] ? ' · ' + fields['SELLER EMAIL'] : ''),
      'Page source: ' + fields['PAGE SOURCE'],
      '',
      'Pre-qual only: no SSN/DOB/bank collected, no credit pulled, not an approval. Buyer consented to sharing with the seller/dealer + finance partners.',
      stored ? 'Saved in Airtable FINANCE LEADS. Forward to the dealer, then mark status in Admin.'
             : 'NOT saved in Airtable yet — this email is the record. Create the FINANCE LEADS table.'
    ];
    GmailApp.sendEmail('legendthompsoncleaning@gmail.com',
      '💳 Finance pre-qual ' + code + ': ' + car + ' — ' + name, lines.join('\n'));
  } catch (err2) { Logger.log('finance lead email failed: ' + err2); }
  if (recordId && typeof crmAutoRouteLead_ === 'function') crmAutoRouteLead_('finance', recordId);
  return { ok: true, financeCode: code, id: recordId };
}

function finMap_(r) {
  var f = r.fields || {};
  return {
    id: r.id, code: f['LEAD CODE'] || '',
    buyerName: f['BUYER NAME'] || '', buyerPhone: f['BUYER PHONE'] || '',
    buyerEmail: f['BUYER EMAIL'] || '', buyerZip: f['BUYER ZIP'] || '',
    monthlyIncome: f['MONTHLY INCOME'] || 0, employment: f['EMPLOYMENT'] || '',
    employer: f['EMPLOYER'] || '', jobTime: f['JOB TIME'] || '',
    downPayment: f['DOWN PAYMENT'] || 0, paymentGoal: f['PAYMENT GOAL'] || 0,
    hasTradeIn: !!f['HAS TRADE-IN'], tradeDetails: f['TRADE DETAILS'] || '',
    tradePayoff: f['TRADE PAYOFF'] || 0,
    listingId: f['LISTING ID'] || '', listingSource: f['LISTING SOURCE'] || '',
    externalId: f['EXTERNAL ID'] || '', vin: f['VIN'] || '',
    year: f['YEAR'] || '', make: f['MAKE'] || '', model: f['MODEL'] || '',
    price: f['PRICE'] || 0, sellerType: f['SELLER TYPE'] || '',
    dealerName: f['DEALER NAME'] || '', sellerName: f['SELLER NAME'] || '',
    sellerPhone: f['SELLER PHONE'] || '', sellerEmail: f['SELLER EMAIL'] || '',
    city: f['CITY'] || '', state: f['STATE'] || '', zip: f['ZIP'] || '',
    pageSource: f['PAGE SOURCE'] || '',
    status: f['STATUS'] || 'New', notes: f['NOTES'] || '',
    createdAt: f['CREATED AT'] || r.createdTime, updatedAt: f['UPDATED AT'] || '',
    assignedDealerId: f['ASSIGNED DEALER ID'] || '',
    assignedDealerName: f['ASSIGNED DEALER NAME'] || '',
    assignedAt: f['ASSIGNED AT'] || '',
    dealerStatus: f['DEALER STATUS'] || '', dealerNotes: f['DEALER NOTES'] || ''
  };
}

function financeLeadsList(api) {
  var d = customerAdminOk_(api); if (d) return d;
  try {
    var x = airtableGet('/' + BASE_ID + '/' + encodeURIComponent(financeLeadsTable_()) + '?pageSize=100');
    var rows = (x.records || []).map(finMap_);
    rows.sort(function (a, b) { return String(b.createdAt).localeCompare(String(a.createdAt)); });
    return {
      ok: true, leads: rows,
      newCount: rows.filter(function (r) { return r.status === 'New'; }).length,
      boughtCount: rows.filter(function (r) { return r.status === 'Bought'; }).length
    };
  } catch (e) {
    return { ok: false, error: 'FINANCE LEADS table not ready yet — email alerts are the record until then.' };
  }
}

// Legend tracks: New -> Sent to dealer -> Dealer contacted ->
// Appointment -> Bought (or Dead). Approval/terms are the dealer's,
// never promised by JELLIIBEAN.
function financeLeadUpdate(api) {
  var d = customerAdminOk_(api); if (d) return d;
  var id = clClean_(api.leadId, 40);
  if (!/^rec[A-Za-z0-9]+$/.test(id)) return { ok: false, error: 'Bad lead id.' };
  var f = { 'UPDATED AT': new Date().toISOString() };
  if (api.status) {
    if (['New', 'Sent to dealer', 'Dealer contacted', 'Appointment', 'Bought', 'Dead']
        .indexOf(api.status) < 0) {
      return { ok: false, error: 'Bad status.' };
    }
    f['STATUS'] = api.status;
  }
  if (api.notes != null) f['NOTES'] = clClean_(api.notes, 1000);
  try {
    airtablePatch('/' + BASE_ID + '/' + encodeURIComponent(financeLeadsTable_()) + '/' + id,
      { fields: f, typecast: true });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: 'Update failed — check the FINANCE LEADS table fields.' };
  }
}
