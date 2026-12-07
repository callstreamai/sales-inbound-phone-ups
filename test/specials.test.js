import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLeaseOffers, speakLeaseOffer, currentLeaseOffers, refreshLeaseOffers, matchingLeaseOffers, withinMonthlyLeaseBudget, speakLeaseOffers } from '../src/inventory/specials.js';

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

test('refreshes offers through Browserless and rejects a dealer-page error', async (t) => {
  const original = process.env.BROWSERLESS_API_KEY;
  process.env.BROWSERLESS_API_KEY = 'test-only-token';
  t.after(() => {
    if (original === undefined) delete process.env.BROWSERLESS_API_KEY;
    else process.env.BROWSERLESS_API_KEY = original;
  });
  const dealer = { dealer_id: 'browserless-test', timezone: 'America/New_York', website: 'https://dealer.example/' };
  const html = '<title>Toyota New Car Specials | Dealer</title>' + card('1/4/2097', terms);
  const remote = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.ok(url.hostname.endsWith('.browserless.io'));
    assert.equal(url.pathname, '/content');
    assert.equal(url.searchParams.get('token'), 'test-only-token');
    assert.equal(options.method, 'POST');
    assert.equal(JSON.parse(options.body).url, 'https://dealer.example/newspecials.html');
    return new Response(html, { headers: { 'X-Response-Code': '200', 'X-Response-URL': 'https://dealer.example/newspecials.html' } });
  });
  assert.equal(currentLeaseOffers(dealer, {}), null);
  const result = await refreshLeaseOffers(dealer);
  assert.equal(result.count, 1);
  assert.equal(currentLeaseOffers(dealer, { model: 'Corolla' }).offers[0].stock, '70N00072');
  assert.deepEqual(currentLeaseOffers(dealer, { model: 'Camry' }).offers, []);
  assert.equal(remote.mock.callCount(), 1);
  remote.mock.mockImplementation(async () => new Response('', { headers: { 'X-Response-Code': '403' } }));
  await assert.rejects(refreshLeaseOffers(dealer), /Dealer page HTTP 403/);
  assert.equal(currentLeaseOffers(dealer, {}).fetchedAt, result.fetchedAt);
});

test('Highlander family includes both models, with their own trims and a monthly ceiling', () => {
  const dealer = { timezone: 'America/New_York' };
  const common = { expires: '2097-01-04', term: '39', miles: '7,500' };
  const grand = { ...common, title: 'New 2026 Toyota Grand Highlander XLE AWD', model: 'grand highlander', stock: 'GRAND1', monthly: '339', due: '8,009' };
  const regular = { ...common, title: 'New 2026 Toyota Highlander Limited AWD', model: 'highlander', stock: 'REG1', monthly: '449', due: '8,119' };
  const other = { ...common, title: 'New 2026 Toyota Corolla LE', model: 'corolla', stock: 'OTHER1', monthly: '119', due: '7,789' };
  const cached = [grand, regular, other];
  const family = matchingLeaseOffers(cached, dealer, { model: 'Highlander' });
  assert.deepEqual(family, [regular, grand]);
  assert.deepEqual(matchingLeaseOffers(cached, dealer, { model: 'Grand Highlander' }), [grand]);
  assert.deepEqual(matchingLeaseOffers(cached, dealer, { model: 'Highlander', exactModel: true }), [regular]);
  assert.deepEqual(matchingLeaseOffers(cached, dealer, { model: 'Highlander', stock: 'REG1' }), [regular]);
  assert.deepEqual(withinMonthlyLeaseBudget(family, 400, true), [grand]);
  assert.deepEqual(withinMonthlyLeaseBudget(family, 339, true), []);
  assert.deepEqual(withinMonthlyLeaseBudget(family, 339), [grand]);
  assert.match(speakLeaseOffers(family), /Highlander Limited AWD is \$449.*Grand Highlander XLE AWD is \$339/);
});
