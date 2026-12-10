import test from 'node:test';
import assert from 'node:assert/strict';
import {searchVehicles} from '../src/inventory/search.js';
import {unitKnownAnswer} from '../src/inventory/vehicleAnswer.js';
process.env.NODE_ENV='test';process.env.WEBHOOK_SECRET='';
const {default:app}=await import('../src/server.js');
const {loadSeed}=await import('../src/inventory/cache.js');
const base={year:2026,make:'GMC',model:'Sierra 1500',condition:'new',body:'Crew Cab',exterior_color:'Summit White',price:56105,price_type:'listed',features:[],fuel:'Gasoline Fuel',interior_color:'Jet Black, Cloth Seat Trim'};
const units=[{...base,stock:'CLOTH',vin:'1'.repeat(17)},{...base,stock:'LEATHER',vin:'2'.repeat(17),price:59000,interior_color:'Jet Black, Perforated Leather-Appointed Front Outboard Seat Trim'}, {...base,stock:'DIESEL',vin:'3'.repeat(17),fuel:'Diesel Fuel'}, {...base,stock:'SYNTHETIC',vin:'4'.repeat(17),interior_color:'Black synthetic leather seats'}, {...base,stock:'UNKNOWN',vin:'5'.repeat(17),interior_color:''}];
test('Alisha: truck alias, leather, color, budget and fuel are simultaneously enforced',()=>{
 const q={condition:'new',body_style:'truck',color:'white',max_price:60000,under_price:true,upholstery:'leather',strict_preferences:true,hard_limits:true,fuel_type:'gas'};
 assert.deepEqual(searchVehicles(units,q).matches.map(v=>v.stock),['LEATHER']);
 assert.equal(searchVehicles(units,{...q,max_price:58000}).matches.length,0);
 assert.deepEqual(searchVehicles(units,{fuel_type:'diesel'}).matches.map(v=>v.stock),['DIESEL']);
 assert.ok(!searchVehicles(units,{fuel_type:'gas'}).matches.some(v=>v.stock==='DIESEL'));
 assert.equal(searchVehicles([{...base,exterior_color:'Coastal Dune'}],q).matches.length,0);
});
test('Alisha: known Jet Black/leather and MSRP answers need no external helper',()=>{
 const facts={selected_slot:1,units:[{slot:1,stock:'TZ441597',interior:'Jet Black, Perforated Leather-Appointed Front Outboard Seat Trim',msrp:'65000'}]};
 assert.match(unitKnownAnswer('What color is the interior and is it leather?',facts).helper_answer,/Jet Black.*Leather/);
 assert.match(unitKnownAnswer('Is it black interior?',facts).helper_answer,/Jet Black/);
 assert.match(unitKnownAnswer('What is the MSRP?',facts).helper_answer,/65,000/);
 facts.units[0].msrp='';assert.match(unitKnownAnswer('What is the MSRP?',facts).helper_answer,/do not have a verified MSRP/);
});
test('Alisha HTTP: no silent relaxation and no cross-model price comparison',async t=>{
 loadSeed('classic-buick-gmc-arlington',units.filter(v=>v.stock!=='LEATHER'));
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));t.after(()=>server.close());
 const post=async body=>(await fetch(`http://127.0.0.1:${server.address().port}/inventory/search`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({dealer_id:'classic-buick-gmc-arlington',...body})})).json();
 const r=await post({requested_model:'Sierra 1500',condition:'new',color:'white',body_style:'truck',max_price:60000,upholstery:'leather',hard_limits:true});
 assert.equal(r.status,'no_match');assert.equal(r.vehicle_stock,'');assert.match(r.no_match_spoken,/no confirmed match.*leather/);
 const comparison=await post({requested_model:'Sierra 1500, Sierra EV',condition:'new',price_comparison:true});
 assert.match(comparison.price_comparison_spoken,/56,105/);assert.match(comparison.price_comparison_spoken,/no verified current listing prices for sierra ev/i);
});
