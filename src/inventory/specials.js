import { cleanInventoryText } from './text.js';
import { detectModel } from './search.js';

const cache = new Map();
const refreshMs = 60 * 60_000;
const maxAgeMs = refreshMs + 5 * 60_000;

function calendarDate(year, month, day) {
  const date = new Date(Date.UTC(+year, +month - 1, +day));
  const iso = date.toISOString().slice(0, 10);
  const expected = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  return iso === expected ? iso : '';
}

export function parseLeaseOffers(html, today) {
  const offers = [];
  for (const card of html.split(/<div\s+id="special--\d+"/i).slice(1)) {
    const title = cleanInventoryText(card.match(/<h2\b[^>]*class="[^"]*\bcard__title--main\b[^"]*"[^>]*>([\s\S]*?)<\/h2>/i)?.[1]);
    const disclaimer = cleanInventoryText(card.match(/<div\b[^>]*class="[^"]*\bcard__disclaimer\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i)?.[1]);
    const expirationBlock = card.match(/<div\b[^>]*class="[^"]*\bcard__expiration\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i)?.[1];
    const date = cleanInventoryText(expirationBlock).match(/^Offer Expires (\d{1,2})\/(\d{1,2})\/(20\d{2})$/i);
    const expires = date ? calendarDate(date[3], date[1], date[2]) : '';
    const monthly = disclaimer.match(/^\*?Lease a New .+? for \$([\d,]+)\s*\/\s*mo\b/i)?.[1];
    const due = disclaimer.match(/\$([\d,]+)\s+total due at signing\b/i)?.[1];
    const term = disclaimer.match(/\b(\d{2}) months\b/i)?.[1];
    const miles = disclaimer.match(/\b([\d,]+) miles\s*\/\s*year\b/i)?.[1];
    const stock = disclaimer.match(/\bSTOCK#\s*([A-Z0-9-]{3,20})\b/i)?.[1];
    const model = detectModel(title);
    if (!/^New 20\d{2} Toyota [a-z0-9 -]{2,75}$/i.test(title) || !model || !expires || expires < today || !monthly || !due || !term || !miles || !stock) continue;
    if (!/well.qualifi/i.test(disclaimer) || !/sales tax, title, reg(?:istration)? fees additional/i.test(disclaimer)) continue;
    offers.push({ title, model, stock: stock.toUpperCase(), expires, monthly, due, term, miles });
  }
  return offers;
}

function localDate(dealer) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: dealer.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

export function matchingLeaseOffers(offers, dealer, { model, stock } = {}) {
  const today = localDate(dealer);
  const key = model ? detectModel(model) : '';
  return offers.filter(offer => offer.expires >= today && (!model || (key && offer.model === key)) && (!stock || offer.stock === stock.toUpperCase()));
}

async function loadLeasePage(dealer) {
  const token = process.env.BROWSERLESS_API_KEY;
  if (!token) throw new Error('BROWSERLESS_API_KEY is not configured');
  const region = process.env.BROWSERLESS_REGION || 'production-sfo.browserless.io';
  if (!/^[a-z0-9-]+\.browserless\.io$/i.test(region)) throw new Error('Invalid Browserless region');
  const endpoint = new URL('/content', 'https://' + region);
  endpoint.searchParams.set('token', token);
  const url = new URL('/newspecials.html', dealer.website);
  let response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: url.href, gotoOptions: { waitUntil: 'domcontentloaded', timeout: 20_000 } }),
      signal: AbortSignal.timeout(25_000),
    });
  } catch {
    throw new Error('Browserless lease page request failed');
  }
  if (!response.ok) throw new Error(`Browserless HTTP ${response.status}`);
  const dealerStatus = Number(response.headers.get('x-response-code'));
  if (dealerStatus < 200 || dealerStatus >= 300) {
    throw new Error(dealerStatus ? `Dealer specials HTTP ${dealerStatus}` : 'Browserless did not report a dealer response code');
  }
  const final = response.headers.get('x-response-url');
  if (final && (new URL(final).origin !== url.origin || new URL(final).pathname !== url.pathname)) {
    throw new Error('Dealer specials navigation redirected to another page');
  }
  const html = await response.text();
  if (!/<title\b[^>]*>[^<]*\bNew Car Specials\b[^<]*<\/title>/i.test(html)) {
    throw new Error('Browserless returned an unexpected dealer page');
  }
  return html;
}

export async function refreshLeaseOffers(dealer) {
  const html = await loadLeasePage(dealer);
  const offers = parseLeaseOffers(html, localDate(dealer));
  const fetchedAt = new Date().toISOString();
  cache.set(dealer.dealer_id, { offers, fetchedAt });
  return { count: offers.length, fetchedAt };
}

export function startLeaseOffersRefresh(dealer) {
  const refresh = async () => {
    try {
      const { count, fetchedAt } = await refreshLeaseOffers(dealer);
      console.log(JSON.stringify({ event: 'lease_specials_refreshed', dealer_id: dealer.dealer_id, source: 'browserless', count, fetched_at: fetchedAt }));
    } catch (error) {
      console.warn(JSON.stringify({ event: 'lease_specials_refresh_failed', dealer_id: dealer.dealer_id, reason: error.message }));
    }
  };
  void refresh();
  setInterval(refresh, refreshMs).unref();
}

export function currentLeaseOffers(dealer, query) {
  const entry = cache.get(dealer.dealer_id);
  if (!entry || Date.now() - Date.parse(entry.fetchedAt) > maxAgeMs) return null;
  return { offers: matchingLeaseOffers(entry.offers, dealer, query), fetchedAt: entry.fetchedAt };
}

export function speakLeaseOffer(offer) {
  const date = new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' }).format(new Date(offer.expires));
  return `The advertised ${offer.title.replace(/^New /, '')} lease is $${offer.monthly} a month for ${offer.term} months, with $${offer.due} due at signing and ${offer.miles} miles per year. Tax, title and registration are extra. It applies to the advertised stock unit for well-qualified lessees through ${date}.`;
}
