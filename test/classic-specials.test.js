import test from 'node:test';
import assert from 'node:assert/strict';
import {parseClassicLeaseOffers, speakLeaseOffers, withinMonthlyLeaseBudget, matchingLeaseOffers, refreshLeaseOffers} from '../src/inventory/specials.js';
// Synthetic contract fixtures, never served as real dealer offers.
const terms = 'Lease for $399 per month for 36 months. $3,999 due at signing. 10,000 miles per year. Available to well-qualified lessees. Tax, title and registration extra. No security deposit required. $0.25 per excess mile. Current non-GM lessee required.';
const card = (title, text=terms, expires='12/31/2097') => `<div id="special--1"><h2 class="card__title--main">${title}</h2><div class="card__expiration">Offer Expires ${expires}</div><div class="card__disclaimer"><p>${text}</p></div></div>`;
const dealer={dealer_id:'classic-buick-gmc-arlington',timezone:'America/Chicago',website:'https://www.classicarlington.com'};
test('Classic retains every published eligibility and fee disclosure and excludes incomplete/expired/cash offers',()=>{
 const [o]=parseClassicLeaseOffers(card('2027 GMC Terrain Elevation'),'2097-12-01');
 assert.equal(o.monthly,'399');assert.equal(o.due,'3,999');assert.equal(o.miles,'10,000');
 const speech=speakLeaseOffers([o]);assert.ok(speech.includes(terms));assert.match(speech,/December 31/);
 for(const bad of [terms.replace('10,000 miles per year.',''),terms.replace('No security deposit required.',''),terms.replace('Lease','Buy')]) assert.equal(parseClassicLeaseOffers(card('2027 GMC Terrain Elevation',bad),'2097-12-01').length,0);
 assert.equal(parseClassicLeaseOffers(card('2027 GMC Terrain Elevation',terms,'11/30/2097'),'2097-12-01').length,0);
});
test('Classic monthly limits, model corrections and multi-model comparisons retain separate terms',()=>{
 const offers=parseClassicLeaseOffers(card('2027 GMC Terrain Elevation')+card('2027 Buick Enclave Preferred',terms.replace('$399','$499').replace('36 months','24 months')),'2097-12-01');
 assert.equal(withinMonthlyLeaseBudget(offers,399,true).length,0);
 assert.equal(withinMonthlyLeaseBudget(offers,399,false).length,1);
 assert.equal(withinMonthlyLeaseBudget(offers,500,true).length,2);
 assert.equal(matchingLeaseOffers(offers,dealer,{model:'Enclave'})[0].monthly,'499');
 assert.equal(matchingLeaseOffers(offers,dealer,{model:'Terrain or Enclave'}).length,2);
 assert.equal(matchingLeaseOffers(offers,dealer,{model:'Acadia'}).length,0);
 assert.match(speakLeaseOffers(offers),/24 months/);
});
test('Classic HTTP specials endpoint filters fixture offers and refuses stale cached terms',async t=>{
 process.env.NODE_ENV='test';
 const old=process.env.BROWSERLESS_API_KEY;process.env.BROWSERLESS_API_KEY='fixture-only';
 t.after(()=>{if(old===undefined)delete process.env.BROWSERLESS_API_KEY;else process.env.BROWSERLESS_API_KEY=old;});
 const html='<title>Buick GMC New Car Specials | Classic</title>'+card('2027 GMC Terrain Elevation')+card('2027 Buick Enclave Preferred',terms.replace('$399','$499'));
 const nativeFetch=globalThis.fetch;
 const stub=t.mock.method(globalThis,'fetch',async (url,...args)=>String(url).includes('browserless.io')?new Response(html,{headers:{'X-Response-Code':'200','X-Response-URL':dealer.website+'/newspecials.html'}}):nativeFetch(url,...args));
 await refreshLeaseOffers(dealer);
 const {default:app}=await import('../src/server.js');
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));t.after(()=>server.close());
 const post=async body=> (await nativeFetch(`http://127.0.0.1:${server.address().port}/inventory/specials`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({dealer_id:dealer.dealer_id,kind:'lease',...body})})).json();
 const yes=await post({max_monthly:400,under_monthly:true});assert.equal(yes.status,'verified');assert.equal(yes.offer_count,1);assert.ok(yes.offer_spoken.includes(terms));
 const no=await post({requested_model:'Terrain',max_monthly:399,under_monthly:true});assert.equal(no.status,'no_budget_match');assert.equal(no.offer_requested_model,'Terrain');assert.equal(no.offer_spoken,'');
 assert.equal((await post({model:'Acadia'})).status,'no_verified_terms');
 const time=Date.now;t.mock.method(Date,'now',()=>time()+66*60_000);assert.equal((await post({})).status,'unavailable');
});
