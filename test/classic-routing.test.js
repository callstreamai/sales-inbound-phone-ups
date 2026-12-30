import test from 'node:test';
import assert from 'node:assert/strict';
Object.assign(process.env,{NODE_ENV:'test',WEBHOOK_SECRET:'',LEAD_MODE:'safe',CLASSIC_BDC_ADF_TO:'leads@classicarlingtonbg.com',SAFE_LEAD_EMAIL:'test@example.com',RESEND_API_KEY:'fake',LEAD_FROM_EMAIL:'sender@example.com',LEAD_ARCHIVE_BCC:'archive@example.com'});
const {default:app}=await import('../src/server.js');
test('only verified Classic BDC inbound, all three ADF types',async()=>{
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 const original=globalThis.fetch, mail=[];
 globalThis.fetch=async(url,opt)=>{assert.equal(url,'https://api.resend.com/emails');mail.push(JSON.parse(opt.body));return new Response(JSON.stringify({id:'mock'}),{status:200})};
 const post=async(body,path='/lead/submit')=>(await original('http://127.0.0.1:'+server.address().port+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})).json();
 try{
 const b={dealer_id:'classic-buick-gmc-arlington',bdc_direction:'inbound',bdc_line:'+14109704135',customer_name:'Test Caller',customer_phone:'2025551234',vehicle_interest_text:'Yukon'};
 const visit={classic_visit:true,visit_slot:'2030-04-01 14:00',visit_approved:'yes',call_id:'mock-visit'};
 assert.equal((await post(b,'/call/start')).lead_mode,'live');
 assert.equal((await post({...b,...visit,visit_approved:'no'})).status,'invalid_visit');
 assert.equal(mail.length,0);
 for(const extra of [visit,{call_id:'mock-message',comments:'call me'},{call_id:'mock-handoff',comments:'SALES HANDOFF'}]){
 const body={...b,...extra};assert.equal((await post(body)).status,'sent');assert.equal((await post(body)).duplicate,true);
 assert.deepEqual(mail.at(-1).to,[process.env.CLASSIC_BDC_ADF_TO]);assert.equal(mail.at(-1).bcc,undefined);assert.match(mail.at(-1).text,/<adf>/);assert.doesNotMatch(mail.at(-1).subject,/TEST/)}
 assert.equal(mail.length,3);assert.match(mail[0].text,/SALES APPOINTMENT [\s\S]*April 1, 2030 at 2:00 PM Central/);
 for(const x of [{dealer_id:'balise-toyota-warwick'},{bdc_line:''},{bdc_direction:'outbound'},{bdc_line:'{{to}}'},{bdc_direction:'{{direction}}'}]){
 assert.equal((await post({...b,...x,call_id:'safe-'+mail.length})).status,'sent_test_inbox');assert.deepEqual(mail.at(-1).to,['test@example.com'])}
 }finally{globalThis.fetch=original;server.close()}
});
