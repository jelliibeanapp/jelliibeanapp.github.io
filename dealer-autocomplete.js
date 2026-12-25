/* JELLIIBEAN dealer autocomplete — Maps-style, no scraping.
   1) Active JELLIIBEAN dealers + consented public directory (dealerNamesList)
      always rank first.
   2) Public car-dealer listings from OpenStreetMap via Photon
      (photon.komoot.io, built for search-as-you-type) while typing.
      Nominatim public API is NOT used (its policy forbids autocomplete).
   3) On selecting an OSM result, one Overpass lookup by OSM id fills
      phone/email/website/address tags if the public listing has them.
   Public OSM data: (c) OpenStreetMap contributors, ODbL. Attribution is
   shown in the dropdown. No Google/AutoTrader/dealer-site scraping, and
   an OSM result never means the dealer is on JELLIIBEAN or endorsed. */
(function(){
'use strict';
var API_DEFAULT='https://script.google.com/macros/s/AKfycbx8invhFqPX4GMoF7I1JQmm9MyqgpCHzRwmanBP_lkaD6I3t4D664B8Kj1jxQmAwgoM/exec';
var STATES={ALABAMA:'AL',ALASKA:'AK',ARIZONA:'AZ',ARKANSAS:'AR',CALIFORNIA:'CA',COLORADO:'CO',CONNECTICUT:'CT',DELAWARE:'DE','DISTRICT OF COLUMBIA':'DC',FLORIDA:'FL',GEORGIA:'GA',HAWAII:'HI',IDAHO:'ID',ILLINOIS:'IL',INDIANA:'IN',IOWA:'IA',KANSAS:'KS',KENTUCKY:'KY',LOUISIANA:'LA',MAINE:'ME',MARYLAND:'MD',MASSACHUSETTS:'MA',MICHIGAN:'MI',MINNESOTA:'MN',MISSISSIPPI:'MS',MISSOURI:'MO',MONTANA:'MT',NEBRASKA:'NE',NEVADA:'NV','NEW HAMPSHIRE':'NH','NEW JERSEY':'NJ','NEW MEXICO':'NM','NEW YORK':'NY','NORTH CAROLINA':'NC','NORTH DAKOTA':'ND',OHIO:'OH',OKLAHOMA:'OK',OREGON:'OR',PENNSYLVANIA:'PA','RHODE ISLAND':'RI','SOUTH CAROLINA':'SC','SOUTH DAKOTA':'SD',TENNESSEE:'TN',TEXAS:'TX',UTAH:'UT',VERMONT:'VT',VIRGINIA:'VA',WASHINGTON:'WA','WEST VIRGINIA':'WV',WISCONSIN:'WI',WYOMING:'WY'};
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
function clean(s,n){return String(s==null?'':s).trim().replace(/\s+/g,' ').slice(0,n||200)}
function norm(s){return clean(s,200).toLowerCase().replace(/&/g,' and ').replace(/[^a-z0-9 ]+/g,' ').replace(/\b(llc|inc|corp|co|company|the)\b/g,'').replace(/\s+/g,' ').trim()}
function stateAbbr(s){s=clean(s,40).toUpperCase();if(/^[A-Z]{2}$/.test(s))return s;return STATES[s]||''}
function zip5(s){var z=String(s||'').replace(/\D/g,'').slice(0,5);return z.length===5?z:''}
function scoreName(name,q){
  var n=norm(name),x=norm(q);if(!n||!x)return -1;
  if(n===x)return 100;if(n.indexOf(x)===0)return 90;
  var words=n.split(' '),toks=x.split(' '),all=true,wp=true;
  toks.forEach(function(t){if(n.indexOf(t)<0)all=false;if(!words.some(function(w){return w.indexOf(t)===0}))wp=false;});
  if(wp)return 80;if(all)return 70;if(n.indexOf(x)>0)return 60;
  var i=0;for(var j=0;j<n.length&&i<x.length;j++)if(n[j]===x[i])i++;
  return i===x.length?30:-1;
}
function highlight(name,q){
  var out=esc(name),toks=norm(q).split(' ').filter(function(t){return t.length>1});
  toks.forEach(function(t){
    var re=new RegExp('('+t.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+')','ig');
    out=out.replace(re,'<b>$1</b>');
  });return out;
}
function distMi(a,b,c,d){if([a,b,c,d].some(function(v){return v==null||isNaN(v)}))return null;
  var R=3958.8,p=Math.PI/180,x=(c-a)*p,y=(d-b)*p;
  var h=Math.sin(x/2)*Math.sin(x/2)+Math.cos(a*p)*Math.cos(c*p)*Math.sin(y/2)*Math.sin(y/2);
  return 2*R*Math.asin(Math.sqrt(h));}
function entryKey(e){return norm(e.name)+'|'+(e.zip||norm(e.city||''))}
function mergeEntries(list){
  var out=[];
  list.forEach(function(e){
    if(!e||!clean(e.name))return;
    var old=out.filter(function(o){
      var a=norm(o.name),b=norm(e.name);
      var sameName=a===b||a.indexOf(b+' ')===0||b.indexOf(a+' ')===0;
      var samePlace=(!o.zip||!e.zip||o.zip===e.zip)&&
        (!o.city||!e.city||norm(o.city)===norm(e.city));
      return sameName&&samePlace;})[0];
    if(!old){out.push(e);return;}
    /* Active JELLIIBEAN entry wins; OSM only fills gaps. */
    ['address','city','state','zip','phone','email','website','lat','lon','osmId','osmType'].forEach(function(f){
      if(!old[f]&&e[f])old[f]=e[f];});
    if(e.active&&!old.active){old.active=true;old.source='jelliibean-active';}
  });return out;
}
function photonToEntry(f){
  var p=(f&&f.properties)||{},g=(f&&f.geometry&&f.geometry.coordinates)||[];
  if(p.countrycode&&String(p.countrycode).toUpperCase()!=='US')return null;
  var name=clean(p.name,160);if(!name)return null;
  var address=clean([p.housenumber,p.street].filter(Boolean).join(' '),200);
  return{name:name,address:address,city:clean(p.city||p.district||p.county,80),
    state:stateAbbr(p.state),zip:zip5(p.postcode),phone:'',email:'',website:'',
    lat:(typeof g[1]==='number'?g[1]:null),lon:(typeof g[0]==='number'?g[0]:null),
    osmId:p.osm_id||'',osmType:p.osm_type||'',osmKey:p.osm_key||'',osmValue:p.osm_value||'',
    source:'osm',active:false};
}
function overpassTagsToEntry(tags,base){
  tags=tags||{};var e=Object.assign({},base||{});
  e.name=clean(tags.name||e.name,160);
  e.address=clean([tags['addr:housenumber'],tags['addr:street']].filter(Boolean).join(' ')||tags['addr:full']||e.address,200);
  e.city=clean(tags['addr:city']||e.city,80);
  e.state=stateAbbr(tags['addr:state']||e.state);
  e.zip=zip5(tags['addr:postcode']||e.zip);
  e.phone=clean(tags.phone||tags['contact:phone']||tags['contact:mobile']||e.phone,40).split(';')[0].trim();
  e.email=clean(tags.email||tags['contact:email']||e.email,120).split(';')[0].trim().toLowerCase();
  e.website=clean(tags.website||tags['contact:website']||e.website,200).split(';')[0].trim();
  e.brand=clean(tags.brand||'',80);e.hours=clean(tags.opening_hours||'',120);
  return e;
}
/* ---- shared local directory + approx location bias ---- */
var localCache=null,localPromise=null,geoCache=null,photonCache={};
function loadLocal(api){
  if(localCache)return Promise.resolve(localCache);
  if(localPromise)return localPromise;
  function post(body){return fetch(api,{method:'POST',headers:{'Content-Type':'text/plain'},body:JSON.stringify(body)}).then(function(r){return r.json()})}
  localPromise=post({action:'dealerNamesList'}).then(function(j){
    var dir=(j&&j.directory)||[],names=(j&&j.dealers)||[],seen={},out=[];
    dir.forEach(function(d){if(!d||!d.name)return;var e={name:clean(d.name,160),address:clean(d.address,200),
      email:clean(d.email,120),phone:clean(d.phone,40),city:clean(d.city,80),state:stateAbbr(d.state),
      zip:zip5(d.zip),website:clean(d.website,200),active:!!d.active,
      source:d.source||(d.active?'jelliibean-active':'jelliibean-listing'),
      listingCount:Number(d.listingCount||0)};seen[norm(e.name)]=1;out.push(e);});
    names.forEach(function(n){n=typeof n==='string'?n:(n&&n.name);if(n&&!seen[norm(n)])
      out.push({name:clean(n,160),address:'',email:'',phone:'',city:'',state:'',zip:'',
        active:false,source:'jelliibean-listing',listingCount:0});});
    if(!out.length)throw 0;localCache=out;return out;
  }).catch(function(){
    return post({action:'listingsList'}).then(function(j){
      var seen={},out=[];((j&&j.listings)||[]).forEach(function(x){
        if(x&&x.dealerName&&!seen[norm(x.dealerName)]){seen[norm(x.dealerName)]=1;
          out.push({name:clean(x.dealerName,160),city:clean(x.city,80),state:stateAbbr(x.state),
            zip:zip5(x.zip),address:'',email:'',phone:'',active:false,source:'jelliibean-listing'});}});
      localCache=out;return out;
    }).catch(function(){localCache=[];return[];});
  });
  return localPromise;
}
function approxGeo(){
  if(geoCache)return Promise.resolve(geoCache);
  try{var g=JSON.parse(sessionStorage.getItem('jb-approx-geo')||'null');
    if(g&&g.lat){geoCache=g;return Promise.resolve(g);}}catch(e){}
  /* Approximate IP city/coords only, to rank nearby dealers first like Maps.
     No precise location is requested unless the user taps "Near me". */
  return fetch('https://ipwho.is/?fields=success,latitude,longitude,city,region_code,country_code')
    .then(function(r){return r.json()}).then(function(j){
      geoCache=(j&&j.success&&j.latitude)?{lat:j.latitude,lon:j.longitude,
        city:j.city||'',state:j.region_code||''}:{lat:null,lon:null};
      try{sessionStorage.setItem('jb-approx-geo',JSON.stringify(geoCache))}catch(e){}
      return geoCache;
    }).catch(function(){geoCache={lat:null,lon:null};return geoCache;});
}
function photonSearch(q,geo,signal){
  var key=norm(q)+'|'+(geo&&geo.lat?Math.round(geo.lat*2)+','+Math.round(geo.lon*2):'');
  if(photonCache[key])return Promise.resolve(photonCache[key]);
  function one(query,tag){
    var u='https://photon.komoot.io/api/?q='+encodeURIComponent(query)+'&limit=12&lang=en';
    if(tag)u+='&osm_tag='+encodeURIComponent(tag);
    if(geo&&geo.lat)u+='&lat='+geo.lat+'&lon='+geo.lon+'&zoom=11&location_bias_scale=0.12';
    return fetch(u,{signal:signal}).then(function(r){if(!r.ok)throw 0;return r.json()})
      .then(function(j){return((j&&j.features)||[]).map(photonToEntry).filter(Boolean)});
  }
  return one(q,'shop:car').then(function(a){
    if(a.length>=5)return a;
    /* Some dealers are tagged differently in OSM; broaden once, then keep
       only car-ish public places so "Tacoma" does not return the mall. */
    return one(q+' car dealer','').then(function(b){
      var keep=b.filter(function(e){
        return e.osmValue==='car'||e.osmValue==='car_repair'||
          /\b(auto|motors|car|dealer|ford|chevrolet|chevy|dodge|jeep|ram|toyota|honda|nissan|gmc|buick|cadillac|hyundai|kia|subaru|mazda|volkswagen|bmw|mercedes|audi|lexus|acura|infiniti|chrysler|lincoln|tesla)\b/i.test(e.name);});
      return mergeEntries(a.concat(keep));
    }).catch(function(){return a;});
  }).then(function(out){photonCache[key]=out;return out;})
  .catch(function(e){if(e&&e.name==='AbortError')throw e;return[];});
}
function enrichOsm(e){
  if(!e||e.source!=='osm'||!e.osmId||!e.osmType)return Promise.resolve(e);
  var type={N:'node',W:'way',R:'relation'}[String(e.osmType).toUpperCase()];
  if(!type)return Promise.resolve(e);
  var q='[out:json][timeout:10];'+type+'('+Number(e.osmId)+');out tags;';
  return fetch('https://overpass-api.de/api/interpreter',{method:'POST',
    headers:{'Content-Type':'application/x-www-form-urlencoded'},
    body:'data='+encodeURIComponent(q)})
    .then(function(r){if(!r.ok)throw 0;return r.json()})
    .then(function(j){var el=((j&&j.elements)||[])[0];
      return el?overpassTagsToEntry(el.tags||{},e):e;})
    .catch(function(){return e;});
}
function injectCss(){
  if(document.getElementById('jb-ac-css'))return;
  var s=document.createElement('style');s.id='jb-ac-css';
  s.textContent='.jb-ac-wrap{position:relative;display:block;width:100%}'
  +'.jb-ac-box{position:absolute;top:calc(100% + 6px);left:0;right:0;min-width:min(92vw,340px);z-index:9999;background:#fff;color:#17211a;border:1px solid #d8e2da;border-radius:16px;box-shadow:0 18px 44px rgba(0,0,0,.28);overflow:auto;max-height:72vh;text-align:left}'
  +'.jb-ac-item{display:flex;gap:11px;width:100%;box-sizing:border-box;padding:12px 14px;border:0;border-bottom:1px solid #edf2ee;background:#fff;text-align:left;cursor:pointer;font:inherit}'
  +'.jb-ac-item:hover,.jb-ac-item.jb-on{background:#eef8f0}'
  +'.jb-ac-ico{flex:0 0 38px;width:38px;height:38px;border-radius:50%;background:#ff8a00;color:#fff;display:flex;align-items:center;justify-content:center;font-size:19px}'
  +'.jb-ac-ico.jb-active{background:#159947}'
  +'.jb-ac-name{font-size:16px;line-height:1.25}.jb-ac-sub{font-size:13px;color:#5b6b60;line-height:1.35;margin-top:2px}'
  +'.jb-ac-badge{display:inline-block;font-size:11px;font-weight:800;border-radius:999px;padding:2px 8px;margin-top:5px;background:#e8f5ec;color:#0d6e32}'
  +'.jb-ac-badge.jb-osm{background:#fff1de;color:#8a4d00}'
  +'.jb-ac-foot{padding:9px 14px;font-size:11px;color:#6b7a6f;background:#f7faf7;display:flex;gap:10px;justify-content:space-between;align-items:center}'
  +'.jb-ac-foot button{border:1px solid #cfe0d3;background:#fff;border-radius:999px;padding:5px 10px;font-weight:700;cursor:pointer;white-space:nowrap}'
  +'.jb-ac-empty{padding:14px;color:#5b6b60;font-size:14px}';
  document.head.appendChild(s);
}
function attach(input,opts){
  if(!input||input.dataset.jbAc==='1')return null;
  opts=opts||{};injectCss();input.dataset.jbAc='1';
  input.removeAttribute('list');input.setAttribute('autocomplete','off');
  input.setAttribute('role','combobox');input.setAttribute('aria-expanded','false');
  input.setAttribute('aria-autocomplete','list');
  var wrap=document.createElement('span');wrap.className='jb-ac-wrap';
  input.parentNode.insertBefore(wrap,input);wrap.appendChild(input);
  var box=document.createElement('div');box.className='jb-ac-box';box.style.display='none';
  box.setAttribute('role','listbox');wrap.appendChild(box);
  var api=opts.api||window.API||window.ADMIN_API||API_DEFAULT;
  var allowOsm=opts.allowOsm!==false,items=[],activeIdx=-1,timer=null,abort=null,seq=0,geo=null;
  loadLocal(api);if(allowOsm)approxGeo().then(function(g){geo=g;});
  function close(){box.style.display='none';input.setAttribute('aria-expanded','false');activeIdx=-1;}
  function subLine(e){
    var bits=[];
    if(geo&&geo.lat&&e.lat!=null){var d=distMi(geo.lat,geo.lon,e.lat,e.lon);
      if(d!=null)bits.push((d<10?d.toFixed(1):Math.round(d))+' mi');}
    var addr=[e.address,[e.city,e.state].filter(Boolean).join(', ')+(e.zip?' '+e.zip:'')]
      .filter(Boolean).join(' · ');
    if(addr)bits.push(addr);
    if(e.phone)bits.push('☎ '+e.phone);
    if(e.email)bits.push('✉ '+e.email);
    if(e.website&&!e.email)bits.push(e.website.replace(/^https?:\/\//,''));
    return bits.join(' · ');
  }
  function render(q,loading){
    if(!items.length&&!loading){box.innerHTML='<div class="jb-ac-empty">No dealer found yet — keep typing, or type the full name manually.</div>'
      +foot();box.style.display='block';wireFoot();return;}
    box.innerHTML=items.map(function(e,i){
      var badge=e.active?'<span class="jb-ac-badge">✅ Active on JELLIIBEAN</span>'
        :(e.source==='osm'?'<span class="jb-ac-badge jb-osm">🌐 Public listing — not on JELLIIBEAN yet</span>'
        :'<span class="jb-ac-badge">JELLIIBEAN dealer directory</span>');
      return '<button type="button" role="option" class="jb-ac-item'+(i===activeIdx?' jb-on':'')+'" data-i="'+i+'">'
        +'<span class="jb-ac-ico'+(e.active?' jb-active':'')+'">🚗</span><span>'
        +'<span class="jb-ac-name">'+highlight(e.name,q)+'</span>'
        +(subLine(e)?'<div class="jb-ac-sub">'+esc(subLine(e))+'</div>':'')
        +badge+'</span></button>';}).join('')
      +(loading?'<div class="jb-ac-empty">Searching public dealers near you…</div>':'')+foot();
    box.style.display='block';input.setAttribute('aria-expanded','true');
    Array.prototype.forEach.call(box.querySelectorAll('.jb-ac-item'),function(b){
      b.addEventListener('mousedown',function(ev){ev.preventDefault();pick(items[Number(b.dataset.i)]);});
    });wireFoot();
  }
  function foot(){
    return '<div class="jb-ac-foot"><span>Active JELLIIBEAN dealers first'
      +(allowOsm?' · Public listings © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a>':'')
      +'</span>'+(allowOsm?'<button type="button" data-jb-near>📍 Near me</button>':'')+'</div>';
  }
  function wireFoot(){
    var b=box.querySelector('[data-jb-near]');if(!b)return;
    b.addEventListener('mousedown',function(ev){ev.preventDefault();
      if(!navigator.geolocation)return;
      navigator.geolocation.getCurrentPosition(function(p){
        geo={lat:p.coords.latitude,lon:p.coords.longitude};geoCache=geo;
        try{sessionStorage.setItem('jb-approx-geo',JSON.stringify(geo))}catch(e){}
        photonCache={};search(true);
      },function(){},{timeout:6000,maximumAge:600000});});
  }
  function setField(key,val){
    var id=(opts.fields||{})[key];if(!id||!val)return false;
    var el=typeof id==='string'?document.getElementById(id):id;if(!el)return false;
    if((opts.preserve||[]).indexOf(key)>=0&&el.value.trim())return false;
    el.value=val;el.dispatchEvent(new Event('input',{bubbles:true}));
    el.dispatchEvent(new Event('change',{bubbles:true}));return true;
  }
  function apply(e){
    var filled=[];
    [['name',e.name],['address',e.address],['city',e.city],['state',e.state],
     ['zip',e.zip],['phone',e.phone],['email',e.email],['website',e.website]
    ].forEach(function(p){if(setField(p[0],p[1]))filled.push(p[0]);});
    if(!opts.fields||!opts.fields.name){input.value=e.name;
      input.dispatchEvent(new Event('input',{bubbles:true}));
      input.dispatchEvent(new Event('change',{bubbles:true}));}
    if(opts.hint){var h=typeof opts.hint==='string'?document.getElementById(opts.hint):opts.hint;
      if(h){h.style.display='block';
        h.textContent=e.active?'✅ Active JELLIIBEAN dealer — filled in. Check it over.'
          :(e.source==='osm'?'🌐 Public listing found — filled in what OpenStreetMap has'
            +(e.phone||e.email?'':' (no public phone/email listed — add yours)')
            +'. Check it over.':'✓ Found in the JELLIIBEAN dealer directory — check it over.');}}
    if(opts.onSelect)opts.onSelect(e,filled);
  }
  function pick(e){
    if(!e)return;close();apply(e);
    if(e.source==='osm'&&(!e.phone||!e.email)){
      enrichOsm(e).then(function(full){
        if(full&&(full.phone||full.email||full.address!==e.address))apply(full);});
    }
    input.focus();
  }
  function search(now){
    var q=input.value.trim();var my=++seq;
    if(q.length<2){items=[];close();return;}
    loadLocal(api).then(function(local){
      if(my!==seq)return;
      var scored=local.map(function(e){return{e:e,s:scoreName(e.name,q)}})
        .filter(function(x){return x.s>=0})
        .sort(function(a,b){return (b.e.active-a.e.active)||(b.s-a.s)||a.e.name.localeCompare(b.e.name)})
        .map(function(x){return x.e});
      items=scored.slice(0,8);activeIdx=items.length?0:-1;
      render(q,allowOsm&&q.length>=3);
      if(!allowOsm||q.length<3)return;
      var run=function(){
        if(abort)abort.abort();abort=('AbortController' in window)?new AbortController():null;
        photonSearch(q,geo,abort?abort.signal:undefined).then(function(osm){
          if(my!==seq||input.value.trim()!==q)return;
          var ranked=osm.map(function(e){var d=(geo&&geo.lat&&e.lat!=null)?distMi(geo.lat,geo.lon,e.lat,e.lon):9999;
              return{e:e,s:scoreName(e.name,q),d:d};})
            .filter(function(x){return x.s>=30})
            .sort(function(a,b){return (a.d-b.d)||(b.s-a.s)})
            .map(function(x){return x.e});
          items=mergeEntries(scored.concat(ranked)).slice(0,10);
          activeIdx=items.length?0:-1;render(q,false);
        }).catch(function(){});
      };
      if(geo)run();else approxGeo().then(function(g){geo=g;if(my===seq)run();});
    });
  }
  input.addEventListener('input',function(){
    clearTimeout(timer);timer=setTimeout(search,allowOsm?280:60);});
  input.addEventListener('focus',function(){if(input.value.trim().length>=2)search(true);});
  input.addEventListener('keydown',function(ev){
    if(box.style.display==='none')return;
    if(ev.key==='ArrowDown'||ev.key==='ArrowUp'){ev.preventDefault();
      activeIdx=Math.max(0,Math.min(items.length-1,activeIdx+(ev.key==='ArrowDown'?1:-1)));
      render(input.value.trim(),false);}
    else if(ev.key==='Enter'&&activeIdx>=0&&items[activeIdx]){ev.preventDefault();pick(items[activeIdx]);}
    else if(ev.key==='Escape')close();
  });
  document.addEventListener('mousedown',function(ev){if(!wrap.contains(ev.target))close();});
  return{search:search,close:close};
}
window.JBDealerAutocomplete={attach:attach,
  _test:{norm:norm,scoreName:scoreName,photonToEntry:photonToEntry,
    overpassTagsToEntry:overpassTagsToEntry,mergeEntries:mergeEntries,stateAbbr:stateAbbr}};
})();
