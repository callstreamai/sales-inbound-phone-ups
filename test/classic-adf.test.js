import test from 'node:test';
import assert from 'node:assert/strict';
import { classicAdf } from '../src/lead/adf.js';

const dealer = { name: 'Classic Buick GMC Arlington', sales_phone: '+18173856156' };
const caller = {customer_name:'Test Caller', customer_phone:'+12025550123',
  vehicle_make:'Jeep', vehicle_model:'Gladiator', vehicle_interest_text:'2022 Jeep Gladiator Willys 4x4',
  comments:'Sales appointment. Visit status confirmed. Appointment contact confirmed by caller.',
  trade_description:'2023 Kia Telluride', has_trade:false, call_id:'example-visit'};
const raw = {classic_visit:true, visit_slot:'2026-12-30 18:00', has_trade:'undecided'};
const stock = {year:2022,make:'Jeep',model:'Gladiator',condition:'used',trim:'Willys 4x4',
  vin:'1'.repeat(17),stock:'ABC123',price:25000,mileage:34000,exterior_color:'Black'};
test('Classic visit keeps vehicle details and does not infer trade consent or a specific VIN',()=>{
  const x=classicAdf(dealer,caller,raw,null,[stock]);
  assert.match(x, /<vehicle interest="buy" status="used"><year>2022<\/year><make>Jeep<\/make><model>Gladiator<\/model><trim>Willys 4x4<\/trim>/);
  assert.match(x, /preferredcontact="1">2025550123/);
  assert.match(x, /<comments>SALES APPOINTMENT \/ TEST DRIVE\nStatus: Confirmed\nAppointment: December 30, 2026 at 6:00 PM Central/);
  assert.match(x, /Current Vehicle: 2023 Kia Telluride\nTrade-In Interest: Unconfirmed\nContact Number: Confirmed/);
  assert.equal(x.split('2022 Jeep Gladiator Willys 4x4').length,2);
  assert.doesNotMatch(x,/not discussed|interest="trade-in"|<email|<vin>|<stock>/);
});
test('Exact listing, tentative appointment and explicit trade',()=>{
  const x=classicAdf(dealer,{...caller,has_trade:true,comments:'Visit status tentative.'},{...raw,has_trade:'yes'},stock,[]);
  assert.match(x, /<vin>1{17}<\/vin><stock>ABC123<\/stock><trim>/);
  assert.match(x, /interest="trade-in" status="used"><year>2023<\/year><make>Kia<\/make><model>Telluride/);
  assert.match(x, /Status: Tentative/);
  assert.match(x, /units="mi">34000/);
});
test('A message is not an appointment and unknown vehicle details stay empty',()=>{
  const x=classicAdf(dealer,{customer_name:'Test User',customer_phone:'2025550123',comments:'A & B <sales>'},{},null,[]);
  assert.match(x, /<year\/><make\/><model\/>/);
  assert.match(x, /A &amp; B &lt;sales&gt;/);
  assert.doesNotMatch(x,/Trade-In|APPOINTMENT|Contact Number: Confirmed/);
});
