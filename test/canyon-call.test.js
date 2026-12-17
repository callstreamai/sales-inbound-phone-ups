import test from 'node:test';
import assert from 'node:assert/strict';
process.env.NODE_ENV='test';process.env.WEBHOOK_SECRET='';
const {default:app}=await import('../src/server.js');
const {loadSeed}=await import('../src/inventory/cache.js');
test('Canyon call: model range, alternative paints, retained limits, missing matches',async t=>{
 const id='classic-buick-gmc-arlington';
 const list=[['Onyx Black',57089],['Summit White',43544],['Volcanic Red',62000],['Onyx Black',27000]];
 loadSeed(id,list.map(([exterior_color,price],i)=>({exterior_color,price,condition:i===3?'used':'new',price_type:'listed',year:2026,model:'Canyon',make:'GMC',body:'Crew Cab',vin:String(i+1).repeat(17),stock:'ST'+i,features:[]})));
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));t.after(()=>server.close());
 const lookup=async extra=>(await fetch('http://127.0.0.1:'+server.address().port+'/inventory/search',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({dealer_id:id,requested_model:'Canyon',alternative_colors:true,condition:'new',hard_limits:true,body_style:'truck',...extra})})).json();
 const range=await lookup({price_comparison:true});assert.match(range.price_comparison_spoken,/43,544.*62,000/);
 for(const color of ['black, white','black or white','Onyx Black / Summit White']){
 const r=await lookup({color});assert.equal(r.match_count,2);assert.match(r.inventory_opening,/Onyx Black/);assert.match(r.inventory_opening,/Summit White/);
 const limited=await lookup({color,max_price:50000});assert.equal(limited.match_count,1);assert.equal(limited.vehicle_1_color,'Summit White');
 }
 const empty=await lookup({color:'blue, green',price_comparison:true});assert.equal(empty.match_count,0);assert.doesNotMatch(empty.price_comparison_spoken,/43,544/);
});
