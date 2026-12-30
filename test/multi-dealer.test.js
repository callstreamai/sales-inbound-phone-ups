import test from 'node:test';
import assert from 'node:assert/strict';
process.env.NODE_ENV = 'test';
process.env.WEBHOOK_SECRET = '';
process.env.LEAD_MODE = 'live';
process.env.SAFE_LEAD_EMAIL = 'test@example.com';
process.env.LEAD_ARCHIVE_BCC = 'archive@example.com';
process.env.RESEND_API_KEY = 'test-only';
process.env.LEAD_FROM_EMAIL = 'sender@example.com';
const { default: app } = await import('../src/server.js');
const { loadSeed } = await import('../src/inventory/cache.js');
const { findDealer, salesStatus } = await import('../src/dealers.js');

test('Classic remains test-only with shared live mode and inventory stays dealer-scoped', async () => {
  const classic = 'classic-buick-gmc-arlington';
  const balise = 'balise-toyota-warwick';
  assert.equal(findDealer({ dealer_id: 'missing' }), null);
  assert.equal(findDealer({}), null);
  assert.equal(salesStatus(findDealer({ dealer_id: classic }), new Date('2026-12-13T18:00:00Z')).sales_open, false);
  const unit = { vin: '1'.repeat(17), stock: 'SAME', year: 2026, make: 'GMC', model: 'Sierra 1500', condition: 'new', features: [] };
  loadSeed(classic, [unit]);
  loadSeed(balise, [{ ...unit, vin: '2'.repeat(17), make: 'Toyota', model: 'Camry' }]);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const originalFetch = globalThis.fetch;
  const emails = [];
  globalThis.fetch = async (url, options) => {
    if (url === 'https://api.resend.com/emails') {
      emails.push({ body: JSON.parse(options.body), headers: options.headers });
      return new Response(JSON.stringify({ id: 'test-email-id' }), { status: 200 });
    }
    return originalFetch(url, options);
  };
  const post = async (path, body) => (await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })).json();
  try {
    for (const [dealer_id, make] of [[classic, 'GMC'], [balise, 'Toyota']]) {
      const r = await post('/inventory/search', { dealer_id, stock: 'SAME' });
      assert.equal(r.vehicle_1_make, make);
    }
    assert.equal((await post('/call/start', { dealer_id: classic })).lead_mode, 'safe');
    const body = { dealer_id: classic, call_id: 'same-call', customer_name: 'Authorized Test', vehicle_stock: 'SAME' };
    const first = await post('/lead/submit', body);
    const retry = await post('/lead/submit', body);
    assert.equal(first.status, 'sent_test_inbox');
    assert.equal(retry.duplicate, true);
    assert.equal(emails.length, 1);
    assert.deepEqual(emails[0].body.to, ['test@example.com']);
    assert.equal(emails[0].body.bcc, undefined);
    assert.equal(emails[0].headers['Idempotency-Key'], `safe:${classic}:same-call`);
    assert.match(first.message, /test inbox/);
    assert.doesNotMatch(emails[0].body.text, /Trade-in: not discussed|interest="trade-in"/);
    assert.match(emails[0].body.text, /<make>GMC<.make>/);
    const other = await post('/lead/submit', { ...body, dealer_id: balise });
    assert.equal(other.status, 'dealer_adf_email_missing');
    assert.equal(other.duplicate, undefined);
  } finally {
    globalThis.fetch = originalFetch;
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
