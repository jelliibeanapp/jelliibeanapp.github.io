// =====================================================================
// JELLIIBEAN Dealer CRM (Dec 24, 2026) — standalone sellable CRM.
// The dealer does NOT have to join VinSolutions/Elead or any outside
// CRM: this IS their CRM. Dashboard, pipeline, leads (JELLIIBEAN-
// assigned + their own walk-in/phone leads), tasks/follow-ups,
// appointments, activity timeline, their own inventory, reports, and
// team users with roles. CRM export/routing (CrmRouting.gs) stays as
// an optional add-on for dealers who also run Vin/Elead.
//
// ROLES: Owner (the dealer account login itself, full access),
// Manager (everything except creating Owner users), Sales (works
// leads/tasks/appointments/inventory; edits own + unassigned leads),
// Finance (finance leads + appointments/reports), Viewer (read-only).
// Team users log in at dealer.html with their own email + password;
// dealerLogin (DealerPortal.gs) falls back to DEALER USERS. Sessions
// carry {dealerId,userId,role,name,email}; every action re-checks
// DEALER ID server-side — one dealership can never see/touch another
// dealership's leads, tasks, appointments, inventory, or users.
//
// Dispatch lines to add in Code.gs dispatchApi, before "Unknown action":
//   if (action === 'dealerCrmDashboard') return dealerCrmDashboard(api);
//   if (action === 'dealerReports') return dealerReports(api);
//   if (action === 'dealerTaskList') return dealerTaskList(api);
//   if (action === 'dealerTaskCreate') return dealerTaskCreate(api);
//   if (action === 'dealerTaskUpdate') return dealerTaskUpdate(api);
//   if (action === 'dealerAppointmentList') return dealerAppointmentList(api);
//   if (action === 'dealerAppointmentCreate') return dealerAppointmentCreate(api);
//   if (action === 'dealerAppointmentUpdate') return dealerAppointmentUpdate(api);
//   if (action === 'dealerActivityList') return dealerActivityList(api);
//   if (action === 'dealerActivityCreate') return dealerActivityCreate(api);
//   if (action === 'dealerLeadCreate') return dealerLeadCreate(api);
//   if (action === 'dealerLeadAssignUser') return dealerLeadAssignUser(api);
//   if (action === 'dealerInventoryList') return dealerInventoryList(api);
//   if (action === 'dealerInventoryCreate') return dealerInventoryCreate(api);
//   if (action === 'dealerInventoryUpdate') return dealerInventoryUpdate(api);
//   if (action === 'dealerUsersList') return dealerUsersList(api);
//   if (action === 'dealerUserCreate') return dealerUserCreate(api);
//   if (action === 'dealerUserUpdate') return dealerUserUpdate(api);
//
// Airtable (JelliiBean CRM base) NEW tables:
// "DEALER USERS": NAME (primary), EMAIL, DEALER ID, DEALER NAME,
//   ROLE [Owner,Manager,Sales,Finance,Viewer], PHONE,
//   PASSWORD HASH (long), PASSWORD SALT, STATUS [Active,Disabled],
//   LAST LOGIN AT [datetime], CREATED AT [datetime], UPDATED AT [datetime].
// "DEALER TASKS": TITLE (primary), DEALER ID, LEAD TYPE, LEAD ID,
//   LEAD NAME, ASSIGNED USER ID, ASSIGNED USER NAME,
//   TYPE [Call,Text,Email,Follow-up,Appointment,Other],
//   PRIORITY [High,Normal,Low], STATUS [Open,Done,Snoozed],
//   DUE AT [datetime], NOTES (long), CREATED BY,
//   CREATED AT [datetime], COMPLETED AT [datetime].
// "DEALER APPOINTMENTS": TITLE (primary), DEALER ID, LEAD TYPE,
//   LEAD ID, LEAD NAME, LEAD PHONE, ASSIGNED USER ID,
//   ASSIGNED USER NAME, START AT [datetime], END AT [datetime],
//   LOCATION, TYPE [Test drive,Sales,Finance,Trade appraisal,Delivery,Other],
//   STATUS [Scheduled,Confirmed,Showed,No-show,Cancelled],
//   NOTES (long), CREATED BY, CREATED AT [datetime], UPDATED AT [datetime].
// "DEALER ACTIVITIES": SUMMARY (primary), DEALER ID, LEAD TYPE,
//   LEAD ID, LEAD NAME, USER ID, USER NAME,
//   TYPE [Call,Text,Email,Note,Status,Appointment,Task],
//   NOTES (long), CREATED AT [datetime].
// Add to LISTINGS: DEALER ID, STOCK NUMBER, COST [number],
//   INTERNAL NOTES (long). COST/INTERNAL NOTES are dealer-only, never
//   returned by the public listings map.
// Add to EACH lead table (CUSTOMER LEADS / CAR REFERRALS /
//   FINANCE LEADS): ASSIGNED USER ID, ASSIGNED USER NAME.
// Optional Script Properties: DEALER_USERS_TABLE, DEALER_TASKS_TABLE,
//   DEALER_APPOINTMENTS_TABLE, DEALER_ACTIVITIES_TABLE (tbl... ids).
// Uses helpers from DealerPortal/CustomerLeads/Listings: dealerAuth_,
// dealerHash_, dealerTempPassword_, dealerAssignedRecords_,
// dealerCustomerLead_/dealerReferralLead_/dealerFinanceLead_,
// customerLeadsTable_, carReferralsTable_, financeLeadsTable_,
// listingsTable_, liFields_, liMap_, liPostListing_, clClean_,
// clNum_, clEmail_, BASE_ID, airtableGet/Post/Patch.
// No SSN/DOB/bank anywhere. Finance stays pre-qual only.
// =====================================================================

function dealerUsersTable_() {
  return PropertiesService.getScriptProperties()
    .getProperty('DEALER_USERS_TABLE') || 'DEALER USERS';
}
function dealerTasksTable_() {
  return PropertiesService.getScriptProperties()
    .getProperty('DEALER_TASKS_TABLE') || 'DEALER TASKS';
}
function dealerAppointmentsTable_() {
  return PropertiesService.getScriptProperties()
    .getProperty('DEALER_APPOINTMENTS_TABLE') || 'DEALER APPOINTMENTS';
}
function dealerActivitiesTable_() {
  return PropertiesService.getScriptProperties()
    .getProperty('DEALER_ACTIVITIES_TABLE') || 'DEALER ACTIVITIES';
}

var DCRM_ROLES = ['Owner', 'Manager', 'Sales', 'Finance', 'Viewer'];
var DCRM_EDIT_ROLES = ['Owner', 'Manager', 'Sales', 'Finance'];

// Auth gate. roles=null means any signed-in role (incl. Viewer read).
function dcrmAuth_(api, roles) {
  var auth = (typeof dealerAuth_ === 'function') ? dealerAuth_(api) : null;
  if (!auth || !auth.dealerId) return { error: { ok: false, error: 'login' } };
  if (roles && roles.indexOf(auth.role) < 0) {
    return { error: { ok: false, error: 'Your role (' + auth.role +
      ') cannot do that. Ask your Owner/Manager.' } };
  }
  return { auth: auth };
}
function dcrmNow_() { return new Date().toISOString(); }
function dcrmCleanFields_(f) {
  Object.keys(f).forEach(function (k) {
    if (f[k] === '' || f[k] === null || f[k] === undefined) delete f[k];
  });
  return f;
}
// All records of a table belonging to this dealer (exact DEALER ID).
function dcrmDealerRecords_(table, dealerId) {
  var out = [], offset = '', pages = 0;
  do {
    var x = airtableGet('/' + BASE_ID + '/' + encodeURIComponent(table) +
      '?pageSize=100' + (offset ? '&offset=' + encodeURIComponent(offset) : ''));
    (x.records || []).forEach(function (r) {
      if (((r.fields || {})['DEALER ID'] || '') === dealerId) out.push(r);
    });
    offset = x.offset || ''; pages++;
  } while (offset && pages < 10);
  return out;
}
function dcrmLeadTables_() {
  return { customer: customerLeadsTable_(), referral: carReferralsTable_(),
    finance: financeLeadsTable_() };
}
// Unified assigned leads (same mappers/heat as the queue).
function dcrmLeads_(dealerId) {
  var leads = [];
  var jobs = [
    { table: customerLeadsTable_(), map: dealerCustomerLead_ },
    { table: carReferralsTable_(), map: dealerReferralLead_ },
    { table: financeLeadsTable_(), map: dealerFinanceLead_ }];
  jobs.forEach(function (job) {
    try {
      dealerAssignedRecords_(job.table, dealerId).forEach(function (r) {
        var lead = job.map(r);
        var f = r.fields || {};
        lead.assignedUserId = f['ASSIGNED USER ID'] || '';
        lead.assignedUserName = f['ASSIGNED USER NAME'] || '';
        leads.push(lead);
      });
    } catch (e) {}
  });
  return dealerSortQueue_(leads);
}
function dcrmLog_(auth, type, summary, leadType, leadId, leadName, notes) {
  try {
    airtablePost('/' + BASE_ID + '/' + encodeURIComponent(dealerActivitiesTable_()),
      { fields: dcrmCleanFields_({
          'SUMMARY': clClean_(summary, 200), 'DEALER ID': auth.dealerId,
          'LEAD TYPE': clClean_(leadType, 20), 'LEAD ID': clClean_(leadId, 40),
          'LEAD NAME': clClean_(leadName, 120),
          'USER ID': auth.userId || '', 'USER NAME': auth.name || '',
          'TYPE': type, 'NOTES': clClean_(notes, 2000),
          'CREATED AT': dcrmNow_() }), typecast: true });
  } catch (e) { /* timeline is best-effort, never blocks the action */ }
}

// ---------- team users + roles ----------

function dcrmUserPublic_(rec) {
  var f = (rec && rec.fields) || {};
  return { id: rec.id, name: f['NAME'] || '', email: f['EMAIL'] || '',
    role: f['ROLE'] || 'Sales', phone: f['PHONE'] || '',
    status: f['STATUS'] || 'Active',
    lastLoginAt: f['LAST LOGIN AT'] || '',
    createdAt: f['CREATED AT'] || rec.createdTime || '' };
}
function dcrmUserByEmail_(email) {
  var data = airtableGet('/' + BASE_ID + '/' +
    encodeURIComponent(dealerUsersTable_()) +
    '?filterByFormula=' + encodeURIComponent(
      'LOWER({EMAIL})="' + email.replace(/"/g, '') + '"') + '&pageSize=1');
  return (data.records && data.records.length) ? data.records[0] : null;
}
// Called by dealerLogin (DealerPortal.gs) when the email is not the
// dealer account itself. Returns session auth or null.
function dealerUserLogin_(email, password) {
  var rec;
  try { rec = dcrmUserByEmail_(email); } catch (e) { return null; }
  if (!rec) return null;
  var f = rec.fields || {};
  if (f['STATUS'] !== 'Active' || !f['DEALER ID'] ||
      !f['PASSWORD HASH'] || !f['PASSWORD SALT'] ||
      dealerHash_(password, f['PASSWORD SALT']) !== f['PASSWORD HASH']) {
    return null;
  }
  // The dealership itself must still be Active.
  var dealer;
  try {
    dealer = airtableGet('/' + BASE_ID + '/' +
      encodeURIComponent(dealerAccountsTable_()) + '/' + f['DEALER ID']);
  } catch (e2) { return null; }
  if (((dealer.fields || {})['STATUS'] || '') !== 'Active') return null;
  try {
    airtablePatch('/' + BASE_ID + '/' + encodeURIComponent(dealerUsersTable_()) +
      '/' + rec.id, { fields: { 'LAST LOGIN AT': dcrmNow_() }, typecast: true });
  } catch (e3) {}
  return { dealerId: f['DEALER ID'], userId: rec.id,
    role: DCRM_ROLES.indexOf(f['ROLE']) >= 0 ? f['ROLE'] : 'Sales',
    name: f['NAME'] || '', email: f['EMAIL'] || email,
    dealer: dealerPublic_(dealer) };
}
function dealerUsersList(api) {
  var g = dcrmAuth_(api, null); if (g.error) return g.error;
  try {
    var users = dcrmDealerRecords_(dealerUsersTable_(), g.auth.dealerId)
      .map(dcrmUserPublic_);
    users.sort(function (a, b) { return a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1; });
    return { ok: true, users: users, me: g.auth };
  } catch (e) {
    return { ok: false, error: 'DEALER USERS table not ready yet — create it in Airtable (see DealerCrm.gs header).' };
  }
}
// Owner creates team logins (Manager may create Sales/Finance/Viewer).
function dealerUserCreate(api) {
  var g = dcrmAuth_(api, ['Owner', 'Manager']); if (g.error) return g.error;
  var name = clClean_(api && api.name, 120);
  var email = clEmail_(api && api.email);
  var role = clClean_(api && api.role, 20) || 'Sales';
  if (!name || !email) return { ok: false, error: 'Name + valid login email required.' };
  if (DCRM_ROLES.indexOf(role) < 0) return { ok: false, error: 'Bad role.' };
  if (role === 'Owner' && g.auth.role !== 'Owner') {
    return { ok: false, error: 'Only the Owner can create another Owner.' };
  }
  var existing = null;
  try { existing = dcrmUserByEmail_(email); } catch (e) {}
  if (existing) return { ok: false, error: 'A team user already uses that email.' };
  try { if (dealerByEmail_(email)) return { ok: false, error: 'That email is a dealer account login.' }; } catch (e2) {}
  var dealerName = '';
  try {
    dealerName = (airtableGet('/' + BASE_ID + '/' +
      encodeURIComponent(dealerAccountsTable_()) + '/' + g.auth.dealerId)
      .fields || {})['DEALER NAME'] || '';
  } catch (e3) {}
  var tempPassword = dealerTempPassword_();
  var salt = Utilities.getUuid();
  var created;
  try {
    created = airtablePost('/' + BASE_ID + '/' +
      encodeURIComponent(dealerUsersTable_()),
      { fields: dcrmCleanFields_({
          'NAME': name, 'EMAIL': email, 'DEALER ID': g.auth.dealerId,
          'DEALER NAME': dealerName, 'ROLE': role,
          'PHONE': clClean_(api.phone, 40),
          'PASSWORD SALT': salt,
          'PASSWORD HASH': dealerHash_(tempPassword, salt),
          'STATUS': 'Active', 'CREATED AT': dcrmNow_(),
          'UPDATED AT': dcrmNow_() }), typecast: true });
  } catch (e4) {
    return { ok: false, error: 'Could not create — check the DEALER USERS table fields.' };
  }
  var emailed = false;
  try {
    GmailApp.sendEmail(email, 'Your JELLIIBEAN Dealer CRM login',
      'Hi ' + name + ',\n\n' + (dealerName || 'Your dealership') +
      ' added you to their JELLIIBEAN Dealer CRM as ' + role + '.\n\n' +
      'Log in (no barcode needed):\nhttps://jelliibeanapp.github.io/dealer.html\n\n' +
      'Login email: ' + email + '\nTemporary password: ' + tempPassword +
      '\n\nLog in, then change your password in the CRM.\n\nJELLIIBEAN',
      { name: 'JELLIIBEAN' });
    emailed = true;
  } catch (e5) {}
  dcrmLog_(g.auth, 'Note', 'Team user added: ' + name + ' (' + role + ')', '', '', '', '');
  return { ok: true, user: dcrmUserPublic_(created),
    tempPassword: tempPassword, emailed: emailed };
}
function dealerUserUpdate(api) {
  var g = dcrmAuth_(api, ['Owner', 'Manager']); if (g.error) return g.error;
  var id = clClean_(api && api.userId, 40);
  if (!/^rec[A-Za-z0-9]+$/.test(id)) return { ok: false, error: 'Bad user.' };
  var rec;
  try {
    rec = airtableGet('/' + BASE_ID + '/' +
      encodeURIComponent(dealerUsersTable_()) + '/' + id);
  } catch (e) { return { ok: false, error: 'User not found.' }; }
  if (((rec.fields || {})['DEALER ID'] || '') !== g.auth.dealerId) {
    return { ok: false, error: 'User not found.' };
  }
  var fields = { 'UPDATED AT': dcrmNow_() };
  if (api.role != null) {
    if (DCRM_ROLES.indexOf(api.role) < 0) return { ok: false, error: 'Bad role.' };
    if (api.role === 'Owner' && g.auth.role !== 'Owner') {
      return { ok: false, error: 'Only the Owner can make another Owner.' };
    }
    fields['ROLE'] = api.role;
  }
  if (api.status != null) {
    if (['Active', 'Disabled'].indexOf(api.status) < 0) {
      return { ok: false, error: 'Bad status.' };
    }
    if (id === g.auth.userId && api.status === 'Disabled') {
      return { ok: false, error: 'You cannot disable your own login.' };
    }
    fields['STATUS'] = api.status;
  }
  var tempPassword = '';
  if (api.resetPassword === true) {
    tempPassword = dealerTempPassword_();
    var salt = Utilities.getUuid();
    fields['PASSWORD SALT'] = salt;
    fields['PASSWORD HASH'] = dealerHash_(tempPassword, salt);
  }
  try {
    airtablePatch('/' + BASE_ID + '/' + encodeURIComponent(dealerUsersTable_()) +
      '/' + id, { fields: fields, typecast: true });
    return { ok: true, tempPassword: tempPassword };
  } catch (e2) { return { ok: false, error: 'Update failed.' }; }
}

// ---------- leads: manual add + assign to team user ----------

// Dealer's own walk-in/phone lead — same pipeline as JELLIIBEAN leads.
function dealerLeadCreate(api) {
  var g = dcrmAuth_(api, DCRM_EDIT_ROLES); if (g.error) return g.error;
  var name = clClean_(api && api.name, 120);
  var phone = clClean_(api && api.phone, 40);
  if (!name || !phone) return { ok: false, error: 'Customer name + phone required.' };
  var type = clClean_(api.type, 20);
  if (['Sell', 'Buy', 'Trade'].indexOf(type) < 0) type = 'Buy';
  var dealerName = '';
  try {
    dealerName = (airtableGet('/' + BASE_ID + '/' +
      encodeURIComponent(dealerAccountsTable_()) + '/' + g.auth.dealerId)
      .fields || {})['DEALER NAME'] || '';
  } catch (e) {}
  var fields = dcrmCleanFields_({
    'TYPE': type, 'NAME': name, 'PHONE': phone,
    'EMAIL': clEmail_(api.email), 'ZIP': clClean_(api.zip, 5),
    'YEAR': clClean_(api.year, 4), 'MAKE': clClean_(api.make, 60),
    'MODEL': clClean_(api.model, 80), 'WANT': clClean_(api.want, 200),
    'BUDGET': clNum_(api.budget), 'DOWN PAYMENT': clNum_(api.downPayment),
    'TIMELINE': clClean_(api.timeline, 80),
    'NOTES': ('[Dealer CRM lead' +
      (clClean_(api.source, 40) ? ' · ' + clClean_(api.source, 40) : '') + '] ' +
      clClean_(api.notes, 1200)).trim(),
    'STATUS': 'Offered', 'DEALER STATUS': 'New',
    'ASSIGNED DEALER ID': g.auth.dealerId,
    'ASSIGNED DEALER NAME': dealerName, 'ASSIGNED AT': dcrmNow_(),
    'ASSIGNED USER ID': g.auth.userId || '',
    'ASSIGNED USER NAME': g.auth.name || '',
    'REQUESTED AT': dcrmNow_(), 'CONSENT': true });
  try {
    var created = airtablePost('/' + BASE_ID + '/' +
      encodeURIComponent(customerLeadsTable_()),
      { fields: fields, typecast: true });
    dcrmLog_(g.auth, 'Note', 'Lead added in CRM: ' + name,
      'customer', created.id, name, clClean_(api.notes, 500));
    return { ok: true, leadId: created.id };
  } catch (e2) {
    return { ok: false, error: 'Could not add lead — check CUSTOMER LEADS fields (ASSIGNED USER ID/NAME).' };
  }
}
function dealerLeadAssignUser(api) {
  var g = dcrmAuth_(api, ['Owner', 'Manager', 'Sales', 'Finance']);
  if (g.error) return g.error;
  var type = clClean_(api && api.leadType, 20);
  var id = clClean_(api && api.leadId, 40);
  var userId = clClean_(api && api.userId, 40);
  var tables = dcrmLeadTables_();
  if (!tables[type] || !/^rec[A-Za-z0-9]+$/.test(id)) {
    return { ok: false, error: 'Lead not found.' };
  }
  var userName = '';
  if (userId) {
    var u;
    try {
      u = airtableGet('/' + BASE_ID + '/' +
        encodeURIComponent(dealerUsersTable_()) + '/' + userId);
    } catch (e) { return { ok: false, error: 'Team user not found.' }; }
    if (((u.fields || {})['DEALER ID'] || '') !== g.auth.dealerId ||
        (u.fields || {})['STATUS'] !== 'Active') {
      return { ok: false, error: 'Team user not found.' };
    }
    userName = (u.fields || {})['NAME'] || '';
  }
  var rec;
  try {
    rec = airtableGet('/' + BASE_ID + '/' + encodeURIComponent(tables[type]) + '/' + id);
  } catch (e2) { return { ok: false, error: 'Lead not found.' }; }
  if (((rec.fields || {})['ASSIGNED DEALER ID'] || '') !== g.auth.dealerId) {
    return { ok: false, error: 'Lead not found.' };
  }
  try {
    airtablePatch('/' + BASE_ID + '/' + encodeURIComponent(tables[type]) + '/' + id,
      { fields: { 'ASSIGNED USER ID': userId, 'ASSIGNED USER NAME': userName,
          'DEALER UPDATED AT': dcrmNow_() }, typecast: true });
    dcrmLog_(g.auth, 'Status',
      'Lead assigned to ' + (userName || 'unassigned'), type, id, '', '');
    return { ok: true, assignedUserId: userId, assignedUserName: userName };
  } catch (e3) {
    return { ok: false, error: 'Assign failed — add ASSIGNED USER ID/NAME to that lead table.' };
  }
}

// ---------- tasks / follow-ups ----------

function dcrmTaskPublic_(r) {
  var f = r.fields || {};
  return { id: r.id, title: f['TITLE'] || '', leadType: f['LEAD TYPE'] || '',
    leadId: f['LEAD ID'] || '', leadName: f['LEAD NAME'] || '',
    assignedUserId: f['ASSIGNED USER ID'] || '',
    assignedUserName: f['ASSIGNED USER NAME'] || '',
    type: f['TYPE'] || 'Follow-up', priority: f['PRIORITY'] || 'Normal',
    status: f['STATUS'] || 'Open', dueAt: f['DUE AT'] || '',
    notes: f['NOTES'] || '', createdBy: f['CREATED BY'] || '',
    createdAt: f['CREATED AT'] || r.createdTime || '',
    completedAt: f['COMPLETED AT'] || '' };
}
function dealerTaskList(api) {
  var g = dcrmAuth_(api, null); if (g.error) return g.error;
  try {
    var tasks = dcrmDealerRecords_(dealerTasksTable_(), g.auth.dealerId)
      .map(dcrmTaskPublic_);
    tasks.sort(function (a, b) {
      var ao = a.status === 'Done' ? 1 : 0, bo = b.status === 'Done' ? 1 : 0;
      if (ao !== bo) return ao - bo;
      return String(a.dueAt || '9999').localeCompare(String(b.dueAt || '9999'));
    });
    var now = Date.now();
    return { ok: true, tasks: tasks, counts: {
      open: tasks.filter(function (t) { return t.status !== 'Done'; }).length,
      overdue: tasks.filter(function (t) {
        return t.status !== 'Done' && t.dueAt && new Date(t.dueAt).getTime() < now;
      }).length,
      dueToday: tasks.filter(function (t) {
        if (t.status === 'Done' || !t.dueAt) return false;
        var d = new Date(t.dueAt), n = new Date();
        return d.getFullYear() === n.getFullYear() &&
          d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
      }).length } };
  } catch (e) {
    return { ok: false, error: 'DEALER TASKS table not ready yet — create it in Airtable (see DealerCrm.gs header).' };
  }
}
function dealerTaskCreate(api) {
  var g = dcrmAuth_(api, DCRM_EDIT_ROLES); if (g.error) return g.error;
  var title = clClean_(api && api.title, 200);
  if (!title) return { ok: false, error: 'Task title required.' };
  var type = clClean_(api.type, 20);
  if (['Call', 'Text', 'Email', 'Follow-up', 'Appointment', 'Other'].indexOf(type) < 0) type = 'Follow-up';
  var priority = clClean_(api.priority, 20);
  if (['High', 'Normal', 'Low'].indexOf(priority) < 0) priority = 'Normal';
  var dueAt = clClean_(api.dueAt, 40);
  if (dueAt && isNaN(new Date(dueAt).getTime())) return { ok: false, error: 'Bad due date.' };
  try {
    var created = airtablePost('/' + BASE_ID + '/' +
      encodeURIComponent(dealerTasksTable_()),
      { fields: dcrmCleanFields_({
          'TITLE': title, 'DEALER ID': g.auth.dealerId,
          'LEAD TYPE': clClean_(api.leadType, 20),
          'LEAD ID': clClean_(api.leadId, 40),
          'LEAD NAME': clClean_(api.leadName, 120),
          'ASSIGNED USER ID': clClean_(api.assignedUserId, 40) || g.auth.userId || '',
          'ASSIGNED USER NAME': clClean_(api.assignedUserName, 120) || g.auth.name || '',
          'TYPE': type, 'PRIORITY': priority, 'STATUS': 'Open',
          'DUE AT': dueAt ? new Date(dueAt).toISOString() : '',
          'NOTES': clClean_(api.notes, 1500),
          'CREATED BY': g.auth.name || g.auth.email || '',
          'CREATED AT': dcrmNow_() }), typecast: true });
    if (api.leadId) dcrmLog_(g.auth, 'Task', 'Task: ' + title,
      clClean_(api.leadType, 20), clClean_(api.leadId, 40),
      clClean_(api.leadName, 120), dueAt ? 'Due ' + dueAt : '');
    return { ok: true, task: dcrmTaskPublic_(created) };
  } catch (e) {
    return { ok: false, error: 'Could not create task — check the DEALER TASKS table.' };
  }
}
function dealerTaskUpdate(api) {
  var g = dcrmAuth_(api, DCRM_EDIT_ROLES); if (g.error) return g.error;
  var id = clClean_(api && api.taskId, 40);
  if (!/^rec[A-Za-z0-9]+$/.test(id)) return { ok: false, error: 'Task not found.' };
  var rec;
  try {
    rec = airtableGet('/' + BASE_ID + '/' +
      encodeURIComponent(dealerTasksTable_()) + '/' + id);
  } catch (e) { return { ok: false, error: 'Task not found.' }; }
  if (((rec.fields || {})['DEALER ID'] || '') !== g.auth.dealerId) {
    return { ok: false, error: 'Task not found.' };
  }
  var fields = {};
  if (api.status != null) {
    if (['Open', 'Done', 'Snoozed'].indexOf(api.status) < 0) {
      return { ok: false, error: 'Bad status.' };
    }
    fields['STATUS'] = api.status;
    fields['COMPLETED AT'] = api.status === 'Done' ? dcrmNow_() : null;
  }
  if (api.dueAt != null) {
    if (api.dueAt && isNaN(new Date(api.dueAt).getTime())) {
      return { ok: false, error: 'Bad due date.' };
    }
    fields['DUE AT'] = api.dueAt ? new Date(api.dueAt).toISOString() : null;
  }
  if (api.title != null) fields['TITLE'] = clClean_(api.title, 200);
  if (api.notes != null) fields['NOTES'] = clClean_(api.notes, 1500);
  if (api.priority != null && ['High', 'Normal', 'Low'].indexOf(api.priority) >= 0) {
    fields['PRIORITY'] = api.priority;
  }
  if (api.assignedUserId != null) {
    fields['ASSIGNED USER ID'] = clClean_(api.assignedUserId, 40);
    fields['ASSIGNED USER NAME'] = clClean_(api.assignedUserName, 120);
  }
  try {
    airtablePatch('/' + BASE_ID + '/' + encodeURIComponent(dealerTasksTable_()) +
      '/' + id, { fields: fields, typecast: true });
    return { ok: true };
  } catch (e2) { return { ok: false, error: 'Task update failed.' }; }
}

// ---------- appointments ----------

function dcrmApptPublic_(r) {
  var f = r.fields || {};
  return { id: r.id, title: f['TITLE'] || '', leadType: f['LEAD TYPE'] || '',
    leadId: f['LEAD ID'] || '', leadName: f['LEAD NAME'] || '',
    leadPhone: f['LEAD PHONE'] || '',
    assignedUserId: f['ASSIGNED USER ID'] || '',
    assignedUserName: f['ASSIGNED USER NAME'] || '',
    startAt: f['START AT'] || '', endAt: f['END AT'] || '',
    location: f['LOCATION'] || '', type: f['TYPE'] || 'Sales',
    status: f['STATUS'] || 'Scheduled', notes: f['NOTES'] || '',
    createdBy: f['CREATED BY'] || '',
    createdAt: f['CREATED AT'] || r.createdTime || '' };
}
function dealerAppointmentList(api) {
  var g = dcrmAuth_(api, null); if (g.error) return g.error;
  try {
    var appts = dcrmDealerRecords_(dealerAppointmentsTable_(), g.auth.dealerId)
      .map(dcrmApptPublic_);
    appts.sort(function (a, b) {
      return String(a.startAt).localeCompare(String(b.startAt));
    });
    var now = Date.now();
    return { ok: true, appointments: appts, counts: {
      upcoming: appts.filter(function (a) {
        return ['Scheduled', 'Confirmed'].indexOf(a.status) >= 0 &&
          a.startAt && new Date(a.startAt).getTime() >= now - 3600000;
      }).length,
      showed: appts.filter(function (a) { return a.status === 'Showed'; }).length,
      noShow: appts.filter(function (a) { return a.status === 'No-show'; }).length } };
  } catch (e) {
    return { ok: false, error: 'DEALER APPOINTMENTS table not ready yet — create it in Airtable (see DealerCrm.gs header).' };
  }
}
function dealerAppointmentCreate(api) {
  var g = dcrmAuth_(api, DCRM_EDIT_ROLES); if (g.error) return g.error;
  var startAt = clClean_(api && api.startAt, 40);
  if (!startAt || isNaN(new Date(startAt).getTime())) {
    return { ok: false, error: 'Appointment date/time required.' };
  }
  var type = clClean_(api.type, 30);
  if (['Test drive', 'Sales', 'Finance', 'Trade appraisal', 'Delivery', 'Other']
      .indexOf(type) < 0) type = 'Sales';
  var leadName = clClean_(api.leadName, 120);
  var title = clClean_(api.title, 200) ||
    (type + (leadName ? ' — ' + leadName : ''));
  var endAt = clClean_(api.endAt, 40);
  try {
    var created = airtablePost('/' + BASE_ID + '/' +
      encodeURIComponent(dealerAppointmentsTable_()),
      { fields: dcrmCleanFields_({
          'TITLE': title, 'DEALER ID': g.auth.dealerId,
          'LEAD TYPE': clClean_(api.leadType, 20),
          'LEAD ID': clClean_(api.leadId, 40), 'LEAD NAME': leadName,
          'LEAD PHONE': clClean_(api.leadPhone, 40),
          'ASSIGNED USER ID': clClean_(api.assignedUserId, 40) || g.auth.userId || '',
          'ASSIGNED USER NAME': clClean_(api.assignedUserName, 120) || g.auth.name || '',
          'START AT': new Date(startAt).toISOString(),
          'END AT': endAt && !isNaN(new Date(endAt).getTime())
            ? new Date(endAt).toISOString() : '',
          'LOCATION': clClean_(api.location, 200), 'TYPE': type,
          'STATUS': 'Scheduled', 'NOTES': clClean_(api.notes, 1500),
          'CREATED BY': g.auth.name || g.auth.email || '',
          'CREATED AT': dcrmNow_(), 'UPDATED AT': dcrmNow_() }),
        typecast: true });
    if (api.leadId) dcrmLog_(g.auth, 'Appointment',
      'Appointment set: ' + title + ' · ' + startAt,
      clClean_(api.leadType, 20), clClean_(api.leadId, 40), leadName, '');
    return { ok: true, appointment: dcrmApptPublic_(created) };
  } catch (e) {
    return { ok: false, error: 'Could not create appointment — check the DEALER APPOINTMENTS table.' };
  }
}
function dealerAppointmentUpdate(api) {
  var g = dcrmAuth_(api, DCRM_EDIT_ROLES); if (g.error) return g.error;
  var id = clClean_(api && api.appointmentId, 40);
  if (!/^rec[A-Za-z0-9]+$/.test(id)) return { ok: false, error: 'Appointment not found.' };
  var rec;
  try {
    rec = airtableGet('/' + BASE_ID + '/' +
      encodeURIComponent(dealerAppointmentsTable_()) + '/' + id);
  } catch (e) { return { ok: false, error: 'Appointment not found.' }; }
  if (((rec.fields || {})['DEALER ID'] || '') !== g.auth.dealerId) {
    return { ok: false, error: 'Appointment not found.' };
  }
  var fields = { 'UPDATED AT': dcrmNow_() };
  if (api.status != null) {
    if (['Scheduled', 'Confirmed', 'Showed', 'No-show', 'Cancelled']
        .indexOf(api.status) < 0) return { ok: false, error: 'Bad status.' };
    fields['STATUS'] = api.status;
  }
  if (api.startAt != null) {
    if (!api.startAt || isNaN(new Date(api.startAt).getTime())) {
      return { ok: false, error: 'Bad date/time.' };
    }
    fields['START AT'] = new Date(api.startAt).toISOString();
  }
  if (api.notes != null) fields['NOTES'] = clClean_(api.notes, 1500);
  if (api.location != null) fields['LOCATION'] = clClean_(api.location, 200);
  try {
    airtablePatch('/' + BASE_ID + '/' +
      encodeURIComponent(dealerAppointmentsTable_()) + '/' + id,
      { fields: fields, typecast: true });
    var f = rec.fields || {};
    if (api.status && f['LEAD ID']) {
      dcrmLog_(g.auth, 'Appointment',
        'Appointment ' + api.status + ': ' + (f['TITLE'] || ''),
        f['LEAD TYPE'] || '', f['LEAD ID'], f['LEAD NAME'] || '', '');
    }
    return { ok: true };
  } catch (e2) { return { ok: false, error: 'Appointment update failed.' }; }
}

// ---------- activity timeline ----------

function dealerActivityList(api) {
  var g = dcrmAuth_(api, null); if (g.error) return g.error;
  try {
    var rows = dcrmDealerRecords_(dealerActivitiesTable_(), g.auth.dealerId);
    var leadId = clClean_(api && api.leadId, 40);
    if (leadId) {
      rows = rows.filter(function (r) {
        return ((r.fields || {})['LEAD ID'] || '') === leadId;
      });
    }
    var activities = rows.map(function (r) {
      var f = r.fields || {};
      return { id: r.id, summary: f['SUMMARY'] || '', type: f['TYPE'] || 'Note',
        leadType: f['LEAD TYPE'] || '', leadId: f['LEAD ID'] || '',
        leadName: f['LEAD NAME'] || '', userName: f['USER NAME'] || '',
        notes: f['NOTES'] || '',
        createdAt: f['CREATED AT'] || r.createdTime || '' };
    });
    activities.sort(function (a, b) {
      return String(b.createdAt).localeCompare(String(a.createdAt));
    });
    return { ok: true, activities: activities.slice(0, 200) };
  } catch (e) {
    return { ok: false, error: 'DEALER ACTIVITIES table not ready yet — create it in Airtable (see DealerCrm.gs header).' };
  }
}
function dealerActivityCreate(api) {
  var g = dcrmAuth_(api, DCRM_EDIT_ROLES); if (g.error) return g.error;
  var summary = clClean_(api && api.summary, 200);
  if (!summary) return { ok: false, error: 'Write what happened first.' };
  var type = clClean_(api.type, 20);
  if (['Call', 'Text', 'Email', 'Note', 'Status', 'Appointment', 'Task']
      .indexOf(type) < 0) type = 'Note';
  dcrmLog_(g.auth, type, summary, clClean_(api.leadType, 20),
    clClean_(api.leadId, 40), clClean_(api.leadName, 120),
    clClean_(api.notes, 1500));
  return { ok: true };
}

// ---------- dealer inventory (their own stock) ----------

function dcrmInventoryPublic_(r) {
  var o = liMap_(r, false); // dealer sees own full VIN/contact fields
  var f = r.fields || {};
  o.stockNumber = f['STOCK NUMBER'] || '';
  o.cost = f['COST'] || 0;
  o.internalNotes = f['INTERNAL NOTES'] || '';
  o.dealerId = f['DEALER ID'] || '';
  o.daysInStock = o.createdAt
    ? Math.max(0, Math.floor((Date.now() - new Date(o.createdAt).getTime()) / 86400000))
    : 0;
  return o;
}
function dealerInventoryList(api) {
  var g = dcrmAuth_(api, null); if (g.error) return g.error;
  try {
    var rows = dcrmDealerRecords_(listingsTable_(), g.auth.dealerId)
      .map(dcrmInventoryPublic_);
    rows.sort(function (a, b) {
      return String(b.createdAt).localeCompare(String(a.createdAt));
    });
    return { ok: true, inventory: rows, counts: {
      total: rows.length,
      live: rows.filter(function (x) { return x.status === 'Approved'; }).length,
      pending: rows.filter(function (x) { return x.status === 'Pending'; }).length,
      sold: rows.filter(function (x) { return x.status === 'Sold'; }).length } };
  } catch (e) {
    return { ok: false, error: 'Inventory not ready — add DEALER ID / STOCK NUMBER / COST / INTERNAL NOTES to LISTINGS.' };
  }
}
// New stock starts Pending: JELLIIBEAN reviews before it shows on the
// public Vehicle Inventory page (same rule as list.html). It is in
// the dealer's CRM immediately either way.
function dealerInventoryCreate(api) {
  var g = dcrmAuth_(api, DCRM_EDIT_ROLES); if (g.error) return g.error;
  var dealer;
  try {
    dealer = airtableGet('/' + BASE_ID + '/' +
      encodeURIComponent(dealerAccountsTable_()) + '/' + g.auth.dealerId);
  } catch (e) { return { ok: false, error: 'login' }; }
  var df = dealer.fields || {};
  var row = {
    sellerType: 'Dealer', dealerName: df['DEALER NAME'] || '',
    name: df['CONTACT NAME'] || df['DEALER NAME'] || '',
    phone: df['PHONE'] || '', email: df['EMAIL'] || '',
    city: clClean_(api && api.city, 80) || df['CITY'] || '',
    state: clClean_(api && api.state, 2) || df['STATE'] || '',
    zip: clClean_(api && api.zip, 5) || df['ZIP'] || '',
    year: api.year, make: api.make, model: api.model, trim: api.trim,
    miles: api.miles, price: api.price, vin: api.vin,
    bodyStyle: api.bodyStyle, drivetrain: api.drivetrain,
    transmission: api.transmission, engine: api.engine,
    fuelType: api.fuelType, exteriorColor: api.exteriorColor,
    interiorColor: api.interiorColor, condition: api.condition,
    titleStatus: api.titleStatus, features: api.features,
    description: api.description, source: 'dealer-crm',
    externalId: clClean_(api.stockNumber, 80),
    photoUrls: String(api.photoUrls || '').split(/[\n|]/)
      .map(function (u) { return u.trim(); })
      .filter(function (u) { return /^https?:\/\//.test(u); }).slice(0, 10) };
  if (!clClean_(row.year, 4) || !clClean_(row.make, 60) ||
      !clClean_(row.model, 80) || !clNum_(row.price)) {
    return { ok: false, error: 'Year, make, model and price required.' };
  }
  var fields = liFields_(row, 'Pending');
  fields['DEALER ID'] = g.auth.dealerId;
  fields['STOCK NUMBER'] = clClean_(api.stockNumber, 80);
  fields['COST'] = clNum_(api.cost);
  fields['INTERNAL NOTES'] = clClean_(api.internalNotes, 1500);
  fields = dcrmCleanFields_(fields);
  try {
    var created = airtablePost('/' + BASE_ID + '/' +
      encodeURIComponent(listingsTable_()), { fields: fields, typecast: true });
    dcrmLog_(g.auth, 'Note',
      'Inventory added: ' + row.year + ' ' + row.make + ' ' + row.model,
      '', '', '', 'Pending public review');
    return { ok: true, inventory: dcrmInventoryPublic_(created) };
  } catch (e2) {
    return { ok: false, error: 'Could not add vehicle — add DEALER ID / STOCK NUMBER / COST / INTERNAL NOTES to LISTINGS first.' };
  }
}
function dealerInventoryUpdate(api) {
  var g = dcrmAuth_(api, DCRM_EDIT_ROLES); if (g.error) return g.error;
  var id = clClean_(api && api.listingId, 40);
  if (!/^rec[A-Za-z0-9]+$/.test(id)) return { ok: false, error: 'Vehicle not found.' };
  var rec;
  try {
    rec = airtableGet('/' + BASE_ID + '/' +
      encodeURIComponent(listingsTable_()) + '/' + id);
  } catch (e) { return { ok: false, error: 'Vehicle not found.' }; }
  if (((rec.fields || {})['DEALER ID'] || '') !== g.auth.dealerId) {
    return { ok: false, error: 'Vehicle not found.' };
  }
  var fields = {};
  if (api.price != null && clNum_(api.price)) fields['PRICE'] = clNum_(api.price);
  if (api.miles != null && clNum_(api.miles) != null) fields['MILES'] = clNum_(api.miles);
  if (api.cost != null) fields['COST'] = clNum_(api.cost);
  if (api.stockNumber != null) fields['STOCK NUMBER'] = clClean_(api.stockNumber, 80);
  if (api.internalNotes != null) fields['INTERNAL NOTES'] = clClean_(api.internalNotes, 1500);
  if (api.description != null) fields['DESCRIPTION'] = clClean_(api.description, 1500);
  if (api.status != null) {
    // Dealer controls Sold/Expired/back-to-Pending. Approved (public
    // live) stays a JELLIIBEAN review decision — never self-approved.
    if (['Pending', 'Sold', 'Expired'].indexOf(api.status) < 0) {
      return { ok: false, error: 'Status can be Pending, Sold or Expired. Public approval is reviewed by JELLIIBEAN.' };
    }
    fields['STATUS'] = api.status;
  }
  try {
    airtablePatch('/' + BASE_ID + '/' + encodeURIComponent(listingsTable_()) +
      '/' + id, { fields: fields, typecast: true });
    return { ok: true };
  } catch (e2) { return { ok: false, error: 'Vehicle update failed.' }; }
}

// ---------- dashboard + reports ----------

function dcrmReportData_(dealerId) {
  var leads = dcrmLeads_(dealerId);
  var tasks = [], appts = [], inventory = [];
  try { tasks = dcrmDealerRecords_(dealerTasksTable_(), dealerId).map(dcrmTaskPublic_); } catch (e) {}
  try { appts = dcrmDealerRecords_(dealerAppointmentsTable_(), dealerId).map(dcrmApptPublic_); } catch (e2) {}
  try { inventory = dcrmDealerRecords_(listingsTable_(), dealerId).map(dcrmInventoryPublic_); } catch (e3) {}
  function tally(rows, keyFn) {
    var out = {};
    rows.forEach(function (r) {
      var k = keyFn(r) || '—'; out[k] = (out[k] || 0) + 1;
    });
    return out;
  }
  var open = leads.filter(function (l) { return l.heat !== 'Closed'; });
  var sold = leads.filter(function (l) {
    return ['Sold', 'Bought'].indexOf(l.dealerStatus) >= 0 ||
      ['Sold', 'Bought', 'Fee paid'].indexOf(l.status) >= 0;
  });
  var now = Date.now();
  var pipelineValue = open.reduce(function (s, l) {
    return s + Number(l.price || l.budget || l.askingPrice || 0);
  }, 0);
  var inventoryValue = inventory
    .filter(function (x) { return x.status !== 'Sold'; })
    .reduce(function (s, x) { return s + Number(x.price || 0); }, 0);
  var grossPotential = inventory
    .filter(function (x) { return x.status !== 'Sold' && x.cost; })
    .reduce(function (s, x) { return s + (Number(x.price || 0) - Number(x.cost || 0)); }, 0);
  return {
    leads: leads, tasks: tasks, appointments: appts, inventory: inventory,
    summary: {
      totalLeads: leads.length, openLeads: open.length,
      hot: leads.filter(function (l) { return l.heat === 'Hot'; }).length,
      warm: leads.filter(function (l) { return l.heat === 'Warm'; }).length,
      cold: leads.filter(function (l) { return l.heat === 'Cold'; }).length,
      sold: sold.length,
      conversionPct: leads.length
        ? Math.round(1000 * sold.length / leads.length) / 10 : 0,
      pipelineValue: pipelineValue,
      byStage: tally(leads, function (l) { return l.dealerStatus || 'New'; }),
      byType: tally(leads, function (l) {
        return l.leadType === 'customer' ? ('Customer ' + (l.subType || ''))
          : l.leadType;
      }),
      byUser: tally(leads, function (l) { return l.assignedUserName || 'Unassigned'; }),
      soldByUser: tally(sold, function (l) { return l.assignedUserName || 'Unassigned'; }),
      tasksOpen: tasks.filter(function (t) { return t.status !== 'Done'; }).length,
      tasksOverdue: tasks.filter(function (t) {
        return t.status !== 'Done' && t.dueAt && new Date(t.dueAt).getTime() < now;
      }).length,
      tasksDone: tasks.filter(function (t) { return t.status === 'Done'; }).length,
      appointmentsUpcoming: appts.filter(function (a) {
        return ['Scheduled', 'Confirmed'].indexOf(a.status) >= 0 &&
          a.startAt && new Date(a.startAt).getTime() >= now - 3600000;
      }).length,
      appointmentsShowed: appts.filter(function (a) { return a.status === 'Showed'; }).length,
      appointmentsNoShow: appts.filter(function (a) { return a.status === 'No-show'; }).length,
      showRatePct: (function () {
        var done = appts.filter(function (a) {
          return ['Showed', 'No-show'].indexOf(a.status) >= 0;
        }).length;
        var showed = appts.filter(function (a) { return a.status === 'Showed'; }).length;
        return done ? Math.round(1000 * showed / done) / 10 : 0;
      })(),
      inventoryTotal: inventory.length,
      inventoryLive: inventory.filter(function (x) { return x.status === 'Approved'; }).length,
      inventoryPending: inventory.filter(function (x) { return x.status === 'Pending'; }).length,
      inventorySold: inventory.filter(function (x) { return x.status === 'Sold'; }).length,
      inventoryValue: inventoryValue, grossPotential: grossPotential,
      aged60: inventory.filter(function (x) {
        return x.status !== 'Sold' && x.daysInStock >= 60;
      }).length } };
}
function dealerCrmDashboard(api) {
  var g = dcrmAuth_(api, null); if (g.error) return g.error;
  var d = dcrmReportData_(g.auth.dealerId);
  var now = Date.now();
  return { ok: true, me: g.auth, summary: d.summary,
    hotLeads: d.leads.filter(function (l) { return l.heat === 'Hot'; }).slice(0, 10),
    todayTasks: d.tasks.filter(function (t) { return t.status !== 'Done'; })
      .sort(function (a, b) {
        return String(a.dueAt || '9999').localeCompare(String(b.dueAt || '9999'));
      }).slice(0, 10),
    upcomingAppointments: d.appointments.filter(function (a) {
        return ['Scheduled', 'Confirmed'].indexOf(a.status) >= 0 &&
          a.startAt && new Date(a.startAt).getTime() >= now - 3600000;
      }).sort(function (a, b) {
        return String(a.startAt).localeCompare(String(b.startAt));
      }).slice(0, 10) };
}
function dealerReports(api) {
  var g = dcrmAuth_(api, null); if (g.error) return g.error;
  var d = dcrmReportData_(g.auth.dealerId);
  // CSV the dealer can download from the portal (their own data only).
  function csvCell(v) {
    return '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
  }
  var lines = [['Lead', 'Phone', 'Email', 'ZIP', 'Type', 'Vehicle', 'Price/Budget',
    'Heat', 'Stage', 'Assigned to', 'Lead in'].join(',')];
  d.leads.forEach(function (l) {
    lines.push([l.name, l.phone, l.email, l.zip,
      l.leadType + (l.subType ? ' ' + l.subType : ''), l.car || l.want || '',
      l.price || l.budget || l.askingPrice || '', l.heat,
      l.dealerStatus || l.status, l.assignedUserName || '', l.createdAt]
      .map(csvCell).join(','));
  });
  return { ok: true, me: g.auth, summary: d.summary,
    leadsCsv: lines.join('\n') };
}
