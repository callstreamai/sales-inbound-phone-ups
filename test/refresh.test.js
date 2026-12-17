import {test} from 'node:test';
import assert from 'node:assert/strict';
import {captureDirect} from '../src/adapters/direct.js';
const dealer={website:'https://example.org',platform:'dealeron'};
const sources={new:['https://example.org/new?pn=96'],used:['https://example.org/used?pn=96']};
function page(n,total,offset=0) {
  return {Paging:{PaginationDataModel:{PageSize:96,PageNumber:n,TotalPages:Math.ceil(total/96),TotalCount:total}},
    DisplayCards:Array.from({length:Math.min(96,total-96*(n-1))},(_,i)=>({VehicleCard:{VehicleVin:String(10000000000000000n+BigInt(offset+i+96*(n-1))),VehicleYear:2026,VehicleModel:'Sierra 1500'}}))};
}
test('accepts only complete new and used sets including short last pages',async()=>{
 const result=await captureDirect(dealer,sources,async u=>{
  const url=new URL(u);
  assert.equal(url.searchParams.get('pn'),'96');
  return url.pathname==='/new'?page(Number(url.searchParams.get('pt')||1),100):page(1,23,500);
 });
 assert.equal(result.vehicles.length,123);
 assert.equal(result.diagnostics.new.expected,100);
});
test('rejects four of 96, duplicates, missing metadata and repeated pages',async()=>{
 for(const bad of [p=>p.DisplayCards.splice(4),p=>p.DisplayCards[1]=p.DisplayCards[0],p=>delete p.Paging,p=>p.Paging.PaginationDataModel.PageNumber=2]){
  const p=page(1,100);bad(p);
  await assert.rejects(captureDirect(dealer,sources,async()=>p),/Incomplete|Inconsistent/);
 }
});
