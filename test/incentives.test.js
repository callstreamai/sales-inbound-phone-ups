import test from 'node:test';
import assert from 'node:assert/strict';
import { programs, incentives } from '../src/inventory/incentives.js';
const vehicle={make:'GMC',model:'Sierra 1500',year:'2026'};
const card=amount=>`<div data-dotagging-promotion-id="26-40CF-012" data-dotagging-promotion-name="Lease Loyalty"><a href="/searchnew.aspx?year=2026&amp;make=GMC&amp;model=Sierra+1500"></a><span class="label label-default pull-right">${amount}</span><p><strong>Valid</strong>: 12/1/2026 to 1/4/2027</p><ul class="list-group"><li>Current GM Financial lessees only</li></ul></div>`;
test('preserves alternate amounts, excludes other years and expires after the inclusive local date',()=>{
 const html=card('$750')+card('$1,750')+card('$750')+card('$999').replace('year=2026','year=2027');
 const rows=programs(html,vehicle,'2027-01-04');
 assert.equal(rows.length,1);
 assert.deepEqual(rows[0].amounts,['$750','$1,750']);
 assert.match(rows[0].terms,/GM Financial/);
 for (const day of ['2026-11-30','2027-01-05']) assert.deepEqual(programs(html,vehicle,day),[]);
});
test('requires explicit vehicle and isolates Classic from other dealers',async()=>{
 const classic={dealer_id:'classic-buick-gmc-arlington',website:'https://example.org'};
 assert.equal((await incentives(classic,'Sierra 1500','')).status,'clarify_vehicle');
 assert.equal((await incentives({dealer_id:'balise-toyota-warwick'},'Sierra 1500','2026')).status,'unsupported');
 assert.equal((await incentives(classic,'Sierra 1500','2026',async()=>'<a href="/manufacturer-specials.aspx?type=cash&amp;year=2026&amp;make=GMC&amp;model=Sierra+EV">')).status,'no_listing');
});
