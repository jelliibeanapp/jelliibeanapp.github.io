// JELLIIBEAN Auto Trader listings add-on. Dispatch lines:
// listingsList, dealerNamesList, submitListing, listingsAdminList, listingUpdate, listingsImport
// Airtable LISTINGS fields in LISTINGS-DEPLOY.md. No scraping: dealer feed only with written permission.
// Public map hides seller phone/email/full VIN (masked VIN + decoded specs only) — buyers use I'm interested (Referrals.gs), lead goes to Legend first.
// Detail fields (add Airtable fields FIRST, see LISTINGS-DEPLOY.md): TRIM, BODY STYLE, DRIVETRAIN, TRANSMISSION, ENGINE, FUEL TYPE, MPG CITY, MPG HIGHWAY, EXTERIOR COLOR, INTERIOR COLOR, DOORS, SEATS, CONDITION, TITLE STATUS, OWNERS, ACCIDENTS, SERVICE HISTORY, FEATURES, VIN SPECS.
function liState_(v){var x=String(v||'').toUpperCase().replace(/[^A-Z]/g,'');if(x.length===2)return 'AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'.split(' ').indexOf(x)>=0?x:'';var m={ALABAMA:'AL',ALASKA:'AK',ARIZONA:'AZ',ARKANSAS:'AR',CALIFORNIA:'CA',COLORADO:'CO',CONNECTICUT:'CT',DELAWARE:'DE',DISTRICTOFCOLUMBIA:'DC',FLORIDA:'FL',GEORGIA:'GA',HAWAII:'HI',IDAHO:'ID',ILLINOIS:'IL',INDIANA:'IN',IOWA:'IA',KANSAS:'KS',KENTUCKY:'KY',LOUISIANA:'LA',MAINE:'ME',MARYLAND:'MD',MASSACHUSETTS:'MA',MICHIGAN:'MI',MINNESOTA:'MN',MISSISSIPPI:'MS',MISSOURI:'MO',MONTANA:'MT',NEBRASKA:'NE',NEVADA:'NV',NEWHAMPSHIRE:'NH',NEWJERSEY:'NJ',NEWMEXICO:'NM',NEWYORK:'NY',NORTHCAROLINA:'NC',NORTHDAKOTA:'ND',OHIO:'OH',OKLAHOMA:'OK',OREGON:'OR',PENNSYLVANIA:'PA',RHODEISLAND:'RI',SOUTHCAROLINA:'SC',SOUTHDAKOTA:'SD',TENNESSEE:'TN',TEXAS:'TX',UTAH:'UT',VERMONT:'VT',VIRGINIA:'VA',WASHINGTON:'WA',WESTVIRGINIA:'WV',WISCONSIN:'WI',WYOMING:'WY'};return m[x]||'';}
function liZip_(v){return String(v||'').replace(/\D/g,'').slice(0,5);}

var LI_DETAIL_FIELDS=['LICENSE PLATE','PLATE STATE','TRIM','BODY STYLE','DRIVETRAIN','TRANSMISSION','ENGINE','FUEL TYPE','MPG CITY','MPG HIGHWAY','EXTERIOR COLOR','INTERIOR COLOR','DOORS','SEATS','CONDITION','TITLE STATUS','OWNERS','ACCIDENTS','SERVICE HISTORY','FEATURES','VIN SPECS'];
function liFeatures_(v){var a=Array.isArray(v)?v:String(v||'').split(/[,|;]/);var seen={},out=[];a.forEach(function(x){x=clClean_(x,60);var k=x.toLowerCase();if(x&&!seen[k]&&out.length<40){seen[k]=1;out.push(x);}});return out.join(', ');}
// VIN-decoded specs: whitelist only, never trust arbitrary client JSON.
function liSpecs_(v){var o=v;if(typeof o==='string'){try{o=JSON.parse(o);}catch(e){return '';}}if(!o||typeof o!=='object')return '';var keys=['year','make','model','trim','trim2','series','bodyClass','vehicleType','driveType','transmission','transmissionSpeeds','engine','engineManufacturer','engineModel','engineConfig','cylinders','displacementL','displacementCC','horsepower','engineKW','fuelType','fuelSecondary','fuelInjection','electrification','batteryKwh','chargerLevel','evDriveUnit','doors','windows','seats','seatRows','cabType','bedType','bedLengthIn','wheelbaseIn','gvwr','gcwr','curbWeightLb','basePrice','manufacturer','plantCity','plantState','plantCountry','destinationMarket','brakeSystem','steering','abs','esc','tractionControl','tpms','keylessIgnition','airBagFront','airBagSide','airBagCurtain','airBagKnee','seatBelts','pretensioner','adaptiveCruise','blindSpot','laneDeparture','laneKeep','forwardCollision','autoEmergencyBraking','rearCrossTraffic','rearVisibility','parkAssist','adaptiveHeadlights','daytimeRunning','autoReverse','mpgCity','mpgHighway','mpgCombined','epaOption','epaFuelType','epaVehicleClass','epaDrive','epaTransmission','epaAnnualFuelCost','co2GramsPerMile','evRangeMiles','charge240Hours','recallCount','recallCampaigns','recallComponents','complaintCount','safetyVehicle','safetyOverall','safetyFrontal','safetySide','safetyRollover','rolloverPossibility','errorText'];var out={};keys.forEach(function(k){var x=clClean_(o[k],120);if(x)out[k]=x;});return Object.keys(out).length?JSON.stringify(out):'';}
function liSpecsOut_(v){try{var o=JSON.parse(String(v||''));return (o&&typeof o==='object')?o:{};}catch(e){return {};}}
// Listing photos: up to 10 (customer leads stay capped at 4 in CustomerLeads.gs).
function liDecodePhotos_(api){var list=(api&&api.photos)||[];if(!Array.isArray(list)||!list.length)return{blobs:[]};if(list.length>10)return{error:'Up to 10 photos, please.'};var blobs=[],total=0;for(var i=0;i<list.length;i++){var p=list[i]||{};var mime=clClean_(p.mime,40).toLowerCase();if(['image/jpeg','image/png','image/webp'].indexOf(mime)<0)return{error:'Photos must be JPG, PNG, or WebP.'};var b64=String(p.dataBase64||'').replace(/^data:[^,]*,/,'');if(!b64||b64.length>Math.ceil(750*1024*4/3)+8)return{error:'One photo is too big — try again, it should shrink on your phone.'};var bytes;try{bytes=Utilities.base64Decode(b64);}catch(e){return{error:'A photo did not upload cleanly — please try again.'};}if(bytes.length>750*1024)return{error:'One photo is too big.'};total+=bytes.length;if(total>4*1024*1024)return{error:'Photos are too big together — send fewer.'};var ext=mime==='image/png'?'.png':(mime==='image/webp'?'.webp':'.jpg');var base=clClean_(p.name,80).replace(/[^\w.-]+/g,'_').replace(/\.[^.]*$/,'')||'car';blobs.push(Utilities.newBlob(bytes,mime,base+ext));}return{blobs:blobs};}
// Post a listing; if Airtable rejects (e.g. new detail fields not added yet),
// retry once without detail/dealer-directory fields so the listing is not lost.
function liPostListing_(f){try{return airtablePost('/'+BASE_ID+'/'+encodeURIComponent(listingsTable_()),{fields:f,typecast:true});}catch(e){var g={};Object.keys(f).forEach(function(k){if(LI_DETAIL_FIELDS.indexOf(k)<0&&k.indexOf('DEALER ')!==0)g[k]=f[k];});return airtablePost('/'+BASE_ID+'/'+encodeURIComponent(listingsTable_()),{fields:g,typecast:true});}}
function listingsTable_(){return PropertiesService.getScriptProperties().getProperty('LISTINGS_TABLE')||'LISTINGS';}
function liFields_(a,status){var f={'SELLER TYPE':clClean_(a.sellerType,20)||'Private','DEALER NAME':clClean_(a.dealerName,120),'NAME':clClean_(a.name,120),'PHONE':clClean_(a.phone,40),'EMAIL':clEmail_(a.email),'CITY':clClean_(a.city,80),'STATE':liState_(a.state),'ZIP':liZip_(a.zip),'YEAR':clClean_(a.year,4),'MAKE':clClean_(a.make,60),'MODEL':clClean_(a.model,80),'MILES':clNum_(a.miles),'PRICE':clNum_(a.price),'VIN':clVin_(a.vin)||clClean_(a.vin,17),'LICENSE PLATE':clClean_(a.plate,10).toUpperCase().replace(/[^A-Z0-9]/g,''),'PLATE STATE':liState_(a.plateState),'TRIM':clClean_(a.trim,80),'BODY STYLE':clClean_(a.bodyStyle,40),'DRIVETRAIN':clClean_(a.drivetrain,40),'TRANSMISSION':clClean_(a.transmission,60),'ENGINE':clClean_(a.engine,120),'FUEL TYPE':clClean_(a.fuelType,40),'MPG CITY':clNum_(a.mpgCity),'MPG HIGHWAY':clNum_(a.mpgHighway),'EXTERIOR COLOR':clClean_(a.exteriorColor,60),'INTERIOR COLOR':clClean_(a.interiorColor,60),'DOORS':clNum_(a.doors),'SEATS':clNum_(a.seats),'CONDITION':clClean_(a.condition,40),'TITLE STATUS':clClean_(a.titleStatus,40),'OWNERS':clNum_(a.owners),'ACCIDENTS':clClean_(a.accidents,40),'SERVICE HISTORY':clClean_(a.serviceHistory,1500),'FEATURES':liFeatures_(a.features),'VIN SPECS':liSpecs_(a.vinSpecs),'DESCRIPTION':clClean_(a.description,1500),'PHOTO URLS':(a.photoUrls||[]).join('\n'),'SOURCE':clClean_(a.source,80)||'list-page','EXTERNAL ID':clClean_(a.externalId,80),'STATUS':status,'CONSENT':true,'CREATED AT':new Date().toISOString()};if(a.dealerPublicConsent===true&&f['SELLER TYPE']==='Dealer'){f['DEALER ADDRESS']=clClean_(a.dealerAddress,200);f['DEALER EMAIL']=clEmail_(a.dealerEmail||a.email);f['DEALER PHONE']=clClean_(a.dealerPhone||a.phone,40);f['DEALER CITY']=clClean_(a.dealerCity||a.city,80);f['DEALER STATE']=liState_(a.dealerState||a.state);f['DEALER ZIP']=liZip_(a.dealerZip||a.zip);f['DEALER PUBLIC CONSENT']=true;}Object.keys(f).forEach(function(k){if(f[k]===''||f[k]===null)delete f[k]});return f;}
function liMap_(r,pub){var f=r.fields||{};var o={id:r.id,sellerType:f['SELLER TYPE']||'Private',dealerName:f['DEALER NAME']||'',city:f['CITY']||'',state:f['STATE']||'',zip:f['ZIP']||'',year:f['YEAR']||'',make:f['MAKE']||'',model:f['MODEL']||'',miles:f['MILES']||'',price:f['PRICE']||0,description:f['DESCRIPTION']||'',photoUrls:String(f['PHOTO URLS']||'').split('\n').filter(Boolean),status:f['STATUS']||'Pending',featured:!!f['FEATURED'],trim:f['TRIM']||'',bodyStyle:f['BODY STYLE']||'',drivetrain:f['DRIVETRAIN']||'',transmission:f['TRANSMISSION']||'',engine:f['ENGINE']||'',fuelType:f['FUEL TYPE']||'',mpgCity:f['MPG CITY']||'',mpgHighway:f['MPG HIGHWAY']||'',exteriorColor:f['EXTERIOR COLOR']||'',interiorColor:f['INTERIOR COLOR']||'',doors:f['DOORS']||'',seats:f['SEATS']||'',condition:f['CONDITION']||'',titleStatus:f['TITLE STATUS']||'',owners:f['OWNERS']||'',accidents:f['ACCIDENTS']||'',serviceHistory:f['SERVICE HISTORY']||'',features:f['FEATURES']||'',vinSpecs:liSpecsOut_(f['VIN SPECS']),vinMasked:f['VIN']?('•••'+String(f['VIN']).slice(-4)):'',createdAt:f['CREATED AT']||r.createdTime};if(!pub){o.phone=f['PHONE']||'';o.name=f['NAME']||'';o.email=f['EMAIL']||'';o.vin=f['VIN']||'';o.plate=f['LICENSE PLATE']||'';o.plateState=f['PLATE STATE']||'';o.source=f['SOURCE']||'';o.externalId=f['EXTERNAL ID']||'';o.dealerAddress=f['DEALER ADDRESS']||'';o.dealerEmail=f['DEALER EMAIL']||'';o.dealerPhone=f['DEALER PHONE']||'';o.dealerCity=f['DEALER CITY']||'';o.dealerState=f['DEALER STATE']||'';o.dealerZip=f['DEALER ZIP']||'';o.dealerPublicConsent=!!f['DEALER PUBLIC CONSENT'];}return o;}
function listingsList(){try{var d=airtableGet('/'+BASE_ID+'/'+encodeURIComponent(listingsTable_())+'?pageSize=100');var a=(d.records||[]).filter(function(r){return r.fields&&r.fields.STATUS==='Approved'}).map(function(r){return liMap_(r,true)});a.sort(function(x,y){return (y.featured-x.featured)||String(y.createdAt).localeCompare(String(x.createdAt))});return{ok:true,listings:a};}catch(e){return{ok:true,listings:[],error:'Listings table not ready'};}}
// Dealer autocomplete (dealer register/list/admin/cars): every ACTIVE
// JELLIIBEAN dealer first, then consented public-directory dealers from
// Approved listings. Name/address/city/state/ZIP publish for Active
// dealers; phone/email publish ONLY with PUBLIC DIRECTORY CONSENT (or
// DEALER PUBLIC CONSENT) checked, preferring PUBLIC PHONE/PUBLIC EMAIL
// over login CONTACT fields. Pending/Disabled accounts and
// Pending/Rejected/Sold/Expired listings never appear. Public car
// dealers not on JELLIIBEAN are added client-side from OpenStreetMap
// (Photon/Overpass, dealer-autocomplete.js) — no scraping anywhere.
// Optional api.q filters (prefix first), capped at 20 with q, else 500.
function dealerNamesList(api){
  var byKey={},order=[];
  function add(e){
    var n=String(e.name||'').trim().replace(/\s+/g,' ').slice(0,160);
    if(!n)return;var k=n.toLowerCase(),old=byKey[k];
    if(!old){e.name=n;byKey[k]=e;order.push(k);return;}
    ['address','email','phone','city','state','zip','website'].forEach(function(f){
      if(!old[f]&&e[f])old[f]=e[f];});
    if(e.active&&!old.active){old.active=true;old.source='jelliibean-active';}
    old.listingCount=(old.listingCount||0)+(e.listingCount||0);
  }
  // 1) Active dealer accounts (table may not exist yet — fail soft).
  try{
    var table=(typeof dealerAccountsTable_==='function')
      ?dealerAccountsTable_():'DEALER ACCOUNTS';
    var off='',pg=0;
    do{
      var d=airtableGet('/'+BASE_ID+'/'+encodeURIComponent(table)+
        '?pageSize=100'+(off?'&offset='+encodeURIComponent(off):''));
      (d.records||[]).forEach(function(r){
        var f=r.fields||{};
        if(f.STATUS!=='Active')return;
        var consent=f['PUBLIC DIRECTORY CONSENT']===true||
          f['DEALER PUBLIC CONSENT']===true;
        add({name:f['DEALER NAME']||'',address:String(f.ADDRESS||'').trim(),
          city:String(f.CITY||'').trim(),state:liState_(f.STATE),
          zip:liZip_(f.ZIP),
          phone:consent?String(f['PUBLIC PHONE']||f.PHONE||'').trim():'',
          email:consent?String(f['PUBLIC EMAIL']||f.EMAIL||'').trim():'',
          website:consent?String(f['PUBLIC WEBSITE']||f.WEBSITE||'').trim():'',
          active:true,source:'jelliibean-active',listingCount:0});
      });
      off=d.offset||'';pg++;
    }while(off&&pg<10);
  }catch(e){/* accounts table not ready: listings directory still works */}
  // 2) Consented directory + names from Approved listings.
  try{
    var counts={},dirBest={},offset='',pages=0;
    do{
      var x=airtableGet('/'+BASE_ID+'/'+encodeURIComponent(listingsTable_())+
        '?pageSize=100'+(offset?'&offset='+encodeURIComponent(offset):''));
      (x.records||[]).forEach(function(r){
        var f=r.fields||{};if(f.STATUS!=='Approved')return;
        var n=String(f['DEALER NAME']||'').trim().replace(/\s+/g,' ').slice(0,120);
        if(!n)return;var k=n.toLowerCase();
        counts[k]=counts[k]||{};counts[k][n]=(counts[k][n]||0)+1;
        if(f['DEALER PUBLIC CONSENT']===true){
          var entry={name:n,address:String(f['DEALER ADDRESS']||'').trim(),
            email:String(f['DEALER EMAIL']||'').trim(),
            phone:String(f['DEALER PHONE']||'').trim(),
            city:String(f['DEALER CITY']||'').trim(),
            state:liState_(f['DEALER STATE']),zip:liZip_(f['DEALER ZIP']),
            website:'',active:false,source:'jelliibean-listing',listingCount:1};
          var score=[entry.address,entry.email,entry.phone,entry.city,
            entry.state,entry.zip].filter(Boolean).length;
          var when=String(f['CREATED AT']||r.createdTime||'');
          if(!dirBest[k]||score>dirBest[k].score||
             (score===dirBest[k].score&&when>dirBest[k].when))
            dirBest[k]={entry:entry,score:score,when:when};
        }
      });
      offset=x.offset||'';pages++;
    }while(offset&&pages<10);
    Object.keys(counts).forEach(function(k){
      var top='',topN=0,total=0;
      Object.keys(counts[k]).forEach(function(n){
        total+=counts[k][n];
        if(counts[k][n]>topN){top=n;topN=counts[k][n];}});
      if(dirBest[k]){var e=dirBest[k].entry;e.name=top;e.listingCount=total;add(e);}
      else add({name:top,address:'',email:'',phone:'',city:'',state:'',zip:'',
        website:'',active:false,source:'jelliibean-listing',listingCount:total});
    });
  }catch(e2){/* listings table not ready: active dealers still return */}
  var directory=order.map(function(k){return byKey[k];});
  directory.sort(function(a,b){
    return (b.active-a.active)||
      (a.name.toLowerCase()<b.name.toLowerCase()?-1:1);});
  var q=String((api&&api.q)||'').trim().toLowerCase();
  if(q){
    var pre=directory.filter(function(e){return e.name.toLowerCase().indexOf(q)===0;});
    var sub=directory.filter(function(e){return e.name.toLowerCase().indexOf(q)>0;});
    directory=pre.concat(sub).slice(0,20);
  }else directory=directory.slice(0,500);
  return{ok:true,dealers:directory.map(function(e){return e.name;}),
    directory:directory};
}
// Listing photos save to Drive here (not via CustomerLeads clSavePhotos_):
// stored-folder failure falls back to a fresh folder, one bad photo never
// loses the rest, and display URLs use Drive thumbnails (uc?export=download
// does not render reliably as an <img> hotlink).
function liPhotoFolder_(){var props=PropertiesService.getScriptProperties();var id=props.getProperty('LISTING_PHOTOS_FOLDER_ID');if(id){try{return DriveApp.getFolderById(id);}catch(e){Logger.log('listing photo folder stale: '+e);}}var it=DriveApp.getFoldersByName('JELLIIBEAN Listing Photos');var folder=it.hasNext()?it.next():DriveApp.createFolder('JELLIIBEAN Listing Photos');try{props.setProperty('LISTING_PHOTOS_FOLDER_ID',folder.getId());}catch(e){}return folder;}
function liSavePhotos_(blobs,label){var folder=liPhotoFolder_();var urls=[],errors=0;blobs.forEach(function(blob,i){try{var nm=blob.getName()||'car.jpg';var dot=nm.lastIndexOf('.');blob.setName(label+'-'+(i+1)+(dot>=0?nm.substring(dot):'.jpg'));var file=folder.createFile(blob);try{file.setSharing(DriveApp.Access.ANYONE_WITH_LINK,DriveApp.Permission.VIEW);}catch(e){Logger.log('listing photo sharing: '+e);}urls.push('https://drive.google.com/thumbnail?id='+file.getId()+'&sz=w1200');}catch(e){errors++;Logger.log('listing photo save '+(i+1)+': '+e);}});return{urls:urls,errors:errors};}
function submitListing(api){api=api||{};if(api.consent!==true)return{ok:false,error:'Consent required'};if(!clEmail_(api.email))return{ok:false,error:'Valid email required — use the same email for the $9.99 payment.'};if(clClean_(api.sellerType,20)==='Dealer'&&!clClean_(api.dealerName,120))return{ok:false,error:'Dealership name required for dealer listings.'};if(!clClean_(api.name,120)||!clClean_(api.phone,40)||!clClean_(api.year,4)||!clClean_(api.make,60)||!clClean_(api.model,80)||!clNum_(api.price))return{ok:false,error:'Name phone year make model price required'};if(!clClean_(api.city,80)||!liState_(api.state)||liZip_(api.zip).length!==5)return{ok:false,error:'City, state (2 letters) and 5-digit ZIP required'};
var dec=liDecodePhotos_(api);if(dec.error)return{ok:false,error:dec.error};
var photos=[],photoWarning='';
if(dec.blobs.length){try{var saved=liSavePhotos_(dec.blobs,'listing-'+Date.now());photos=saved.urls;if(saved.errors||photos.length<dec.blobs.length)photoWarning='Only '+photos.length+' of '+dec.blobs.length+' photos uploaded — email jelliibeanapp@gmail.com and we will add the rest.';}catch(e){Logger.log(e);photoWarning='Your listing saved, but the photos did not upload — email jelliibeanapp@gmail.com and we will add them.';}}
// Idempotent web submit: same externalId (retry after CORS/timeout) returns
// the existing listing — but if that row has no PHOTO URLS and this retry
// carries photos, attach them instead of silently dropping them.
var extId=clClean_(api.externalId,80);
if(/^web-[a-z0-9-]+$/.test(extId)){try{var dup=airtableGet('/'+BASE_ID+'/'+encodeURIComponent(listingsTable_())+'?maxRecords=1&filterByFormula='+encodeURIComponent("{EXTERNAL ID}='"+extId+"'"));if(dup.records&&dup.records.length){var row=dup.records[0];var had=String((row.fields||{})['PHOTO URLS']||'').split('\n').filter(Boolean);if(!had.length&&photos.length){try{airtablePatch('/'+BASE_ID+'/'+encodeURIComponent(listingsTable_())+'/'+row.id,{fields:{'PHOTO URLS':photos.join('\n')},typecast:true});had=photos;}catch(e){Logger.log(e);photoWarning=photoWarning||'Photos uploaded but did not attach — email jelliibeanapp@gmail.com.';}}return{ok:true,id:row.id,duplicate:true,photoCount:had.length,warning:photoWarning||undefined};}}catch(e){Logger.log(e);}}
api.photoUrls=photos;var f=liFields_(api,'Pending');var c;try{c=liPostListing_(f);}catch(e){return{ok:false,error:'Listings table not ready yet'};}try{GmailApp.sendEmail('jelliibeanapp@gmail.com','JELLIIBEAN listing pending: '+f.YEAR+' '+f.MAKE+' '+f.MODEL,JSON.stringify(f,null,2));}catch(e){Logger.log(e);}return{ok:true,id:c.id,photoCount:photos.length,warning:photoWarning||undefined};}
function listingsAdminList(api){var d=customerAdminOk_(api);if(d)return d;var x=airtableGet('/'+BASE_ID+'/'+encodeURIComponent(listingsTable_())+'?pageSize=100');return{ok:true,listings:(x.records||[]).map(function(r){return liMap_(r,false)})};}
function listingUpdate(api){var d=customerAdminOk_(api);if(d)return d;var f={};if(api.status){if(['Pending','Approved','Rejected','Sold','Expired'].indexOf(api.status)<0)return{ok:false,error:'Bad status'};f.STATUS=api.status;}if(api.featured!=null)f.FEATURED=!!api.featured;airtablePatch('/'+BASE_ID+'/'+encodeURIComponent(listingsTable_())+'/'+api.listingId,{fields:f,typecast:true});return{ok:true};}
// Dealer inventory feed: CSV/XML parsed in Admin, rows sent here. permissionConfirmed + dealerName + source required. Dedupe by EXTERNAL ID/VIN in Admin preview; backend caps 100/import, status Pending unless autoApprove true (Legend only).
function listingsImport(api){var d=customerAdminOk_(api);if(d)return d;if(api.permissionConfirmed!==true||!clClean_(api.dealerName,120))return{ok:false,error:'Dealer permission + name required — no scraping'};var rows=(api.rows||[]).slice(0,100),ok=0,errs=[];rows.forEach(function(r,i){r.sellerType='Dealer';r.dealerName=api.dealerName;r.source=api.source||'dealer-feed';r.name=r.name||api.dealerName;r.phone=r.phone||api.dealerPhone||'';r.dealerAddress=api.dealerAddress;r.dealerEmail=api.dealerEmail;r.dealerPhone=api.dealerPhone;r.dealerCity=api.dealerCity;r.dealerState=api.dealerState;r.dealerZip=api.dealerZip;r.dealerPublicConsent=api.dealerPublicConsent===true;if(typeof r.photoUrls==='string')r.photoUrls=r.photoUrls.split('|').filter(Boolean);r.state=liState_(r.state)||liState_(api.dealerState);r.zip=liZip_(r.zip);if(!r.year||!r.make||!r.model||!clNum_(r.price)){errs.push(i+1);return;}try{liPostListing_(liFields_(r,api.autoApprove?'Approved':'Pending'));ok++;}catch(e){errs.push(i+1)}});return{ok:true,imported:ok,skipped:errs};}
