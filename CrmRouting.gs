// =====================================================================
// JELLIIBEAN CRM lead delivery + automatic routing (Dec 24, 2026).
//
// DELIVERY: an assigned lead can be pushed into the dealer's own CRM
// (VinSolutions / Elead / generic) instead of only sitting in the
// dealer portal queue. Channels per dealer account:
//   - ADF XML Email / VinSolutions (ADF Email) / Elead (ADF Email):
//     industry-standard ADF 1.0 XML emailed to the CRM lead-import
//     address the DEALER provides (their CRM gives them that address;
//     JELLIIBEAN never guesses a VinSolutions/Elead endpoint).
//   - Generic CSV Email: one-row CSV attachment to that address.
//   - Webhook JSON: POST {event, lead, adfXml, csv} to dealer URL,
//     HMAC-SHA256 signature header if a secret is set.
//   - Webhook ADF XML: POST raw ADF XML (text/xml) to dealer URL.
// Auto-send (CRM AUTO SEND) fires when a lead is assigned/auto-routed.
// Every attempt is logged in CRM DELIVERIES. Test payload preview +
// send-test use a clearly-marked TEST lead, never a real customer.
//
// ROUTING: new customer/referral/finance leads auto-route to the best
// Active dealer by transparent score: territory (ZIP prefixes, dealer
// ZIP proximity, states/cities), vehicle (makes/models wanted),
// inventory match (dealer has an Approved listing matching the want),
// customer needs (finance pre-qual, trade-in, Sell/Buy/Trade, price /
// budget range), daily cap, and dealer priority. Hard rules (lead
// types, finance/trade preference, price range, territory ZIPs,
// inventory-only, cap) reject; the rest scores. Preview shows every
// dealer's score + reasons + rejections — never a black box.
// MANUAL OVERRIDE: Legend can assign any lead to any Active dealer
// bypassing the rules; auto-routing never moves a manually-assigned
// or already-assigned lead unless Legend forces it.
//
// SECURITY: webhook secret is write-only (never returned). Webhook URL
// must be https, no localhost/IP literals. Dealer self-config touches
// only their own account (session-checked). Admin actions need
// ADMIN_TOKEN. No SSN/DOB/bank in any payload — finance stays
// pre-qual (income/employment/down/trade only, as consented).
//
// Dispatch lines to add in Code.gs dispatchApi, before "Unknown action":
//   if (action === 'crmConfigList') return crmConfigList(api);
//   if (action === 'crmConfigUpdate') return crmConfigUpdate(api);
//   if (action === 'dealerCrmConfig') return dealerCrmConfig(api);
//   if (action === 'dealerCrmConfigUpdate') return dealerCrmConfigUpdate(api);
//   if (action === 'crmTestPayload') return crmTestPayload(api);
//   if (action === 'crmSendLead') return crmSendLead(api);
//   if (action === 'dealerCrmSendLead') return dealerCrmSendLead(api);
//   if (action === 'crmRoutePreview') return crmRoutePreview(api);
//   if (action === 'crmRouteLead') return crmRouteLead(api);
//   if (action === 'crmRouteUnassigned') return crmRouteUnassigned(api);
//   if (action === 'crmDeliveriesList') return crmDeliveriesList(api);
//
// Airtable (JelliiBean CRM base):
// Add to DEALER ACCOUNTS: CRM TYPE [None,ADF XML Email,
// VinSolutions (ADF Email),Elead (ADF Email),Generic CSV Email,
// Webhook JSON,Webhook ADF XML], CRM LEAD EMAIL, CRM WEBHOOK URL,
// CRM WEBHOOK SECRET, CRM SOURCE NAME, CRM AUTO SEND [checkbox],
// CRM LAST SENT AT [datetime], CRM LAST RESULT [long text],
// ROUTING ENABLED [checkbox], ROUTING PRIORITY [number],
// TERRITORY ZIPS [long text], TERRITORY STATES, TERRITORY CITIES,
// ROUTING MAKES, ROUTING MODELS, ROUTING LEAD TYPES,
// ROUTING MIN PRICE [number], ROUTING MAX PRICE [number],
// ROUTING FINANCE [Any,Finance only,No finance],
// ROUTING TRADE [Any,Trade only,No trade],
// ROUTING INVENTORY ONLY [checkbox], ROUTING DAILY CAP [number].
// Add to EACH of CUSTOMER LEADS / CAR REFERRALS / FINANCE LEADS:
// ROUTING STATUS [Unrouted,Auto-routed,Manual,No match,Override],
// ROUTING REASON [long text], ROUTING SCORE [number],
// ROUTED AT [datetime], MANUAL OVERRIDE [checkbox].
// NEW table "CRM DELIVERIES": DELIVERY CODE (primary text),
// DEALER ID, DEALER NAME, LEAD TYPE, LEAD ID, LEAD CODE, CHANNEL,
// DESTINATION, STATUS [Sent,Failed,Test], RESPONSE CODE [number],
// RESULT [long text], PAYLOAD HASH, CREATED AT [datetime].
// Optional Script Property CRM_DELIVERIES_TABLE = table id (tbl...).
// Uses helpers: clClean_, clNum_, clEmail_, customerAdminOk_(),
// dealerSession_(), dealerPublic_(), dealerCustomerLead_(),
// dealerReferralLead_(), dealerFinanceLead_(), dealerAccountsTable_(),
// customerLeadsTable_(), carReferralsTable_(), financeLeadsTable_(),
// listingsTable_(), sha256hex(), BASE_ID, airtableGet/Post/Patch.
// =====================================================================

function crmDeliveriesTable_() {
  return PropertiesService.getScriptProperties()
    .getProperty('CRM_DELIVERIES_TABLE') || 'CRM DELIVERIES';
}
var CRM_TYPES = ['None', 'ADF XML Email', 'VinSolutions (ADF Email)',
  'Elead (ADF Email)', 'Generic CSV Email', 'Webhook JSON',
  'Webhook ADF XML'];

function crmLeadTable_(type) {
  var tables = { customer: customerLeadsTable_(),
    referral: carReferralsTable_(), finance: financeLeadsTable_() };
  return tables[type] || '';
}
function crmList_(v) {
  return String(v || '').split(/[\n,;|]+/).map(function (s) {
    return s.trim();
  }).filter(Boolean);
}
function crmNorm_(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

// ---------- unified lead (from any of the 3 lead tables) ----------

function crmLead_(type, rec) {
  var f = rec.fields || {};
  var base = type === 'customer' ? dealerCustomerLead_(rec)
    : type === 'referral' ? dealerReferralLead_(rec)
    : dealerFinanceLead_(rec);
  var year = f['YEAR'] || '', make = f['MAKE'] || '', model = f['MODEL'] || '';
  // Customer Sell/Trade: YEAR/MAKE/MODEL = their current car; WANT =
  // the car they want. Buy: WANT only. Referral/finance: picked car.
  var want = f['WANT'] || '';
  var price = Number(f['PRICE'] || f['BUDGET'] || f['ASKING PRICE'] || 0);
  var comments = [];
  if (type === 'customer') {
    comments.push('JELLIIBEAN customer lead: ' + (f['TYPE'] || '') +
      (f['TYPE'] === 'Sell' ? ' (sell, no trade)'
        : f['TYPE'] === 'Buy' ? ' (buy, no trade)'
        : ' (trade-in, switch cars)'));
    if (want) comments.push('Wants: ' + want);
    if (f['BUDGET']) comments.push('Budget: $' + Number(f['BUDGET']).toLocaleString());
    if (f['PAYMENT GOAL']) comments.push('Payment goal: $' + Number(f['PAYMENT GOAL']).toLocaleString() + '/mo');
    if (f['DOWN PAYMENT']) comments.push('Down payment: $' + Number(f['DOWN PAYMENT']).toLocaleString());
    if (f['TIMELINE']) comments.push('Timeline: ' + f['TIMELINE']);
    if (f['ASKING PRICE']) comments.push('Asking price: $' + Number(f['ASKING PRICE']).toLocaleString());
    if (f['MILES']) comments.push('Miles: ' + f['MILES']);
    if (f['CONDITION']) comments.push('Condition: ' + f['CONDITION']);
    if (f['QUOTE AMOUNT']) comments.push('JELLIIBEAN written quote: $' +
      Number(f['QUOTE AMOUNT']).toLocaleString() + ' (' + (f['QUOTE TYPE'] || '') + ')');
    if (f['APPOINTMENT AT']) comments.push('Appointment: ' + f['APPOINTMENT AT'] +
      (f['APPOINTMENT ADDRESS'] ? ' at ' + f['APPOINTMENT ADDRESS'] : ''));
  } else if (type === 'referral') {
    comments.push('JELLIIBEAN vehicle interest lead (buyer picked this vehicle).');
    if (f['PREFERRED CONTACT']) comments.push('Prefers: ' + f['PREFERRED CONTACT']);
    if (f['HAS TRADE-IN']) comments.push('Has a trade-in.');
  } else {
    comments.push('JELLIIBEAN finance PRE-QUAL lead (no SSN/DOB/bank collected, ' +
      'no credit pulled, not an approval — dealer takes the full application).');
    if (f['MONTHLY INCOME']) comments.push('Monthly income: $' + Number(f['MONTHLY INCOME']).toLocaleString());
    if (f['EMPLOYMENT']) comments.push('Employment: ' + f['EMPLOYMENT'] +
      (f['EMPLOYER'] ? ' at ' + f['EMPLOYER'] : '') +
      (f['JOB TIME'] ? ' (' + f['JOB TIME'] + ')' : ''));
    if (f['DOWN PAYMENT']) comments.push('Down payment: $' + Number(f['DOWN PAYMENT']).toLocaleString());
    if (f['PAYMENT GOAL']) comments.push('Payment goal: $' + Number(f['PAYMENT GOAL']).toLocaleString() + '/mo');
    if (f['HAS TRADE-IN']) comments.push('Trade-in: ' + (f['TRADE DETAILS'] || 'yes') +
      (f['TRADE PAYOFF'] ? ' · owes $' + Number(f['TRADE PAYOFF']).toLocaleString() : ''));
  }
  if (base.message) comments.push('Customer message: ' + base.message);
  if (base.code) comments.push('JELLIIBEAN lead code: ' + base.code);
  var interest = type === 'customer'
    ? (f['TYPE'] === 'Sell' ? 'sell' : f['TYPE'] === 'Trade' ? 'trade-in' : 'buy')
    : 'buy';
  return { leadType: type, id: rec.id, code: base.code || rec.id,
    subType: base.subType || '', interest: interest,
    name: base.name || '', phone: base.phone || '', email: base.email || '',
    zip: base.zip || '', year: year, make: make, model: model,
    car: base.car || [year, make, model].filter(Boolean).join(' '),
    want: want, vin: base.vin || '', price: price,
    miles: f['MILES'] || '', hasTradeIn: !!base.hasTradeIn,
    tradeDetails: f['TRADE DETAILS'] || '',
    budget: Number(f['BUDGET'] || 0),
    downPayment: Number(f['DOWN PAYMENT'] || 0),
    paymentGoal: Number(f['PAYMENT GOAL'] || 0),
    monthlyIncome: Number(f['MONTHLY INCOME'] || 0),
    status: base.status || 'New', heat: base.heat || '',
    assignedDealerId: f['ASSIGNED DEALER ID'] || '',
    assignedDealerName: f['ASSIGNED DEALER NAME'] || '',
    manualOverride: !!f['MANUAL OVERRIDE'],
    listingId: f['LISTING ID'] || '', externalId: f['EXTERNAL ID'] || '',
    city: f['CITY'] || '', state: f['STATE'] || '',
    comments: comments.join('\n'),
    createdAt: base.createdAt || rec.createdTime || '' };
}
function crmGetLead_(type, id) {
  var table = crmLeadTable_(type);
  if (!table || !/^rec[A-Za-z0-9]+$/.test(id || '')) return null;
  try {
    return crmLead_(type, airtableGet('/' + BASE_ID + '/' +
      encodeURIComponent(table) + '/' + id));
  } catch (e) { return null; }
}

// ---------- ADF XML 1.0 + CSV payloads ----------

function crmXmlEsc_(v) {
  return String(v == null ? '' : v).replace(/&/g, '&amp;')
    .replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}
function crmNameParts_(name) {
  var parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return { first: 'Customer', last: '' };
  if (parts.length === 1) return { first: parts[0], last: '' };
  return { first: parts[0], last: parts.slice(1).join(' ') };
}
function crmAdfXml_(lead, dealer, sourceName) {
  var n = crmNameParts_(lead.name);
  var source = clClean_(sourceName, 80) || 'JELLIIBEAN';
  var vehicle = '';
  if (lead.year || lead.make || lead.model || lead.want) {
    // Sell: vehicle = customer's car. Trade/Buy/referral/finance:
    // vehicle = wanted/picked car when known, else current car.
    var y = lead.year, mk = lead.make, md = lead.model;
    if (lead.interest === 'buy' && lead.want && !mk) {
      var w = String(lead.want).trim().split(/\s+/);
      if (/^(19|20)\d{2}$/.test(w[0])) { y = w.shift(); }
      mk = w.shift() || ''; md = w.join(' ');
    }
    vehicle = '  <vehicle interest="' + lead.interest + '" status="used">\n' +
      (y ? '    <year>' + crmXmlEsc_(y) + '</year>\n' : '') +
      (mk ? '    <make>' + crmXmlEsc_(mk) + '</make>\n' : '') +
      (md ? '    <model>' + crmXmlEsc_(md) + '</model>\n' : '') +
      (lead.vin ? '    <vin>' + crmXmlEsc_(lead.vin) + '</vin>\n' : '') +
      (lead.price ? '    <price type="asking">' + Number(lead.price) + '</price>\n' : '') +
      '  </vehicle>\n';
  }
  var trade = '';
  if (lead.hasTradeIn && (lead.tradeDetails || lead.interest === 'trade-in')) {
    trade = '  <vehicle interest="trade-in" status="used">\n' +
      (lead.interest === 'trade-in' && lead.year
        ? '    <year>' + crmXmlEsc_(lead.year) + '</year>\n' : '') +
      (lead.interest === 'trade-in' && lead.make
        ? '    <make>' + crmXmlEsc_(lead.make) + '</make>\n' : '') +
      (lead.interest === 'trade-in' && lead.model
        ? '    <model>' + crmXmlEsc_(lead.model) + '</model>\n' : '') +
      (lead.vin && lead.interest === 'trade-in'
        ? '    <vin>' + crmXmlEsc_(lead.vin) + '</vin>\n' : '') +
      '  </vehicle>\n';
  }
  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<?adf version="1.0"?>\n<adf>\n<prospect>\n' +
    '  <id sequence="1" source="' + crmXmlEsc_(source) + '">' +
      crmXmlEsc_(lead.code) + '</id>\n' +
    '  <requestdate>' + crmXmlEsc_(lead.createdAt || new Date().toISOString()) +
      '</requestdate>\n' + vehicle + trade +
    '  <customer>\n    <contact>\n' +
    '      <name part="first">' + crmXmlEsc_(n.first) + '</name>\n' +
    (n.last ? '      <name part="last">' + crmXmlEsc_(n.last) + '</name>\n' : '') +
    (lead.email ? '      <email>' + crmXmlEsc_(lead.email) + '</email>\n' : '') +
    (lead.phone ? '      <phone type="voice" time="nopreference">' +
      crmXmlEsc_(lead.phone) + '</phone>\n' : '') +
    (lead.zip ? '      <address>\n        <postalcode>' +
      crmXmlEsc_(lead.zip) + '</postalcode>\n        <country>US</country>\n' +
      '      </address>\n' : '') +
    '    </contact>\n' +
    '    <comments>' + crmXmlEsc_(lead.comments) + '</comments>\n' +
    '  </customer>\n' +
    '  <vendor>\n    <vendorname>' +
      crmXmlEsc_((dealer && dealer.dealerName) || '') + '</vendorname>\n' +
    '    <contact>\n      <name part="full">' +
      crmXmlEsc_((dealer && dealer.dealerName) || '') + '</name>\n' +
    ((dealer && dealer.email) ? '      <email>' + crmXmlEsc_(dealer.email) +
      '</email>\n' : '') +
    ((dealer && dealer.phone) ? '      <phone type="voice">' +
      crmXmlEsc_(dealer.phone) + '</phone>\n' : '') +
    '    </contact>\n  </vendor>\n' +
    '  <provider>\n    <name part="full">' + crmXmlEsc_(source) + '</name>\n' +
    '    <service>JELLIIBEAN lead delivery</service>\n' +
    '    <url>https://jelliibeanapp.github.io/</url>\n  </provider>\n' +
    '</prospect>\n</adf>\n';
}
var CRM_CSV_HEAD = ['LeadCode', 'LeadType', 'SubType', 'Interest', 'Name',
  'Phone', 'Email', 'ZIP', 'Year', 'Make', 'Model', 'Want', 'VIN', 'Price',
  'Budget', 'DownPayment', 'PaymentGoal', 'MonthlyIncome', 'HasTradeIn',
  'TradeDetails', 'Heat', 'Status', 'DealerName', 'Comments', 'CreatedAt'];
function crmCsv_(lead, dealer) {
  function q(v) {
    return '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
  }
  var row = [lead.code, lead.leadType, lead.subType, lead.interest, lead.name,
    lead.phone, lead.email, lead.zip, lead.year, lead.make, lead.model,
    lead.want, lead.vin, lead.price || '', lead.budget || '',
    lead.downPayment || '', lead.paymentGoal || '', lead.monthlyIncome || '',
    lead.hasTradeIn ? 'Yes' : '', lead.tradeDetails, lead.heat, lead.status,
    (dealer && dealer.dealerName) || '', lead.comments, lead.createdAt];
  return CRM_CSV_HEAD.join(',') + '\n' + row.map(q).join(',') + '\n';
}
function crmJsonPayload_(lead, dealer, sourceName, eventName) {
  return { event: eventName || 'lead.assigned', source: sourceName || 'JELLIIBEAN',
    sentAt: new Date().toISOString(),
    dealer: { id: dealer.id, name: dealer.dealerName },
    lead: lead, adfXml: crmAdfXml_(lead, dealer, sourceName),
    csv: crmCsv_(lead, dealer) };
}

// ---------- dealer CRM + routing config ----------

function crmConfigOf_(rec) {
  var f = (rec && rec.fields) || {};
  return { dealerId: rec.id, dealerName: f['DEALER NAME'] || '',
    status: f['STATUS'] || 'Pending',
    crmType: f['CRM TYPE'] || 'None',
    crmLeadEmail: f['CRM LEAD EMAIL'] || '',
    crmWebhookUrl: f['CRM WEBHOOK URL'] || '',
    crmSecretSet: !!f['CRM WEBHOOK SECRET'],
    crmSourceName: f['CRM SOURCE NAME'] || 'JELLIIBEAN',
    crmAutoSend: !!f['CRM AUTO SEND'],
    crmLastSentAt: f['CRM LAST SENT AT'] || '',
    crmLastResult: f['CRM LAST RESULT'] || '',
    routingEnabled: !!f['ROUTING ENABLED'],
    routingPriority: Number(f['ROUTING PRIORITY'] || 0),
    territoryZips: f['TERRITORY ZIPS'] || '',
    territoryStates: f['TERRITORY STATES'] || '',
    territoryCities: f['TERRITORY CITIES'] || '',
    routingMakes: f['ROUTING MAKES'] || '',
    routingModels: f['ROUTING MODELS'] || '',
    routingLeadTypes: f['ROUTING LEAD TYPES'] || '',
    routingMinPrice: f['ROUTING MIN PRICE'] == null ? '' : Number(f['ROUTING MIN PRICE']),
    routingMaxPrice: f['ROUTING MAX PRICE'] == null ? '' : Number(f['ROUTING MAX PRICE']),
    routingFinance: f['ROUTING FINANCE'] || 'Any',
    routingTrade: f['ROUTING TRADE'] || 'Any',
    routingInventoryOnly: !!f['ROUTING INVENTORY ONLY'],
    routingDailyCap: f['ROUTING DAILY CAP'] == null ? '' : Number(f['ROUTING DAILY CAP']) };
}
function crmAllDealers_() {
  var x = airtableGet('/' + BASE_ID + '/' +
    encodeURIComponent(dealerAccountsTable_()) + '?pageSize=100');
  return x.records || [];
}
function crmValidateConfig_(api, cur) {
  var type = api.crmType != null ? clClean_(api.crmType, 40) : cur.crmType;
  if (CRM_TYPES.indexOf(type) < 0) return 'Bad CRM type.';
  var email = api.crmLeadEmail != null
    ? clEmail_(api.crmLeadEmail) : cur.crmLeadEmail;
  if (api.crmLeadEmail && !email) return 'CRM lead email is not valid.';
  if (/Email\)?$/.test(type) && !email) {
    return 'Add the CRM lead-import email your CRM gave you (VinSolutions/Elead/generic ADF or CSV).';
  }
  var url = api.crmWebhookUrl != null
    ? clClean_(api.crmWebhookUrl, 500) : cur.crmWebhookUrl;
  if (/^Webhook/.test(type) && !url) return 'Add your webhook URL.';
  if (url && !crmWebhookUrlOk_(url)) {
    return 'Webhook URL must be a public https:// address (no localhost or IP address).';
  }
  return '';
}
function crmWebhookUrlOk_(url) {
  if (!/^https:\/\/[^\s]+$/i.test(url)) return false;
  var host = url.replace(/^https:\/\//i, '').split(/[\/?#:]/)[0].toLowerCase();
  if (!host || host === 'localhost' || /\.local$/.test(host)) return false;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return false;
  return host.indexOf('.') > 0;
}
function crmConfigFields_(api) {
  var fields = { 'UPDATED AT': new Date().toISOString() };
  function set(key, val) { if (val != null) fields[key] = val; }
  set('CRM TYPE', api.crmType != null ? clClean_(api.crmType, 40) : null);
  set('CRM LEAD EMAIL', api.crmLeadEmail != null ? clEmail_(api.crmLeadEmail) : null);
  set('CRM WEBHOOK URL', api.crmWebhookUrl != null ? clClean_(api.crmWebhookUrl, 500) : null);
  // Secret is write-only: only replaced when a new one is sent, or
  // cleared with crmClearSecret. Never returned by any action.
  if (api.crmClearSecret === true) fields['CRM WEBHOOK SECRET'] = '';
  else if (api.crmWebhookSecret) {
    fields['CRM WEBHOOK SECRET'] = clClean_(api.crmWebhookSecret, 200);
  }
  set('CRM SOURCE NAME', api.crmSourceName != null ? clClean_(api.crmSourceName, 80) : null);
  set('CRM AUTO SEND', api.crmAutoSend != null ? api.crmAutoSend === true : null);
  set('ROUTING ENABLED', api.routingEnabled != null ? api.routingEnabled === true : null);
  set('ROUTING PRIORITY', api.routingPriority != null ? clNum_(api.routingPriority) : null);
  set('TERRITORY ZIPS', api.territoryZips != null ? clClean_(api.territoryZips, 1000) : null);
  set('TERRITORY STATES', api.territoryStates != null ? clClean_(api.territoryStates, 300).toUpperCase() : null);
  set('TERRITORY CITIES', api.territoryCities != null ? clClean_(api.territoryCities, 500) : null);
  set('ROUTING MAKES', api.routingMakes != null ? clClean_(api.routingMakes, 500) : null);
  set('ROUTING MODELS', api.routingModels != null ? clClean_(api.routingModels, 500) : null);
  set('ROUTING LEAD TYPES', api.routingLeadTypes != null ? clClean_(api.routingLeadTypes, 200) : null);
  set('ROUTING MIN PRICE', api.routingMinPrice != null
    ? (api.routingMinPrice === '' ? null : clNum_(api.routingMinPrice)) : null);
  set('ROUTING MAX PRICE', api.routingMaxPrice != null
    ? (api.routingMaxPrice === '' ? null : clNum_(api.routingMaxPrice)) : null);
  if (api.routingFinance != null) {
    if (['Any', 'Finance only', 'No finance'].indexOf(api.routingFinance) < 0) {
      return null;
    }
    fields['ROUTING FINANCE'] = api.routingFinance;
  }
  if (api.routingTrade != null) {
    if (['Any', 'Trade only', 'No trade'].indexOf(api.routingTrade) < 0) {
      return null;
    }
    fields['ROUTING TRADE'] = api.routingTrade;
  }
  set('ROUTING INVENTORY ONLY',
    api.routingInventoryOnly != null ? api.routingInventoryOnly === true : null);
  set('ROUTING DAILY CAP', api.routingDailyCap != null
    ? (api.routingDailyCap === '' ? null : clNum_(api.routingDailyCap)) : null);
  return fields;
}
function crmSaveConfig_(dealerId, api) {
  var rec;
  try {
    rec = airtableGet('/' + BASE_ID + '/' +
      encodeURIComponent(dealerAccountsTable_()) + '/' + dealerId);
  } catch (e) { return { ok: false, error: 'Dealer account not found.' }; }
  var err = crmValidateConfig_(api, crmConfigOf_(rec));
  if (err) return { ok: false, error: err };
  var fields = crmConfigFields_(api);
  if (!fields) return { ok: false, error: 'Bad finance/trade routing choice.' };
  try {
    var saved = airtablePatch('/' + BASE_ID + '/' +
      encodeURIComponent(dealerAccountsTable_()) + '/' + dealerId,
      { fields: fields, typecast: true });
    return { ok: true, config: crmConfigOf_(saved) };
  } catch (e2) {
    return { ok: false, error: 'Save failed — add the CRM/routing fields to DEALER ACCOUNTS first (see CrmRouting.gs header).' };
  }
}
function crmConfigList(api) {
  var d = customerAdminOk_(api); if (d) return d;
  try {
    return { ok: true, configs: crmAllDealers_().map(crmConfigOf_) };
  } catch (e) {
    return { ok: false, error: 'DEALER ACCOUNTS table not ready yet.' };
  }
}
function crmConfigUpdate(api) {
  var d = customerAdminOk_(api); if (d) return d;
  var id = clClean_(api && api.dealerId, 40);
  if (!/^rec[A-Za-z0-9]+$/.test(id)) return { ok: false, error: 'Bad dealer id.' };
  return crmSaveConfig_(id, api);
}
function dealerCrmConfig(api) {
  var dealerId = dealerSession_(api);
  if (!dealerId) return { ok: false, error: 'login' };
  try {
    var rec = airtableGet('/' + BASE_ID + '/' +
      encodeURIComponent(dealerAccountsTable_()) + '/' + dealerId);
    return { ok: true, config: crmConfigOf_(rec) };
  } catch (e) { return { ok: false, error: 'login' }; }
}
function dealerCrmConfigUpdate(api) {
  var dealerId = dealerSession_(api);
  if (!dealerId) return { ok: false, error: 'login' };
  return crmSaveConfig_(dealerId, api || {});
}

// ---------- delivery ----------

function crmLogDelivery_(dealer, lead, channel, destination, status,
    responseCode, result, payload) {
  try {
    airtablePost('/' + BASE_ID + '/' +
      encodeURIComponent(crmDeliveriesTable_()), { fields: {
        'DELIVERY CODE': 'JB-D' + refCode_().substring(3),
        'DEALER ID': dealer.id, 'DEALER NAME': dealer.dealerName,
        'LEAD TYPE': lead.leadType, 'LEAD ID': lead.id,
        'LEAD CODE': lead.code, 'CHANNEL': channel,
        'DESTINATION': destination, 'STATUS': status,
        'RESPONSE CODE': responseCode || null,
        'RESULT': clClean_(result, 1000),
        'PAYLOAD HASH': sha256hex(payload || ''),
        'CREATED AT': new Date().toISOString() }, typecast: true });
  } catch (e) { Logger.log('CRM delivery log failed: ' + e); }
  try {
    airtablePatch('/' + BASE_ID + '/' +
      encodeURIComponent(dealerAccountsTable_()) + '/' + dealer.id,
      { fields: { 'CRM LAST SENT AT': new Date().toISOString(),
          'CRM LAST RESULT': status + ' · ' + channel + ' · ' +
            clClean_(result, 300) }, typecast: true });
  } catch (e2) { /* config fields may not exist yet */ }
}
function crmHmacHex_(body, secret) {
  var bytes = Utilities.computeHmacSha256Signature(body, secret);
  var hex = '';
  for (var i = 0; i < bytes.length; i++) {
    var v = bytes[i] < 0 ? bytes[i] + 256 : bytes[i];
    hex += ('0' + v.toString(16)).slice(-2);
  }
  return hex;
}
// Delivers one lead to one dealer via their configured channel.
// isTest: clearly-marked test payload. Returns {ok, channel, result}.
function crmDeliver_(dealerRec, lead, isTest) {
  var cfg = crmConfigOf_(dealerRec);
  var dealer = dealerPublic_(dealerRec);
  var type = cfg.crmType;
  if (!type || type === 'None') {
    return { ok: false, channel: 'None',
      result: 'No CRM delivery set up for this dealer (portal queue only).' };
  }
  var source = cfg.crmSourceName || 'JELLIIBEAN';
  var adf = crmAdfXml_(lead, dealer, source);
  var csv = crmCsv_(lead, dealer);
  var subject = (isTest ? 'TEST ' : '') + 'JELLIIBEAN lead ' + lead.code +
    ' — ' + lead.name + (lead.car ? ' · ' + lead.car : '');
  try {
    if (/Email\)?$/.test(type)) {
      if (!cfg.crmLeadEmail) throw new Error('CRM lead email missing.');
      if (type === 'Generic CSV Email') {
        GmailApp.sendEmail(cfg.crmLeadEmail, subject,
          (isTest ? 'TEST payload from JELLIIBEAN — not a real customer.\n\n' : '') +
          'JELLIIBEAN lead ' + lead.code + ' attached as CSV.\n\n' + lead.comments,
          { name: 'JELLIIBEAN', attachments: [Utilities.newBlob(csv,
            'text/csv', 'jelliibean-lead-' + lead.code + '.csv')] });
        crmLogDelivery_(dealer, lead, type, cfg.crmLeadEmail,
          isTest ? 'Test' : 'Sent', 200, 'CSV email sent', csv);
      } else {
        // ADF: body is pure XML so VinSolutions/Elead/generic ADF
        // parsers can read it directly.
        GmailApp.sendEmail(cfg.crmLeadEmail, subject, adf,
          { name: 'JELLIIBEAN' });
        crmLogDelivery_(dealer, lead, type, cfg.crmLeadEmail,
          isTest ? 'Test' : 'Sent', 200, 'ADF XML email sent', adf);
      }
      return { ok: true, channel: type,
        result: 'Sent to ' + cfg.crmLeadEmail };
    }
    // Webhook channels.
    if (!crmWebhookUrlOk_(cfg.crmWebhookUrl)) {
      throw new Error('Webhook URL missing or not a public https address.');
    }
    var isJson = type === 'Webhook JSON';
    var body = isJson
      ? JSON.stringify(crmJsonPayload_(lead, dealer, source,
          isTest ? 'lead.test' : 'lead.assigned'))
      : adf;
    var headers = { 'X-JELLIIBEAN-Event': isTest ? 'lead.test' : 'lead.assigned',
      'X-JELLIIBEAN-Lead-Code': lead.code };
    var secret = (dealerRec.fields || {})['CRM WEBHOOK SECRET'] || '';
    if (secret) {
      headers['X-JELLIIBEAN-Signature'] =
        'sha256=' + crmHmacHex_(body, secret);
    }
    var res = UrlFetchApp.fetch(cfg.crmWebhookUrl, { method: 'post',
      contentType: isJson ? 'application/json' : 'text/xml',
      headers: headers, payload: body, muteHttpExceptions: true,
      followRedirects: false });
    var code = res.getResponseCode();
    var okHttp = code >= 200 && code < 300;
    var dest = cfg.crmWebhookUrl.replace(/^https:\/\//i, '').split('/')[0];
    crmLogDelivery_(dealer, lead, type, dest,
      isTest ? 'Test' : (okHttp ? 'Sent' : 'Failed'), code,
      'HTTP ' + code + ' ' + clClean_(res.getContentText(), 200), body);
    return { ok: okHttp, channel: type,
      result: okHttp ? 'Webhook accepted (HTTP ' + code + ')'
        : 'Webhook returned HTTP ' + code };
  } catch (e) {
    crmLogDelivery_(dealer, lead, type, cfg.crmLeadEmail || cfg.crmWebhookUrl,
      'Failed', 0, String(e && e.message || e), adf);
    return { ok: false, channel: type,
      result: 'Delivery failed: ' + (e && e.message || e) };
  }
}
function crmTestLead_() {
  return { leadType: 'referral', id: 'test', code: 'JB-TEST01',
    subType: 'Interested', interest: 'buy', name: 'Test Customer',
    phone: '253-555-0100', email: 'test@example.com', zip: '98467',
    year: '2020', make: 'Toyota', model: 'Camry', car: '2020 Toyota Camry',
    want: '', vin: '4T1B11HK0LU000001', price: 21995, miles: '',
    hasTradeIn: true, tradeDetails: '2015 Honda Accord 120k miles',
    budget: 0, downPayment: 2000, paymentGoal: 400, monthlyIncome: 0,
    status: 'New', heat: 'Hot', assignedDealerId: '', assignedDealerName: '',
    manualOverride: false, listingId: '', externalId: '', city: 'Tacoma',
    state: 'WA',
    comments: 'TEST payload from JELLIIBEAN — not a real customer. ' +
      'If this appears in your CRM, lead delivery works. Delete it.',
    createdAt: new Date().toISOString() };
}
// Preview (no send) or send-test, for admin (any dealer) or a dealer
// (own config only). api.sendTest=true actually delivers the TEST lead.
function crmTestPayload(api) {
  api = api || {};
  var dealerId = clClean_(api.dealerId, 40);
  if (api.dealerToken) {
    dealerId = dealerSession_(api);
    if (!dealerId) return { ok: false, error: 'login' };
  } else {
    var d = customerAdminOk_(api); if (d) return d;
  }
  if (!/^rec[A-Za-z0-9]+$/.test(dealerId || '')) {
    return { ok: false, error: 'Pick a dealer first.' };
  }
  var rec;
  try {
    rec = airtableGet('/' + BASE_ID + '/' +
      encodeURIComponent(dealerAccountsTable_()) + '/' + dealerId);
  } catch (e) { return { ok: false, error: 'Dealer account not found.' }; }
  var cfg = crmConfigOf_(rec);
  var dealer = dealerPublic_(rec);
  var lead = crmTestLead_();
  var out = { ok: true, config: cfg,
    adfXml: crmAdfXml_(lead, dealer, cfg.crmSourceName),
    csv: crmCsv_(lead, dealer),
    json: crmJsonPayload_(lead, dealer, cfg.crmSourceName, 'lead.test') };
  if (api.sendTest === true) {
    out.delivery = crmDeliver_(rec, lead, true);
  }
  return out;
}
function crmSendLead(api) {
  var d = customerAdminOk_(api); if (d) return d;
  var lead = crmGetLead_(clClean_(api && api.leadType, 20),
    clClean_(api && api.leadId, 40));
  if (!lead) return { ok: false, error: 'Lead not found.' };
  var dealerId = clClean_(api.dealerId, 40) || lead.assignedDealerId;
  if (!dealerId) {
    return { ok: false, error: 'Assign the lead to a dealer first (or pick one).' };
  }
  var rec;
  try {
    rec = airtableGet('/' + BASE_ID + '/' +
      encodeURIComponent(dealerAccountsTable_()) + '/' + dealerId);
  } catch (e) { return { ok: false, error: 'Dealer account not found.' }; }
  var r = crmDeliver_(rec, lead, false);
  return { ok: r.ok, channel: r.channel, result: r.result,
    error: r.ok ? '' : r.result };
}
function dealerCrmSendLead(api) {
  var dealerId = dealerSession_(api);
  if (!dealerId) return { ok: false, error: 'login' };
  var lead = crmGetLead_(clClean_(api && api.leadType, 20),
    clClean_(api && api.leadId, 40));
  // Own assigned leads only — same rule as the portal queue.
  if (!lead || lead.assignedDealerId !== dealerId) {
    return { ok: false, error: 'Lead not found.' };
  }
  var rec = airtableGet('/' + BASE_ID + '/' +
    encodeURIComponent(dealerAccountsTable_()) + '/' + dealerId);
  var r = crmDeliver_(rec, lead, false);
  return { ok: r.ok, channel: r.channel, result: r.result,
    error: r.ok ? '' : r.result };
}
function crmDeliveriesList(api) {
  var d = customerAdminOk_(api); if (d) return d;
  try {
    var x = airtableGet('/' + BASE_ID + '/' +
      encodeURIComponent(crmDeliveriesTable_()) + '?pageSize=100');
    var rows = (x.records || []).map(function (r) {
      var f = r.fields || {};
      return { id: r.id, code: f['DELIVERY CODE'] || '',
        dealerName: f['DEALER NAME'] || '', leadType: f['LEAD TYPE'] || '',
        leadCode: f['LEAD CODE'] || '', channel: f['CHANNEL'] || '',
        destination: f['DESTINATION'] || '', status: f['STATUS'] || '',
        responseCode: f['RESPONSE CODE'] || '', result: f['RESULT'] || '',
        createdAt: f['CREATED AT'] || r.createdTime || '' };
    });
    rows.sort(function (a, b) {
      return String(b.createdAt).localeCompare(String(a.createdAt));
    });
    return { ok: true, deliveries: rows.slice(0, 50) };
  } catch (e) {
    return { ok: false, error: 'CRM DELIVERIES table not ready yet — create it in Airtable (see CrmRouting.gs header).' };
  }
}
// Called after assign/auto-route. Best-effort: never breaks assignment.
function crmMaybeAutoSend_(type, leadId, dealerId) {
  try {
    if (!dealerId) return null;
    var rec = airtableGet('/' + BASE_ID + '/' +
      encodeURIComponent(dealerAccountsTable_()) + '/' + dealerId);
    if (!crmConfigOf_(rec).crmAutoSend) return null;
    var lead = crmGetLead_(type, leadId);
    if (!lead) return null;
    return crmDeliver_(rec, lead, false);
  } catch (e) {
    Logger.log('CRM auto-send failed: ' + e);
    return null;
  }
}

// ---------- automatic routing ----------

function crmInventoryByDealer_() {
  // Approved listings grouped by normalized dealer name.
  var map = {};
  try {
    var x = airtableGet('/' + BASE_ID + '/' +
      encodeURIComponent(listingsTable_()) + '?pageSize=100');
    (x.records || []).forEach(function (r) {
      var f = r.fields || {};
      if (f['STATUS'] !== 'Approved' || !f['DEALER NAME']) return;
      var k = crmNorm_(f['DEALER NAME']);
      if (!map[k]) map[k] = [];
      map[k].push({ year: f['YEAR'] || '', make: f['MAKE'] || '',
        model: f['MODEL'] || '', price: Number(f['PRICE'] || 0),
        city: f['CITY'] || '', state: f['STATE'] || '', zip: f['ZIP'] || '' });
    });
  } catch (e) { /* inventory unknown — routing still works */ }
  return map;
}
function crmAssignedToday_() {
  var counts = {};
  var today = new Date().toISOString().substring(0, 10);
  ['customer', 'referral', 'finance'].forEach(function (type) {
    try {
      var x = airtableGet('/' + BASE_ID + '/' +
        encodeURIComponent(crmLeadTable_(type)) + '?pageSize=100');
      (x.records || []).forEach(function (r) {
        var f = r.fields || {};
        if (f['ASSIGNED DEALER ID'] &&
            String(f['ASSIGNED AT'] || '').substring(0, 10) === today) {
          counts[f['ASSIGNED DEALER ID']] =
            (counts[f['ASSIGNED DEALER ID']] || 0) + 1;
        }
      });
    } catch (e) { /* table may not exist yet */ }
  });
  return counts;
}
function crmZipMatch_(zip, territoryZips) {
  // Territory entries: 5-digit ZIP, 3-digit prefix (984), prefix with
  // * (984*), or range (98400-98499). Returns match strength 0-3.
  var best = 0;
  crmList_(territoryZips).forEach(function (t) {
    t = t.replace(/\*$/, '');
    var range = t.match(/^(\d{5})\s*-\s*(\d{5})$/);
    if (range) {
      if (zip >= range[1] && zip <= range[2]) best = Math.max(best, 2);
    } else if (/^\d{5}$/.test(t)) {
      if (zip === t) best = Math.max(best, 3);
    } else if (/^\d{1,4}$/.test(t)) {
      if (zip.indexOf(t) === 0) best = Math.max(best, t.length >= 3 ? 2 : 1);
    }
  });
  return best;
}
// Scores one dealer for one lead. Hard rules -> rejected with reason.
function crmScoreDealer_(lead, rec, inventory, assignedToday) {
  var cfg = crmConfigOf_(rec);
  var dealer = dealerPublic_(rec);
  var reasons = [], rejected = '';
  var score = 0;
  if (dealer.status !== 'Active') rejected = 'Account not Active';
  else if (!cfg.routingEnabled) rejected = 'Routing not enabled';
  // Lead type / subtype (customer, referral, finance, Sell, Buy, Trade).
  var types = crmList_(cfg.routingLeadTypes).map(function (s) {
    return s.toLowerCase();
  });
  if (!rejected && types.length &&
      types.indexOf(lead.leadType) < 0 &&
      types.indexOf(String(lead.subType).toLowerCase()) < 0) {
    rejected = 'Does not take ' + lead.leadType + '/' + lead.subType + ' leads';
  }
  var isFinance = lead.leadType === 'finance';
  if (!rejected && cfg.routingFinance === 'Finance only' && !isFinance) {
    rejected = 'Finance leads only';
  }
  if (!rejected && cfg.routingFinance === 'No finance' && isFinance) {
    rejected = 'No finance leads';
  }
  if (!rejected && cfg.routingTrade === 'Trade only' && !lead.hasTradeIn) {
    rejected = 'Trade-in leads only';
  }
  if (!rejected && cfg.routingTrade === 'No trade' && lead.hasTradeIn) {
    rejected = 'No trade-in leads';
  }
  // Price / budget range (picked-car price, budget, or asking price).
  var amount = lead.price || lead.budget || 0;
  if (!rejected && amount && cfg.routingMinPrice !== '' &&
      amount < cfg.routingMinPrice) {
    rejected = 'Below dealer minimum $' + cfg.routingMinPrice;
  }
  if (!rejected && amount && cfg.routingMaxPrice !== '' &&
      amount > cfg.routingMaxPrice) {
    rejected = 'Above dealer maximum $' + cfg.routingMaxPrice;
  }
  // Territory: ZIP list is a hard boundary when set.
  var zipStrength = crmZipMatch_(lead.zip, cfg.territoryZips);
  if (!rejected && crmList_(cfg.territoryZips).length && !zipStrength) {
    rejected = 'Customer ZIP ' + lead.zip + ' outside territory';
  }
  // Daily cap.
  var todayCount = assignedToday[rec.id] || 0;
  if (!rejected && cfg.routingDailyCap !== '' && cfg.routingDailyCap > 0 &&
      todayCount >= cfg.routingDailyCap) {
    rejected = 'Daily cap reached (' + todayCount + '/' + cfg.routingDailyCap + ')';
  }
  // Inventory match: dealer has an Approved listing matching the
  // wanted/picked vehicle (make, and model when known).
  var inv = inventory[crmNorm_(dealer.dealerName)] || [];
  var wantText = crmNorm_([lead.want, lead.make, lead.model].join(' '));
  var invMatch = inv.filter(function (v) {
    var mk = crmNorm_(v.make), md = crmNorm_(v.model);
    return mk && wantText.indexOf(mk) >= 0 &&
      (!md || wantText.indexOf(md) >= 0 || lead.leadType !== 'customer');
  });
  if (!rejected && cfg.routingInventoryOnly && !invMatch.length) {
    rejected = 'No matching vehicle in dealer inventory';
  }
  if (rejected) {
    return { dealerId: rec.id, dealerName: dealer.dealerName, score: 0,
      reasons: [], rejected: rejected, assignedToday: todayCount,
      priority: cfg.routingPriority };
  }
  // --- scoring ---
  if (zipStrength === 3) { score += 40; reasons.push('Customer ZIP in territory (exact)'); }
  else if (zipStrength === 2) { score += 32; reasons.push('Customer ZIP in territory'); }
  else if (zipStrength === 1) { score += 18; reasons.push('Customer ZIP area in territory'); }
  else if (dealer.zip && lead.zip) {
    // No territory list: proximity by ZIP numbers (rough, explained).
    var diff = Math.abs(Number(dealer.zip) - Number(lead.zip));
    if (String(dealer.zip).substring(0, 3) === String(lead.zip).substring(0, 3)) {
      score += 25; reasons.push('Same ZIP area as dealer (' + dealer.zip + ')');
    } else if (diff <= 100) { score += 12; reasons.push('Dealer ZIP nearby'); }
    else if (diff <= 500) { score += 5; reasons.push('Dealer in wider ZIP area'); }
  }
  var states = crmList_(cfg.territoryStates).map(function (s) {
    return s.toUpperCase();
  });
  if (states.length && lead.state &&
      states.indexOf(String(lead.state).toUpperCase()) >= 0) {
    score += 10; reasons.push('Vehicle state in territory (' + lead.state + ')');
  }
  var cities = crmList_(cfg.territoryCities).map(crmNorm_);
  if (cities.length && lead.city && cities.indexOf(crmNorm_(lead.city)) >= 0) {
    score += 10; reasons.push('Vehicle city in territory (' + lead.city + ')');
  }
  var makes = crmList_(cfg.routingMakes).map(crmNorm_);
  if (makes.length && makes.some(function (m) {
        return m && wantText.indexOf(m) >= 0; })) {
    score += 20; reasons.push('Make match (' + cfg.routingMakes + ')');
  }
  var models = crmList_(cfg.routingModels).map(crmNorm_);
  if (models.length && models.some(function (m) {
        return m && wantText.indexOf(m) >= 0; })) {
    score += 15; reasons.push('Model match (' + cfg.routingModels + ')');
  }
  if (invMatch.length) {
    score += 30;
    reasons.push('Has matching inventory: ' + invMatch.slice(0, 2).map(
      function (v) {
        return [v.year, v.make, v.model].filter(Boolean).join(' ');
      }).join(', '));
  } else if (inv.length) {
    score += 5; reasons.push('Has live inventory (' + inv.length + ' vehicles)');
  }
  if (isFinance) { score += 10; reasons.push('Finance pre-qual lead'); }
  if (lead.hasTradeIn) { score += 8; reasons.push('Has trade-in'); }
  if (lead.downPayment > 0) { score += 5; reasons.push('Down payment ready'); }
  if (lead.heat === 'Hot') { score += 10; reasons.push('Hot lead'); }
  else if (lead.heat === 'Warm') { score += 5; reasons.push('Warm lead'); }
  if (cfg.routingPriority) {
    score += cfg.routingPriority;
    reasons.push('Dealer priority +' + cfg.routingPriority);
  }
  if (todayCount) {
    score -= Math.min(15, todayCount * 3);
    reasons.push('Already ' + todayCount + ' routed today');
  }
  return { dealerId: rec.id, dealerName: dealer.dealerName, score: score,
    reasons: reasons, rejected: '', assignedToday: todayCount,
    priority: cfg.routingPriority };
}
function crmRankDealers_(lead) {
  var inventory = crmInventoryByDealer_();
  var assignedToday = crmAssignedToday_();
  var ranked = crmAllDealers_().map(function (rec) {
    return crmScoreDealer_(lead, rec, inventory, assignedToday);
  });
  ranked.sort(function (a, b) {
    if (!!a.rejected !== !!b.rejected) return a.rejected ? 1 : -1;
    if (b.score !== a.score) return b.score - a.score;
    if (a.assignedToday !== b.assignedToday) {
      return a.assignedToday - b.assignedToday;
    }
    return a.dealerName.toLowerCase() < b.dealerName.toLowerCase() ? -1 : 1;
  });
  return ranked;
}
function crmRoutePreview(api) {
  var d = customerAdminOk_(api); if (d) return d;
  var lead = crmGetLead_(clClean_(api && api.leadType, 20),
    clClean_(api && api.leadId, 40));
  if (!lead) return { ok: false, error: 'Lead not found.' };
  return { ok: true, lead: { code: lead.code, name: lead.name,
      zip: lead.zip, car: lead.car, want: lead.want, heat: lead.heat,
      assignedDealerName: lead.assignedDealerName,
      manualOverride: lead.manualOverride },
    ranked: crmRankDealers_(lead) };
}
// Assigns + stamps routing fields + auto-sends to CRM if configured.
// Reuses dealerAssignLead for the pipeline/fee side effects.
function crmApplyRoute_(type, lead, dealerId, status, score, reason, override) {
  var assigned = dealerAssignLead({ adminToken:
    PropertiesService.getScriptProperties().getProperty('ADMIN_TOKEN'),
    leadType: type, leadId: lead.id, dealerId: dealerId,
    fromAutoRoute: true });
  if (!assigned.ok) return assigned;
  try {
    airtablePatch('/' + BASE_ID + '/' +
      encodeURIComponent(crmLeadTable_(type)) + '/' + lead.id,
      { fields: { 'ROUTING STATUS': status,
          'ROUTING REASON': clClean_(reason, 1000),
          'ROUTING SCORE': score == null ? null : score,
          'ROUTED AT': new Date().toISOString(),
          'MANUAL OVERRIDE': !!override }, typecast: true });
  } catch (e) { /* routing fields may not exist yet — assignment stands */ }
  var delivery = crmMaybeAutoSend_(type, lead.id, dealerId);
  return { ok: true, assignedDealerId: dealerId,
    assignedDealerName: assigned.assignedDealerName,
    routingStatus: status, score: score, reason: reason,
    delivery: delivery };
}
// Admin: auto-route one lead, or manual override to a chosen dealer.
// api.dealerId set = manual override (rules bypassed, still Active).
// api.force=true re-routes an assigned/manual lead.
function crmRouteLead(api) {
  var d = customerAdminOk_(api); if (d) return d;
  var type = clClean_(api && api.leadType, 20);
  var lead = crmGetLead_(type, clClean_(api.leadId, 40));
  if (!lead) return { ok: false, error: 'Lead not found.' };
  var overrideId = clClean_(api.dealerId, 40);
  if (overrideId) {
    var rec;
    try {
      rec = airtableGet('/' + BASE_ID + '/' +
        encodeURIComponent(dealerAccountsTable_()) + '/' + overrideId);
    } catch (e) { return { ok: false, error: 'Dealer account not found.' }; }
    if ((rec.fields || {})['STATUS'] !== 'Active') {
      return { ok: false, error: 'That dealer account is not Active.' };
    }
    return crmApplyRoute_(type, lead, overrideId, 'Override', null,
      'Manual override by Legend' +
        (api.reason ? ': ' + clClean_(api.reason, 300) : ''), true);
  }
  if (lead.assignedDealerId && api.force !== true) {
    return { ok: false, error: 'Already assigned to ' +
      (lead.assignedDealerName || 'a dealer') +
      (lead.manualOverride ? ' (manual override)' : '') +
      ' — auto-routing will not move it. Pick a dealer to override, or force re-route.' };
  }
  var ranked = crmRankDealers_(lead);
  var best = ranked.filter(function (r) { return !r.rejected; })[0];
  if (!best) {
    try {
      airtablePatch('/' + BASE_ID + '/' +
        encodeURIComponent(crmLeadTable_(type)) + '/' + lead.id,
        { fields: { 'ROUTING STATUS': 'No match',
            'ROUTING REASON': 'No dealer matched: ' + ranked.map(
              function (r) {
                return r.dealerName + ' (' + r.rejected + ')';
              }).join('; ').substring(0, 900),
            'ROUTED AT': new Date().toISOString() }, typecast: true });
    } catch (e2) { /* fields may not exist yet */ }
    return { ok: false, error: 'No dealer matched the routing rules — lead stays unassigned for manual assignment.',
      ranked: ranked };
  }
  var out = crmApplyRoute_(type, lead, best.dealerId, 'Auto-routed',
    best.score, best.reasons.join('; '), false);
  out.ranked = ranked;
  return out;
}
// Admin batch: auto-route every unassigned New lead (max 25/run).
function crmRouteUnassigned(api) {
  var d = customerAdminOk_(api); if (d) return d;
  var results = [];
  ['customer', 'referral', 'finance'].forEach(function (type) {
    if (results.length >= 25) return;
    var x;
    try {
      x = airtableGet('/' + BASE_ID + '/' +
        encodeURIComponent(crmLeadTable_(type)) + '?pageSize=100');
    } catch (e) { return; }
    (x.records || []).forEach(function (r) {
      if (results.length >= 25) return;
      var f = r.fields || {};
      if (f['ASSIGNED DEALER ID'] || f['MANUAL OVERRIDE']) return;
      if (['Dead', 'Sold', 'Bought', 'Fee paid'].indexOf(f['STATUS']) >= 0) return;
      var lead = crmLead_(type, r);
      var ranked = crmRankDealers_(lead);
      var best = ranked.filter(function (s) { return !s.rejected; })[0];
      if (!best) {
        results.push({ leadType: type, code: lead.code, routed: false,
          reason: 'No match' });
        return;
      }
      var out = crmApplyRoute_(type, lead, best.dealerId, 'Auto-routed',
        best.score, best.reasons.join('; '), false);
      results.push({ leadType: type, code: lead.code, routed: !!out.ok,
        dealerName: out.assignedDealerName || '', score: best.score,
        reason: out.ok ? best.reasons.join('; ') : (out.error || 'Failed') });
    });
  });
  return { ok: true, results: results,
    routed: results.filter(function (r) { return r.routed; }).length };
}
// New-lead hook (submit functions call this best-effort). Only routes
// when at least one dealer has routing enabled; never throws, never
// blocks the customer submission, never moves an assigned lead.
function crmAutoRouteLead_(type, leadId) {
  try {
    if (!leadId) return null;
    var anyEnabled = crmAllDealers_().some(function (r) {
      return (r.fields || {})['ROUTING ENABLED'] &&
        (r.fields || {})['STATUS'] === 'Active';
    });
    if (!anyEnabled) return null;
    var lead = crmGetLead_(type, leadId);
    if (!lead || lead.assignedDealerId || lead.manualOverride) return null;
    var ranked = crmRankDealers_(lead);
    var best = ranked.filter(function (r) { return !r.rejected; })[0];
    if (!best) return { ok: false, reason: 'No match' };
    return crmApplyRoute_(type, lead, best.dealerId, 'Auto-routed',
      best.score, best.reasons.join('; '), false);
  } catch (e) {
    Logger.log('CRM auto-route failed: ' + e);
    return null;
  }
}
// Manual assignment from Admin stamps override + auto-sends. Called
// best-effort from dealerAssignLead after a successful assign.
function crmOnManualAssign_(type, leadId, dealerId) {
  try {
    if (!dealerId) return null;
    try {
      airtablePatch('/' + BASE_ID + '/' +
        encodeURIComponent(crmLeadTable_(type)) + '/' + leadId,
        { fields: { 'ROUTING STATUS': 'Manual',
            'ROUTING REASON': 'Manually assigned by Legend',
            'ROUTED AT': new Date().toISOString(),
            'MANUAL OVERRIDE': true }, typecast: true });
    } catch (e) { /* routing fields may not exist yet */ }
    return crmMaybeAutoSend_(type, leadId, dealerId);
  } catch (e2) {
    Logger.log('CRM manual-assign hook failed: ' + e2);
    return null;
  }
}
