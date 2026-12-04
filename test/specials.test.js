import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLeaseOffers, speakLeaseOffer } from '../src/inventory/specials.js';

const card = (date, description) => `<div id="special--123" class="card__coupon">
<h2 class="card__title--main ">New 2027 Toyota Corolla LE</h2>
<div class="card__expiration"><p>Offer Expires ${date}</p></div>
<div class="card__disclaimer"><p>${description}</p></div></div>`;
const terms = '*Lease a New 2027 Toyota Corolla LE for $119/mo with $7,789 total due at signing (STOCK# 70N00072, TSRP $25,791). 39 months, 7,500 miles/year. Sales tax, title, reg fees additional. Available to well-qualified lessees.';
test('lease offers carry complete published terms and expire in the dealer time zone', () => {
  const [offer] = parseLeaseOffers(card('1/4/2027', terms), '2027-01-04');
  assert.equal(offer.stock, '70N00072');
  assert.match(speakLeaseOffer(offer), /\$119 a month for 39 months, with \$7,789 due at signing/);
  assert.deepEqual(parseLeaseOffers(card('1/4/2027', terms), '2027-01-05'), []);
  assert.deepEqual(parseLeaseOffers(card('2/31/2027', terms), '2027-01-01'), []);
  assert.deepEqual(parseLeaseOffers(card('1/4/2027', terms.replace('7,500 miles/year', '')), '2027-01-04'), []);
});
