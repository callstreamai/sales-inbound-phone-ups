import { loadDealerPage } from '../adapters/browserlessPage.js';
import { cleanInventoryText } from './text.js';

const vdpCache = new Map();
const inFlight = new Map();

export function listedSeatMaterial(html) {
  const descriptors = new Set();
  for (const match of html.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
    const label = cleanInventoryText(match[1]).trim();
    if (!/\b(?:seat (?:trim|upholstery)|(?:cloth|fabric|leather|softex|leatherette) seats)\b/i.test(label) || /wheel|steering|headliner|cover|console|door/i.test(label)) continue;
    if (/\b(?:softex|leatherette|synthetic leather|faux leather)\b/i.test(label)) descriptors.add('synthetic upholstery');
    else if (/\b(?:cloth|fabric)\b/i.test(label) && /\bleather\b/i.test(label)) descriptors.add('cloth and leather-trimmed upholstery');
    else if (/\b(?:cloth|fabric)\b/i.test(label)) descriptors.add('cloth seats');
    else if (/\bleather\b/i.test(label)) descriptors.add('leather-trimmed seats');
  }
  return descriptors.size === 1 ? [...descriptors][0] : '';
}

export async function exactListingSeatMaterial(dealer, record) {
  if (!record?.vin || !record.url || !/^[A-HJ-NPR-Z0-9]{17}$/i.test(record.vin)) return '';
  const dealerUrl = new URL(dealer.website);
  const url = new URL(record.url, dealerUrl);
  const vin = record.vin.toUpperCase();
  if (url.origin !== dealerUrl.origin || !(url.pathname.toUpperCase().includes(vin) || url.searchParams.get('vin')?.toUpperCase() === vin)) return '';
  const key = url.href;
  const cached = vdpCache.get(key);
  if (cached && Date.now() - cached.fetched < 60 * 60_000) return cached.material;
  if (inFlight.has(key)) return inFlight.get(key);
  // Bound calls to the browser provider and deduplicate simultaneous questions about a VIN.
  if (inFlight.size >= 2) return '';
  const check = (async () => {
    try {
      const html = await loadDealerPage(url, { navigationMs: 8000, requestMs: 10_000 });
      if (!html.toUpperCase().includes(vin)) return '';
      const material = listedSeatMaterial(html);
      vdpCache.set(key, { material, fetched: Date.now() });
      return material;
    } catch {
      return '';
    } finally {
      inFlight.delete(key);
    }
  })();
  inFlight.set(key, check);
  return check;
}

// Unit upholstery is deterministic: never borrow material from another slot/model.
export function unitMaterialAnswer(question, facts) {
  const asksInteriorColor = /\b(?:interior|seat|seats|upholstery|inside)\b/i.test(question) && /\bcolou?rs?\b/i.test(question);
  if (!asksInteriorColor && !/\b(leather|softex|upholstery|fabric|cloth|seating material|seat material|interior material)\b/i.test(question)) return null;
  const units = (facts.units || []).filter(u => u && typeof u.stock === 'string' && u.stock);
  let candidates = units;
  const stock = units.find(u => question.toLowerCase().includes(u.stock.toLowerCase()));
  if (stock) candidates = [stock];
  else {
    if (/\b(used|pre.?owned)\b/i.test(question)) candidates = candidates.filter(u => u.condition !== 'new');
    else if (/\bnew\b/i.test(question)) candidates = candidates.filter(u => u.condition === 'new');
    const colors = ['red', 'white', 'black', 'blue', 'green', 'silver', 'gray'];
    for (const color of colors) if (new RegExp(`\\b${color}\\b`, 'i').test(question)) candidates = candidates.filter(u => new RegExp(`\\b${color}\\b`, 'i').test(u.color || ''));
    if (candidates.length > 1 && Number(facts.selected_slot) > 0) candidates = candidates.filter(u => Number(u.slot) === Number(facts.selected_slot));
  }
  // General model upholstery questions still use manufacturer guidance via OpenAI.
  if (!units.length || !/\b(this|that|it|one|used|new|red|white|black|blue|green|silver|gray)\b/i.test(question) && !stock && !Number(facts.selected_slot)) return null;
  if (candidates.length !== 1) return { success: true, status: 'clarify_unit', helper_answer: 'Which of the listed vehicles would you like me to check the seating material for?', helper_sales_note: 'Caller asked about upholstery; the unit needs clarification.', helper_source: 'verified_unit_facts' };
  const u = candidates[0];
  if (asksInteriorColor) {
    const interior = String(u.interior || '').trim();
    const verified = interior && !/^(?:unknown|unspecified|n\/a|null|none)$|\{\{/i.test(interior);
    return { success: true, status: 'answered', helper_source: 'verified_unit_facts',
      helper_answer: verified ? 'That listing shows ' + interior + ' inside.' : 'That listing does not give an interior color.',
      helper_sales_note: 'Interior color checked on stock ' + u.stock };
  }
  // Only an explicit upholstery label establishes material; a feature mentioning
  // a leather steering wheel or an interior color is not seating evidence.
  const material = String(u.interior || '');
  let answer;
  if (/softex/i.test(material)) answer = 'The listing describes the seating as SofTex, which is synthetic upholstery rather than genuine leather.';
  else if (/fabric|cloth/i.test(material)) answer = 'The listing describes fabric or cloth seating rather than genuine leather.';
  else if (/leather/i.test(material) && !/leatherette|synthetic|faux/i.test(material)) answer = 'The listing describes leather seating for that vehicle.';
  else answer = 'That vehicle’s listing does not specify the seating material, so I cannot confirm genuine leather from it. Sales can check the exact upholstery for that stock number.';
  return { success: true, status: 'answered', helper_answer: answer, helper_sales_note: `Upholstery question for stock ${u.stock}; answered only from that unit's interior description.`, helper_source: 'verified_unit_facts', ...(!/softex|fabric|cloth|leather/i.test(material) || /leatherette|synthetic|faux/i.test(material) ? { needs_exact_listing: u.stock } : {}) };
}
