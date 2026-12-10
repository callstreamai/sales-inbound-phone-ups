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
  if (!/\b(leather|softex|upholstery|fabric|cloth|seating material|seat material|interior material)\b/i.test(question)) return null;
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

// Answer already-returned unit facts without an external generative helper.
export function unitKnownAnswer(question, facts) {
 const interior = /\b(interior|inside)\b/i.test(question) && /color|black|white|brown|tan|gray|grey|beige/i.test(question);
 const msrp = /\bmsrp\b|sticker price|manufacturer.*suggested/i.test(question);
 if (!interior && !msrp) return null;
 const units = (facts.units || []).filter(u => u?.stock);
 let u = units.find(u => question.toLowerCase().includes(String(u.stock).toLowerCase()));
 if (!u && Number(facts.selected_slot)) u = units.find(u => Number(u.slot) === Number(facts.selected_slot));
 if (!u && units.length === 1) u = units[0];
 if (!u) return {success:true,status:'clarify_unit',helper_answer:'Which listed vehicle do you mean?',helper_source:'verified_unit_facts'};
 let answer;
 if (interior) answer = u.interior && !String(u.interior).includes('{{') ? `The listing specifies ${cleanInventoryText(u.interior)} for the interior.` : 'The interior color is not specified in this listing.';
 if (msrp) {
   const amount=Number(u.msrp);
   answer=amount>0 ? `The listed MSRP is ${amount.toLocaleString('en-US')} dollars.` : 'I do not have a verified MSRP for that unit. Its advertised selling price is separate from MSRP.';
 }
 return {success:true,status:'answered',helper_answer:answer,helper_source:'verified_unit_facts',helper_sales_note:`Answered from stock ${u.stock}.`};
}

export function classicTruckAnswer(question) {
 let answer='';
 if (/\bslt\b/i.test(question) && /\bdenali\b/i.test(question) && /compare|difference|versus|\bvs\b|between/i.test(question))
  answer='For the 2026 Sierra 1500, SLT includes a 5.3L V8 and power front seats, while Denali adds a more luxurious cabin with wood and aluminum trim, perforated-leather seating surfaces and 12-way power front seats. Those are model-level differences; we should check the exact listing for its equipment.';
 if (!answer) return null;
 return {success:true,status:'answered',helper_answer:answer,helper_source:'verified_gmc_2026_guidance',helper_sales_note:'Sources checked 2026-12-10: gmc.com/trucks/previous-year/sierra/1500/sle-elevation-slt and /denali. Not proof of individual unit options.'};
}
