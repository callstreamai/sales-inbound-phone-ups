import test from 'node:test';
import assert from 'node:assert/strict';
import { extractVehicles } from '../src/inventory/normalize.js';
const vin = '1GTP1BEK2T1245446';
function quote(html, baseUrl='https://www.classicarlington.com', condition='new') {
  return extractVehicles({ DisplayCards:[{ VehicleCard: {
    VehicleVin:vin, VehicleYear:2026, VehicleModel:'Canyon',
    VehiclePriceLibrary:Buffer.from('Internet Price:44234;MSRP:44234;Selling Price:45528').toString('base64'),
    WasabiVehiclePricingPanelViewModel:{PriceStakViewModel:{PriceStakTabsModel:{Vin:vin,BuyContent:html}}}
  }}]}, {baseUrl,condition})[0];
}
test('Classic purchase price takes priority over Internet Price, MSRP and pre-fee price',()=>{
  const v=quote('$4,000 SAVINGS <b>$45,753</b> CLASSIC PRICE Less MSRP: $44,234');
  assert.equal(v.price,45753);assert.equal(v.msrp,44234);
  assert.equal(quote('$29,212 CLASSIC PRICE Less Selling Price: $28,987',undefined,'used').price,29212);
});
test('No invented Classic quote and no cross-dealer change',()=>{
  assert.equal(quote('Call for price').price,null);
  assert.equal(quote('$45,753 CLASSIC PRICE','https://www.example.com').price,44234);
});
