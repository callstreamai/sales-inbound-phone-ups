export async function loadDealerPage(url, { navigationMs = 20_000, requestMs = 25_000 } = {}) {
  const token = process.env.BROWSERLESS_API_KEY;
  if (!token) throw new Error('BROWSERLESS_API_KEY is not configured');
  const region = process.env.BROWSERLESS_REGION || 'production-sfo.browserless.io';
  if (!/^[a-z0-9-]+\.browserless\.io$/i.test(region)) throw new Error('Invalid Browserless region');
  const endpoint = new URL('/content', 'https://' + region);
  endpoint.searchParams.set('token', token);
  let response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: url.href, gotoOptions: { waitUntil: 'domcontentloaded', timeout: navigationMs } }),
      signal: AbortSignal.timeout(requestMs),
    });
  } catch {
    throw new Error('Browserless dealer page request failed');
  }
  if (!response.ok) throw new Error(`Browserless HTTP ${response.status}`);
  const dealerStatus = Number(response.headers.get('x-response-code'));
  if (dealerStatus < 200 || dealerStatus >= 300) {
    throw new Error(dealerStatus ? `Dealer page HTTP ${dealerStatus}` : 'Browserless did not report a dealer response code');
  }
  const final = response.headers.get('x-response-url');
  if (final && (new URL(final).origin !== url.origin || new URL(final).pathname.toLowerCase() !== url.pathname.toLowerCase())) {
    throw new Error('Browserless redirected off the expected dealer page');
  }
  return response.text();
}
