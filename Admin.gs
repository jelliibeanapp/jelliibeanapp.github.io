// =====================================================================
// Jelliibean admin real-data wiring (prepared Dec 20, 2026 — NOT deployed
// until the checklist beside this file is followed).
//
// Adds one JSON action: adminStats. Hook it into dispatchApi in Code.gs
// with exactly this one line (before the "Unknown action" return):
//
//   if (action === 'adminStats') return adminStats(api);
//
// SECURITY
// - Requires api.adminToken to match Script Property ADMIN_TOKEN.
//   Legend sets ADMIN_TOKEN himself in Project Settings > Script
//   properties. The value is never in chat, never in this file, and
//   never in the public admin.html (he types it once on his phone;
//   admin.html keeps it in that browser's localStorage only).
// - Returns member contact/tier/status fields only. Password hashes,
//   Airtable token, Stripe key and the admin token are never returned.
// - Airtable read uses a fields[] allowlist, so DASHBOARD PASSWORD and
//   DESCRIPTION (which holds Stripe ids) are not even fetched.
// - Stripe read uses the existing STRIPE_RESTRICTED_KEY (read-only).
//   "Revenue" here is MRR (monthly recurring value of active + trialing
//   subscriptions), NOT money collected. Trials are included in the
//   headline MRR and also broken out separately.
// - Result cached 60 seconds to protect the Airtable free API quota.
//
// Uses globals/helpers from Code.gs + Onboarding.gs: BASE_ID,
// MEMBERSHIP_TABLE, STRIPE_API, airtableGet.
// =====================================================================

function adminStats(api) {
  var expected = PropertiesService.getScriptProperties().getProperty('ADMIN_TOKEN');
  if (!expected) {
    return { ok: false, code: 'admin_token_not_set',
             error: 'Admin token is not set up yet.' };
  }
  var given = (api && api.adminToken ? String(api.adminToken) : '');
  if (!adminTokenMatches_(given, expected)) {
    return { ok: false, code: 'unauthorized', error: 'Admin token is wrong.' };
  }

  var cache = CacheService.getScriptCache();
  var cached = cache.get('adminStatsV1');
  if (cached) {
    try { return JSON.parse(cached); } catch (e) { /* fall through, refetch */ }
  }

  var members;
  try {
    members = adminFetchMembers_();
  } catch (err) {
    Logger.log('adminStats Airtable failed: ' + err);
    return { ok: false, code: 'airtable_error',
             error: 'Could not read members from Airtable. Try again in a minute.' };
  }

  var now = new Date();
  var thisMonth = Utilities.formatDate(now, 'America/Los_Angeles', 'yyyy-MM');
  var thisYear = Utilities.formatDate(now, 'America/Los_Angeles', 'yyyy');
  var signupsMonth = 0, signupsYear = 0;
  members.forEach(function (m) {
    var ym = adminYearMonth_(m.startDate);
    if (ym === thisMonth) signupsMonth++;
    if (ym && ym.substring(0, 4) === thisYear) signupsYear++;
  });

  var out = {
    ok: true,
    generatedAt: now.toISOString(),
    members: members,
    memberCount: members.length,
    signupsThisMonth: signupsMonth,
    signupsThisYear: signupsYear,
    mrrCents: null,          // active + trialing, monthly-normalized
    mrrActiveCents: null,    // active only (trials excluded)
    activeSubscriptions: null,
    trialingSubscriptions: null,
    currency: 'usd',
    revenueNote: 'MRR = monthly value of active + free-trial subscriptions. ' +
                 'It is not money collected yet.',
    stripeError: null
  };

  try {
    var mrr = adminStripeMrr_();
    out.mrrCents = mrr.mrrCents;
    out.mrrActiveCents = mrr.mrrActiveCents;
    out.activeSubscriptions = mrr.activeCount;
    out.trialingSubscriptions = mrr.trialingCount;
    out.currency = mrr.currency || 'usd';
  } catch (err) {
    // Members still return; admin.html shows the note instead of MRR.
    Logger.log('adminStats Stripe failed: ' + err);
    out.stripeError = 'Stripe read failed — MRR unavailable right now. ' +
                      'Member list above is still live from Airtable.';
  }

  try { cache.put('adminStatsV1', JSON.stringify(out), 60); } catch (e) {}
  return out;
}

// Length-checked, non-short-circuiting compare (best effort in Apps Script).
function adminTokenMatches_(given, expected) {
  if (!given || !expected || given.length !== expected.length) return false;
  var diff = 0;
  for (var i = 0; i < given.length; i++) {
    diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}

function adminFetchMembers_() {
  var fields = ['MEMBERSHIP NAME', 'UNIQUE MEMBER ID',
                'MEMBERSHIP EMAIL ADDRESS', 'MEMEMBERSHIP PHONE NUMBER',
                'SUBSCRIPTION PRICES', 'STATUS', 'START DATE'];
  var members = [];
  var offset = '';
  do {
    var path = '/' + BASE_ID + '/' + MEMBERSHIP_TABLE + '?pageSize=100' +
      fields.map(function (f) {
        return '&fields%5B%5D=' + encodeURIComponent(f);
      }).join('') +
      (offset ? '&offset=' + encodeURIComponent(offset) : '');
    var data = airtableGet(path);
    (data.records || []).forEach(function (rec) {
      var f = rec.fields || {};
      var tier = f['SUBSCRIPTION PRICES'];
      if (Array.isArray(tier)) tier = tier.join(', ');
      members.push({
        name: f['MEMBERSHIP NAME'] || '',
        memberId: (f['UNIQUE MEMBER ID'] != null ? f['UNIQUE MEMBER ID'] : ''),
        email: f['MEMBERSHIP EMAIL ADDRESS'] || '',
        phone: f['MEMEMBERSHIP PHONE NUMBER'] || '',
        tier: tier || '',
        status: String(f['STATUS'] || '').trim(),
        // START DATE is yyyy-MM-dd; fall back to record creation time.
        startDate: f['START DATE'] || rec.createdTime || ''
      });
    });
    offset = data.offset || '';
  } while (offset);
  members.sort(function (a, b) {
    return String(b.startDate).localeCompare(String(a.startDate));
  });
  return members;
}

// 'yyyy-MM' in Pacific time for a yyyy-MM-dd or ISO timestamp, else ''.
function adminYearMonth_(value) {
  if (!value) return '';
  var s = String(value);
  if (/^\d{4}-\d{2}/.test(s) && s.length <= 10) return s.substring(0, 7);
  var d = new Date(s);
  if (isNaN(d.getTime())) return '';
  return Utilities.formatDate(d, 'America/Los_Angeles', 'yyyy-MM');
}

function adminStripeMrr_() {
  var key = PropertiesService.getScriptProperties().getProperty('STRIPE_RESTRICTED_KEY');
  if (!key) throw new Error('STRIPE_RESTRICTED_KEY is not set.');
  var totals = { mrrCents: 0, mrrActiveCents: 0,
                 activeCount: 0, trialingCount: 0, currency: 'usd' };
  ['active', 'trialing'].forEach(function (status) {
    var startingAfter = '';
    do {
      var url = STRIPE_API + '/subscriptions?status=' + status + '&limit=100' +
        (startingAfter ? '&starting_after=' + encodeURIComponent(startingAfter) : '');
      var res = UrlFetchApp.fetch(url, {
        headers: { Authorization: 'Bearer ' + key },
        muteHttpExceptions: true
      });
      if (res.getResponseCode() !== 200) {
        throw new Error('Stripe list subscriptions (' + status + ') failed: ' +
                        res.getResponseCode());
      }
      var page = JSON.parse(res.getContentText());
      var subs = page.data || [];
      subs.forEach(function (sub) {
        if (status === 'active') totals.activeCount++;
        else totals.trialingCount++;
        var items = (sub.items && sub.items.data) || [];
        items.forEach(function (item) {
          var price = item.price || {};
          var recurring = price.recurring || {};
          if (price.currency) totals.currency = price.currency;
          var cents = adminMonthlyCents_(price.unit_amount || 0,
                                         item.quantity || 1,
                                         recurring.interval,
                                         recurring.interval_count || 1);
          totals.mrrCents += cents;
          if (status === 'active') totals.mrrActiveCents += cents;
        });
      });
      startingAfter = (page.has_more && subs.length) ? subs[subs.length - 1].id : '';
    } while (startingAfter);
  });
  totals.mrrCents = Math.round(totals.mrrCents);
  totals.mrrActiveCents = Math.round(totals.mrrActiveCents);
  return totals;
}

// Normalize a recurring price to a monthly amount in cents.
function adminMonthlyCents_(unitAmount, quantity, interval, intervalCount) {
  var amount = unitAmount * quantity;
  var per = intervalCount || 1;
  if (interval === 'year') return amount / (12 * per);
  if (interval === 'week') return amount * 52 / (12 * per);
  if (interval === 'day') return amount * 365 / (12 * per);
  return amount / per; // month (default)
}
