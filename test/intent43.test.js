import test from 'node:test'
import assert from 'node:assert/strict'
import {classicAdf} from '../src/lead/adf.js'
const dealer={name:'Classic'}
const buyer={customer_name:'Example Caller',customer_phone:'2025550147',vehicle_condition:'new',vehicle_interest_text:'new Buick Enclave SUV',vehicle_make:'Buick',vehicle_model:'Enclave'}
test('Model shopping is not a stock selection',()=>{
 const xml=classicAdf(dealer,buyer,{classic_visit:true,promo_interest:'yes',inventory_interest:'yes',inventory_examples:'Gray $44,078 and Cherry Red $44,228',visit_email:'test@example.com'},null,[])
 for(const x of ['<model>Enclave</model>','new Buick Enclave SUV','specials and promotions','available inventory','Review applicable incentives','Gray $44,078','<email>test@example.com</email>'])assert(xml.includes(x))
 assert(!/<stock>|<price |<vin>|<trim>/.test(xml))
})
test('No inferred promotions or inventory notes on unrelated visits',()=>{
 const xml=classicAdf(dealer,buyer,{classic_visit:true},null,[])
 assert(!/promotions|Inventory examples|<email>/.test(xml))
})
