import { loadDealerPage } from '../adapters/browserlessPage.js';
import { cleanInventoryText } from './text.js';
import { detectModel, detectModels } from './search.js';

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

// Classic DealerOn coupons: quote only complete lease disclosures, never cash prices.
export function parseClassicLeaseOffers(html, today) {
  const offers = [];
  for (const card of html.split(/<div\s+id="special--\d+"/i).slice(1)) {
    const title = cleanInventoryText(card.match(/<h2\b[^>]*class="[^"]*\bcard__title--main\b[^"]*"[^>]*>([\s\S]*?)<\/h2>/i)?.[1]);
    const disclosure = cleanInventoryText(card.match(/<div\b[^>]*class="[^"]*\bcard__disclaimer\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i)?.[1]);
    const expiration = cleanInventoryText(card.match(/<div\b[^>]*class="[^"]*\bcard__expiration\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i)?.[1]);
    const date = expiration.match(/^Offer Expires (\d{1,2})\/(\d{1,2})\/(20\d{2})$/i);
    const expires = date ? calendarDate(date[3], date[1], date[2]) : '';
    const monthly = disclosure.match(/\$([\d,]+(?:\.\d{2})?)\s*(?:\/\s*mo(?:nth)?\b|per month\b|a month\b)/i)?.[1];
    const due = disclosure.match(/\$([\d,]+(?:\.\d{2})?)\s+(?:total\s+)?due at signing\b/i)?.[1];
    const term = disclosure.match(/\b(\d{2})[ -]months?\b/i)?.[1];
    const miles = disclosure.match(/\b([\d,]+) miles\s*(?:\/\s*year|per year|a year|annually)\b/i)?.[1];
    const stock = disclosure.match(/\bSTOCK\s*#?\s*:?\s*([A-Z0-9-]{3,20})\b/i)?.[1] || '';
    const model = detectModel(title);
    if (!/^(?:New )?20\d{2} (?:Buick|GMC) [a-z0-9 -]{2,75}$/i.test(title)
      || !model || !/\bleas(?:e|ing)\b/i.test(disclosure) || !expires || expires < today
      || !monthly || !due || !term || !miles
      || !/qualif|approved credit|credit approval/i.test(disclosure)
      || !/tax/i.test(disclosure) || !/security deposit/i.test(disclosure)) continue;
    offers.push({ title, model, stock: stock.toUpperCase(), expires, monthly, due, term, miles,
      disclosure, source_path: '/newspecials.html', dealer_specific: true });
  }
  return offers;
}

function localDate(dealer) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: dealer.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

export function matchingLeaseOffers(offers, dealer, { model, stock, exactModel = false } = {}) {
  const today = localDate(dealer);
  const key = model ? detectModel(model) : '';
  const classic = dealer.dealer_id === 'classic-buick-gmc-arlington';
  const keys = classic ? detectModels(model || '') : [];
  const family = key === 'highlander' && !exactModel && !stock;
  const matches = offers.filter(offer => offer.expires >= today
    && (!model || (key && ((classic ? keys.includes(offer.model) : offer.model === key) || (family && offer.model === 'grand highlander'))))
    && (!stock || offer.stock === stock.toUpperCase()));
  if (family) matches.sort((a, b) => Number(a.model === 'grand highlander') - Number(b.model === 'grand highlander'));
  return matches;
}

async function loadLeasePage(dealer) {
  const html = await loadDealerPage(new URL('/newspecials.html', dealer.website));
  if (!/<title\b[^>]*>[^<]*\bNew Car Specials\b[^<]*<\/title>/i.test(html)) {
    throw new Error('Browserless returned an unexpected dealer page');
  }
  return html;
}

export async function refreshLeaseOffers(dealer) {
  const html = await loadLeasePage(dealer);
  const offers = dealer.dealer_id === 'classic-buick-gmc-arlington'
    ? parseClassicLeaseOffers(html, localDate(dealer)) : parseLeaseOffers(html, localDate(dealer));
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
  if (offer.dealer_specific) return `Classic advertises the ${offer.title.replace(/^New /, '')}. ${offer.disclosure} Offer expires ${date}. Eligibility and vehicle availability must be confirmed by Sales.`;
  return `The advertised ${offer.title.replace(/^New /, '')} lease is $${offer.monthly} a month for ${offer.term} months, with $${offer.due} due at signing and ${offer.miles} miles per year. Tax, title and registration are extra. It applies to the advertised stock unit for well-qualified lessees through ${date}.`;
}

export function withinMonthlyLeaseBudget(offers, maximum, exclusive = false) {
  if (!maximum) return offers;
  return offers.filter(({ monthly }) => {
    const amount = Number(monthly.replaceAll(',', ''));
    return exclusive ? amount < maximum : amount <= maximum;
  });
}

export function speakLeaseOffers(offers) {
  if (offers.some(offer => offer.dealer_specific)) return offers.map(speakLeaseOffer).join(' ');
  if (offers.length === 1) return speakLeaseOffer(offers[0]);
  const common = offers.every(offer => offer.term === offers[0].term
    && offer.miles === offers[0].miles && offer.expires === offers[0].expires);
  if (!common) return offers.map(speakLeaseOffer).join(' ');
  const quotes = offers.map(offer =>
    `The ${offer.title.replace(/^New /, '')} is $${offer.monthly} a month with $${offer.due} due at signing.`);
  const first = offers[0];
  const date = new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' }).format(new Date(first.expires));
  const subject = offers.length === 2 ? 'Both' : 'These offers';
  return `${quotes.join(' ')} ${subject} are for ${first.term} months and ${first.miles} miles per year, for well-qualified lessees, through ${date}. Tax, title and registration are extra.`;
}
