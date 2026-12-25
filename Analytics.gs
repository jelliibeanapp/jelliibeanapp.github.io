// =====================================================================
// JELLIIBEAN privacy-aggregate traffic analytics (prepared Dec 24, 2026)
// Actions: analyticsTrack (public, aggregate only), analyticsStats
// (admin token required). Dispatch lines for Code.gs dispatchApi:
//   if (action === 'analyticsTrack') return analyticsTrack(api);
//   if (action === 'analyticsStats') return analyticsStats(api);
//
// PRIVACY: stores aggregate counts only. No IP address, no user agent,
// no exact timestamp, no full URL/referrer path or query, no visitor ID,
// no precise location. City/state are approximate IP-based values sent
// by the browser; small city/cross-tab counts are grouped in stats.
// Storage: sharded Script Properties by month + dimension (each value
// kept under the 9 KB Apps Script property limit), 13-month retention.
// =====================================================================

var JB_AN_PAGES = ['home','signup','calculator','customer','cars','list',
  'about','contact','investors','terms','dashboard','dealer','form','other'];
var JB_AN_SOURCES = ['google','bing','yahoo','duckduckgo','brave','ecosia',
  'baidu','yandex','other-search','facebook','instagram','messenger',
  'threads','tiktok','snapchat','x','youtube','linkedin','pinterest',
  'reddit','whatsapp','telegram','discord','twitch','nextdoor',
  'other-social','craigslist','offerup','cars-com','autotrader','cargurus',
  'edmunds','kbb','truecar','carfax','other-auto','email','sms','qr',
  'dealer-in-person','share','affiliate','partner','direct','internal',
  'other-referral','unknown'];
var JB_AN_MEDIUMS = ['organic','cpc','ppc','paid-search','paid-social',
  'social','referral','email','sms','qr','share','display','video',
  'affiliate','partner','group','page','direct','unknown'];
var JB_AN_DEVICES = ['mobile','tablet','desktop','unknown'];
var JB_AN_BUCKETS = ['under-10s','10-30s','30-60s','1-3m','3-10m','10m-plus'];
var JB_AN_STATES = ['AL','AK','AZ','AR','CA','CO','CT','DE','DC','FL','GA',
  'HI','ID','IL','IN','IA','KS','KY','LA','ME','MD','MA','MI','MN','MS',
  'MO','MT','NE','NV','NH','NJ','NM','NY','NC','ND','OH','OK','OR','PA',
  'RI','SC','SD','TN','TX','UT','VT','VA','WA','WV','WI','WY'];
var JB_AN_REGIONS = {
  WA:'West',OR:'West',CA:'West',NV:'West',ID:'West',MT:'West',WY:'West',
  UT:'West',CO:'West',AZ:'West',NM:'West',AK:'West',HI:'West',
  ND:'Midwest',SD:'Midwest',NE:'Midwest',KS:'Midwest',MN:'Midwest',
  IA:'Midwest',MO:'Midwest',WI:'Midwest',IL:'Midwest',MI:'Midwest',
  IN:'Midwest',OH:'Midwest',
  TX:'South',OK:'South',AR:'South',LA:'South',MS:'South',AL:'South',
  GA:'South',FL:'South',SC:'South',NC:'South',TN:'South',KY:'South',
  VA:'South',WV:'South',MD:'South',DE:'South',DC:'South',
  ME:'Northeast',NH:'Northeast',VT:'Northeast',MA:'Northeast',
  RI:'Northeast',CT:'Northeast',NY:'Northeast',NJ:'Northeast',PA:'Northeast'
};
var JB_AN_DIMS = ['core','source','page','date','hour','weekday','geo',
  'campaign','medium','referrer','device','crossSourcePage',
  'crossSourceDate','crossSourceHour','crossSourceGeo','duration'];

function jbAnSlug_(v, max) {
  var s = String(v == null ? '' : v).toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return s.substring(0, max || 48);
}
function jbAnPick_(v, list, fallback) {
  var s = jbAnSlug_(v, 40);
  return list.indexOf(s) >= 0 ? s : fallback;
}
function jbAnHost_(v) {
  var s = String(v == null ? '' : v).toLowerCase().trim()
    .replace(/^https?:\/\//, '').split('/')[0].split('?')[0].split('#')[0]
    .replace(/^www\./, '').replace(/[^a-z0-9.-]/g, '');
  if (!s || s.indexOf('.') < 0 || s.length > 80) return '';
  if (s === 'jelliibeanapp.github.io') return '';
  return s;
}
function jbAnCity_(v) {
  var s = String(v == null ? '' : v).trim().replace(/\s+/g, ' ')
    .replace(/[^A-Za-z .'-]/g, '').substring(0, 48);
  return s;
}
function jbAnMonth_(d) {
  return Utilities.formatDate(d, 'America/Los_Angeles', 'yyyy-MM');
}
function jbAnKey_(month, dim) { return 'JB_AN_' + month + '_' + dim; }
function jbAnRead_(props, month, dim) {
  try {
    var raw = props.getProperty(jbAnKey_(month, dim));
    var obj = raw ? JSON.parse(raw) : {};
    return (obj && typeof obj === 'object') ? obj : {};
  } catch (e) { return {}; }
}
function jbAnInc_(map, key, by) {
  if (!key) return;
  var keys = Object.keys(map);
  if (!(key in map) && keys.length >= 220) key = '__other__';
  map[key] = (Number(map[key]) || 0) + (by || 1);
}
function jbAnPruneShard_(obj) {
  var raw = JSON.stringify(obj);
  if (raw.length <= 8500) return raw;
  // Move smallest leaf counts into __other__ until under the 9 KB cap.
  function leaves(o, path, out) {
    Object.keys(o).forEach(function (k) {
      if (typeof o[k] === 'number') out.push([o, k, o[k]]);
      else if (o[k] && typeof o[k] === 'object') leaves(o[k], path + k, out);
    });
    return out;
  }
  var guard = 0;
  while (raw.length > 8500 && guard++ < 500) {
    var all = leaves(obj, '', []).filter(function (x) { return x[1] !== '__other__'; });
    if (!all.length) break;
    all.sort(function (a, b) { return a[2] - b[2]; });
    var victim = all[0];
    victim[0]['__other__'] = (Number(victim[0]['__other__']) || 0) + victim[2];
    delete victim[0][victim[1]];
    raw = JSON.stringify(obj);
  }
  return raw;
}
function jbAnWrite_(props, month, dim, obj) {
  props.setProperty(jbAnKey_(month, dim), jbAnPruneShard_(obj));
}

function analyticsTrack(api) {
  api = api || {};
  var type = String(api.eventType || 'pageview');
  if (type !== 'pageview' && type !== 'duration') return { ok: false, error: 'bad_event' };
  var page = jbAnPick_(api.page, JB_AN_PAGES, 'other');
  var source = jbAnPick_(api.source, JB_AN_SOURCES, 'unknown');
  var medium = jbAnPick_(api.medium, JB_AN_MEDIUMS, 'unknown');
  var device = jbAnPick_(api.device, JB_AN_DEVICES, 'unknown');
  var now = new Date();
  var month = jbAnMonth_(now);
  var date = Utilities.formatDate(now, 'America/Los_Angeles', 'yyyy-MM-dd');
  var hourPacific = Number(Utilities.formatDate(now, 'America/Los_Angeles', 'H'));
  var weekday = Number(Utilities.formatDate(now, 'America/Los_Angeles', 'u')) % 7; // 0=Sun
  var hourLocal = Math.max(0, Math.min(23, Math.floor(Number(api.hourLocal))));
  if (isNaN(hourLocal)) hourLocal = hourPacific;

  var lock = LockService.getScriptLock();
  try { lock.waitLock(5000); } catch (e) { return { ok: false, error: 'busy' }; }
  try {
    var props = PropertiesService.getScriptProperties();
    var shards = {};
    JB_AN_DIMS.forEach(function (dim) { shards[dim] = jbAnRead_(props, month, dim); });
    var core = shards.core;
    core.pageviews = Number(core.pageviews) || 0;
    core.landings = Number(core.landings) || 0;
    core.newVisitors = Number(core.newVisitors) || 0;
    core.returningVisitors = Number(core.returningVisitors) || 0;
    core.durationCount = Number(core.durationCount) || 0;
    core.durationSeconds = Number(core.durationSeconds) || 0;
    core.engaged30 = Number(core.engaged30) || 0;

    if (type === 'pageview') {
      core.pageviews++;
      if (api.landing) core.landings++;
      if (api.returning) core.returningVisitors++; else core.newVisitors++;
      jbAnInc_(shards.source, source);
      jbAnInc_(shards.page, page);
      jbAnInc_(shards.date, date);
      shards.hour.local = shards.hour.local || {};
      shards.hour.pacific = shards.hour.pacific || {};
      jbAnInc_(shards.hour.local, String(hourLocal));
      jbAnInc_(shards.hour.pacific, String(hourPacific));
      jbAnInc_(shards.weekday, String(weekday));
      jbAnInc_(shards.medium, medium);
      jbAnInc_(shards.device, device);
      jbAnInc_(shards.crossSourcePage, source + '|' + page);
      jbAnInc_(shards.crossSourceDate, source + '|' + date);
      jbAnInc_(shards.crossSourceHour, source + '|' + hourLocal);

      var state = String(api.state || '').toUpperCase().replace(/[^A-Z]/g, '').substring(0, 2);
      var country = String(api.countryCode || '').toUpperCase().replace(/[^A-Z]/g, '').substring(0, 2);
      var city = jbAnCity_(api.city);
      shards.geo.state = shards.geo.state || {};
      shards.geo.cityState = shards.geo.cityState || {};
      shards.geo.country = shards.geo.country || {};
      shards.geo.region = shards.geo.region || {};
      if (country && country !== 'US') {
        jbAnInc_(shards.geo.country, country);
        jbAnInc_(shards.geo.region, 'Outside US');
        jbAnInc_(shards.geo.state, '__outside_us__');
        jbAnInc_(shards.crossSourceGeo, source + '|__outside_us__');
      } else if (JB_AN_STATES.indexOf(state) >= 0) {
        jbAnInc_(shards.geo.country, 'US');
        jbAnInc_(shards.geo.state, state);
        jbAnInc_(shards.geo.region, JB_AN_REGIONS[state] || 'Unknown');
        if (city) jbAnInc_(shards.geo.cityState, city + ', ' + state);
        jbAnInc_(shards.crossSourceGeo, source + '|' + state);
      } else {
        jbAnInc_(shards.geo.country, country || '__unknown__');
        jbAnInc_(shards.geo.region, 'Unknown');
        jbAnInc_(shards.geo.state, '__unknown__');
        jbAnInc_(shards.crossSourceGeo, source + '|__unknown__');
      }

      var campaign = jbAnSlug_(api.campaign, 64);
      var content = jbAnSlug_(api.content, 64);
      var term = jbAnSlug_(api.term, 64);
      shards.campaign.campaign = shards.campaign.campaign || {};
      shards.campaign.content = shards.campaign.content || {};
      shards.campaign.term = shards.campaign.term || {};
      shards.campaign.sourceCampaign = shards.campaign.sourceCampaign || {};
      shards.campaign.sourceMedium = shards.campaign.sourceMedium || {};
      if (campaign) {
        jbAnInc_(shards.campaign.campaign, campaign);
        jbAnInc_(shards.campaign.sourceCampaign, source + '|' + campaign);
      }
      if (content) jbAnInc_(shards.campaign.content, content);
      if (term) jbAnInc_(shards.campaign.term, term);
      jbAnInc_(shards.campaign.sourceMedium, source + '|' + medium);

      var host = jbAnHost_(api.referrerHost);
      if (host) jbAnInc_(shards.referrer, host);
    } else {
      var seconds = Math.max(0, Math.min(1800, Math.round(Number(api.seconds) || 0)));
      var bucket = jbAnPick_(api.bucket, JB_AN_BUCKETS, 'under-10s');
      core.durationCount++;
      core.durationSeconds += seconds;
      if (seconds >= 30) core.engaged30++;
      var d = shards.duration;
      d.buckets = d.buckets || {}; d.byPageBucket = d.byPageBucket || {};
      d.bySourceBucket = d.bySourceBucket || {};
      d.secondsByPage = d.secondsByPage || {}; d.countByPage = d.countByPage || {};
      d.secondsBySource = d.secondsBySource || {}; d.countBySource = d.countBySource || {};
      jbAnInc_(d.buckets, bucket);
      jbAnInc_(d.byPageBucket, page + '|' + bucket);
      jbAnInc_(d.bySourceBucket, source + '|' + bucket);
      d.secondsByPage[page] = (Number(d.secondsByPage[page]) || 0) + seconds;
      d.countByPage[page] = (Number(d.countByPage[page]) || 0) + 1;
      d.secondsBySource[source] = (Number(d.secondsBySource[source]) || 0) + seconds;
      d.countBySource[source] = (Number(d.countBySource[source]) || 0) + 1;
    }

    JB_AN_DIMS.forEach(function (dim) { jbAnWrite_(props, month, dim, shards[dim]); });
    return { ok: true };
  } finally {
    try { lock.releaseLock(); } catch (e) {}
  }
}

function jbAnMerge_(target, src) {
  Object.keys(src || {}).forEach(function (k) {
    if (typeof src[k] === 'number') target[k] = (Number(target[k]) || 0) + src[k];
    else if (src[k] && typeof src[k] === 'object') {
      target[k] = target[k] || {};
      jbAnMerge_(target[k], src[k]);
    }
  });
  return target;
}
function jbAnSuppress_(map, min) {
  var out = {}, small = 0;
  Object.keys(map || {}).forEach(function (k) {
    var n = Number(map[k]) || 0;
    if (n < min && k !== '__other__') small += n; else out[k] = n;
  });
  if (small) out['__small__'] = (Number(out['__small__']) || 0) + small;
  return out;
}
function jbAnMonthsFor_(api) {
  var now = new Date();
  var range = String((api && api.range) || 'month');
  var months = [];
  if (range === 'month') {
    var m = String((api && api.month) || jbAnMonth_(now));
    if (!/^\d{4}-\d{2}$/.test(m)) m = jbAnMonth_(now);
    months = [m];
  } else {
    var count = range === 'year' ? 12 : 13;
    for (var i = count - 1; i >= 0; i--) {
      var d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      var mm = jbAnMonth_(d);
      if (range === 'year' && mm.substring(0, 4) !== String(now.getFullYear())) continue;
      months.push(mm);
    }
  }
  return months;
}

function analyticsStats(api) {
  var expected = PropertiesService.getScriptProperties().getProperty('ADMIN_TOKEN');
  if (!expected) return { ok: false, code: 'admin_token_not_set', error: 'Admin token is not set up yet.' };
  var given = String((api && api.adminToken) || '');
  if (typeof adminTokenMatches_ === 'function'
      ? !adminTokenMatches_(given, expected) : given !== expected) {
    return { ok: false, code: 'unauthorized', error: 'Admin token is wrong.' };
  }
  var props = PropertiesService.getScriptProperties();
  var months = jbAnMonthsFor_(api || {});
  var data = {};
  JB_AN_DIMS.forEach(function (dim) { data[dim] = {}; });
  months.forEach(function (month) {
    JB_AN_DIMS.forEach(function (dim) {
      jbAnMerge_(data[dim], jbAnRead_(props, month, dim));
    });
  });
  // Privacy: group small city / referrer / cross-tab counts.
  if (data.geo && data.geo.cityState) data.geo.cityState = jbAnSuppress_(data.geo.cityState, 3);
  data.referrer = jbAnSuppress_(data.referrer, 3);
  ['crossSourcePage','crossSourceDate','crossSourceHour','crossSourceGeo']
    .forEach(function (dim) { data[dim] = jbAnSuppress_(data[dim], 3); });
  if (data.campaign && data.campaign.content) {
    data.campaign.content = jbAnSuppress_(data.campaign.content, 3);
  }
  // Retention: drop aggregate shards older than 13 months.
  try {
    var cutoff = jbAnMonthsFor_({ range: 'all' })[0];
    Object.keys(props.getProperties()).forEach(function (k) {
      var match = k.match(/^JB_AN_(\d{4}-\d{2})_/);
      if (match && match[1] < cutoff) props.deleteProperty(k);
    });
  } catch (e) {}
  return {
    ok: true, generatedAt: new Date().toISOString(), months: months,
    range: String((api && api.range) || 'month'), data: data,
    privacyNote: 'Aggregate counts only. No IP, visitor ID, exact time, ' +
      'full URL, or precise location stored. City is approximate IP-based; ' +
      'city/cross-tab counts under 3 are grouped.'
  };
}
