import { cleanInventoryText } from './text.js';
import { detectModel } from './search.js';

const cache = new Map();
const ttlMs = 5 * 60_000;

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

export async function currentLeaseOffers(dealer, query) {
  const url = new URL('/newspecials.html', dealer.website);
  const today = localDate(dealer);
  let entry = cache.get(url.href);
  if (!entry || entry.today !== today || Date.now() - entry.fetchedAt > ttlMs) {
    const response = await fetch(url, { signal: AbortSignal.timeout(4500) });
    if (!response.ok) throw new Error('Dealership specials page unavailable');
    const html = await response.text();
    entry = { today, fetchedAt: Date.now(), offers: parseLeaseOffers(html, today) };
    cache.set(url.href, entry);
  }
  return matchingLeaseOffers(entry.offers, dealer, query);
}

export function speakLeaseOffer(offer) {
  const date = new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' }).format(new Date(offer.expires));
  return `The advertised ${offer.title.replace(/^New /, '')} lease is $${offer.monthly} a month for ${offer.term} months, with $${offer.due} due at signing and ${offer.miles} miles per year. Tax, title and registration are extra. It applies to the advertised stock unit for well-qualified lessees through ${date}.`;
}
