import test from 'node:test'
import assert from 'node:assert/strict'
import {classicAdf} from '../src/lead/adf.js'
const format=raw=>classicAdf({name:'Classic'}, {customer_name:'Synthetic Example',customer_phone:'2025550123',vehicle_interest_text:'used Jeep',comments:'Appointment contact confirmed by caller.'},{classic_visit:true,visit_slot:'2026-12-31 10:00',...raw},null,[])
test('appointment preserves caller details, no listing claims',()=>{
 const x=format({budget_cap:'30000',budget_rule:'under',paint_choice:'gray',check_before:'yes',extra_note:'please check <gray> & call'})
 for(const s of ['10:00 AM Central','gray exterior','under $30,000','before the visit','&lt;gray&gt; &amp; call','Contact Number: Confirmed'])assert(x.includes(s),s)
 assert(!/<price|<email|<vin|<stock/.test(x))
})
test('optional validated email, phone remains preferred',()=>{
 const x=format({visit_email:'jamie.test@example.com'})
 assert(x.includes('<email>jamie.test@example.com</email>')&&x.includes('unverified')&&x.includes('preferredcontact="1"'))
 for(const visit_email of ['','no','??','joe@','@x.com','jen..smith@example.com','jan at example.com','{{visit_email}}','no thanks','<x>@example.com'])assert(!format({visit_email}).includes('<email>'))
})
test('notes fallback',()=>{assert(!/Customer Summary|Sales Follow-Up|<email/.test(format({})))})
