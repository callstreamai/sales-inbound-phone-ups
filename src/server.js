import { incentives } from './inventory/incentives.js';
import { exactListingSeatMaterial, unitMaterialAnswer, unitKnownAnswer, classicTruckAnswer } from './inventory/vehicleAnswer.js';
import { currentLeaseOffers, speakLeaseOffers, startLeaseOffersRefresh, withinMonthlyLeaseBudget } from './inventory/specials.js';
import { cleanInventoryText } from './inventory/text.js';
import express from 'express';
import helmet from 'helmet';
import morgan from 'morgan';
import { z } from 'zod';
import { findDealer, allDealers, salesStatus } from './dealers.js';
import { getSnapshot, refreshDealer, refreshAll, startScheduler, cacheSummary, loadSeed, knownSources } from './inventory/cache.js';
import { colorMatches, searchVehicles, facets, requestedModels, findByStockOrVin, normalizeCondition } from './inventory/search.js';
import { spokenVehicle, spokenResults, spokenPrice, spokenDetails } from './inventory/spoken.js';
import { vinStillListed } from './inventory/liveCheck.js';
import { buildAdf, classicAdf } from './lead/adf.js';
import { sendAdfEmail } from './lead/resend.js';

const PORT = process.env.PORT || 10000;
const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || '';
const LEAD_MODE = (process.env.LEAD_MODE || 'safe').toLowerCase(); // safe | live
// Only the inbound Classic BDC line may opt in. Older pathways and chats stay isolated.
const classicId = 'classic-buick-gmc-arlington';
const classicRecipient = process.env.CLASSIC_BDC_ADF_TO?.trim();
function leadMode(dealer, body) {
  if (dealer.dealer_id === classicId) {
    const enabled = ['leads@classicarlingtonbg.com', 'vince@alphadriveai.com'].includes(classicRecipient);
    const inbound = body?.bdc_direction === 'inbound' && phoneDigits(body.bdc_line) === '4109704135';
    return enabled && (!body || inbound) ? 'live' : 'safe';
  }
  return LEAD_MODE === 'live' && dealer.lead_mode !== 'safe' ? 'live' : 'safe';
}
const SAFE_LEAD_EMAIL = process.env.SAFE_LEAD_EMAIL || '';
const LEAD_ARCHIVE_BCC = process.env.LEAD_ARCHIVE_BCC || '';
const SERVICE = 'sales-inbound-phone-ups';


const app = express();
app.use(helmet());
app.use(express.json({ limit: '1mb' }));
app.use(morgan('tiny'));

function requireAuth(req, res, next) {
  if (!WEBHOOK_SECRET) return next();
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : req.headers['x-webhook-secret'];
  if (token === WEBHOOK_SECRET) return next();
  return res.status(401).json({ success: false, status: 'unauthorized' });
}

// Bland sends null, "null", "none", or "Unknown" for anything the caller didn't give.
const EMPTY = /^(null|undefined|none|unknown|n\/a|na|no|not provided|)$/i;
const clean = (v) => (v == null ? '' : EMPTY.test(String(v).trim()) ? '' : String(v).trim());
const optStr = z.any().transform(clean);
const optNum = z.any().transform((v) => { const s = clean(v).replace(/[^0-9.]/g, ''); return s ? Number(s) : null; });
const optBool = z.any().transform((v) => (typeof v === 'boolean' ? v : /^(true|yes|y|1)$/i.test(clean(v))));

const COROLLA_VARIANTS = new Set(['corolla', 'corolla hybrid', 'corolla hatchback', 'corolla cross', 'corolla cross hybrid', 'gr corolla']);

function selectedCorollaVariant(value) {
  const model = clean(value).toLowerCase();
  return COROLLA_VARIANTS.has(model) ? model : '';
}

const DealerRef = { dealer_id: optStr, to: optStr, call_id: optStr };
const SearchSchema = z.object({
  ...DealerRef,
  requested_model: optStr, price_comparison: optBool,
  models: z.array(z.string().trim().min(1).max(100)).max(8).nullish().transform(v => v || []),
  condition: optStr, year: optNum, min_year: optNum, max_year: optNum, exact_identifier_only: optBool, make: optStr, model: optStr, trim: optStr, fuel_type: optStr,
  hard_limits: optBool, under_price: optBool, under_mileage: optBool, under_used_mileage: optBool,
  body_style: optStr, color: optStr, upholstery: optStr, interior_color: optStr, max_price: optNum, max_mileage: optNum, max_used_mileage: optNum, stock: optStr, vin: optStr, vehicle_interest_text: optStr,
});
const VehicleSchema = z.object({ ...DealerRef, stock: optStr, vin: optStr });
const LeadSchema = z.object({
  ...DealerRef,
  customer_name: optStr, customer_phone: optStr, customer_email: optStr, from: optStr,
  vehicle_vin: optStr, vehicle_stock: optStr, vehicle_year: optNum, vehicle_make: optStr, vehicle_model: optStr,
  vehicle_trim: optStr, vehicle_condition: optStr, vehicle_color: optStr, vehicle_price: optNum,
  vehicle_interest_text: optStr,
  has_trade: optBool, trade_year: optNum, trade_make: optStr, trade_model: optStr, trade_description: optStr,
  callback_only: optBool, callback_phone_evidence: optStr,
  timeframe: optStr, comments: optStr, consent_recorded: optBool,
  caller_stock: optStr, caller_price_quoted: optStr,
});

function resolveDealer(req, res) {
  const d = findDealer({ dealer_id: clean(req.body?.dealer_id || req.query?.dealer_id), to: clean(req.body?.to || req.query?.to) });
  if (!d) { res.status(404).json({ success: false, status: 'dealer_not_found', message: 'No dealer matches dealer_id or the dialed number.' }); return null; }
  return d;
}

const flatVehicle = (v, prefix) => (v ? {
  [`${prefix}_vin`]: v.vin, [`${prefix}_stock`]: v.stock, [`${prefix}_year`]: String(v.year), [`${prefix}_make`]: v.make,
  [`${prefix}_model`]: v.model, [`${prefix}_trim`]: v.trim, [`${prefix}_condition`]: v.condition, [`${prefix}_color`]: cleanInventoryText(v.exterior_color),
  [`${prefix}_mileage`]: v.mileage != null ? String(v.mileage) : '', [`${prefix}_price`]: v.price ? String(v.price) : '',
  [`${prefix}_msrp`]: v.msrp ? String(v.msrp) : '',
  [`${prefix}_price_spoken`]: v.price ? spokenPrice(v.price) : '', [`${prefix}_price_type`]: v.price_type || '',
  [`${prefix}_in_transit`]: String(Boolean(v.in_transit)), [`${prefix}_in_production`]: String(Boolean(v.in_production)), [`${prefix}_url`]: v.url, [`${prefix}_spoken`]: spokenVehicle(v),
  [`${prefix}_interior`]: v.interior_color || '', [`${prefix}_drivetrain`]: v.drivetrain || '', [`${prefix}_engine`]: v.engine || '',
  [`${prefix}_transmission`]: v.transmission || '', [`${prefix}_fuel`]: v.fuel || '', [`${prefix}_body`]: v.body || '',
  [`${prefix}_features`]: (v.features || []).slice(0, 12).join(', '), [`${prefix}_details_spoken`]: spokenDetails(v),
} : Object.fromEntries(['vin','stock','year','make','model','trim','condition','color','mileage','price','msrp','price_spoken','price_type','in_transit','in_production','url','spoken','interior','drivetrain','engine','transmission','fuel','body','features','details_spoken'].map(field => [`${prefix}_${field}`, ''])));

app.get('/', (_req, res) => res.json({ service: SERVICE, ok: true }));
app.get('/health', (_req, res) => res.json({
  classic_adf_destination: classicRecipient === 'leads@classicarlingtonbg.com' ? 'dealer' : classicRecipient === 'vince@alphadriveai.com' ? 'review' : 'safe',
  ok: true, service: SERVICE, lead_mode: LEAD_MODE, resendConfigured: Boolean(process.env.RESEND_API_KEY && process.env.LEAD_FROM_EMAIL),
  browserlessConfigured: Boolean(process.env.BROWSERLESS_API_KEY), dealers: allDealers().map((d) => d.dealer_id), dealer_lead_modes: Object.fromEntries(allDealers().map(d => [d.dealer_id, leadMode(d)])), inventory: cacheSummary(),
}));

// Called at the top of the call: who is this dealer, is sales open, is inventory loaded.
app.post('/call/start', requireAuth, (req, res) => {
  const dealer = resolveDealer(req, res); if (!dealer) return;
  const snap = getSnapshot(dealer.dealer_id);
  const counts = { new: 0, used: 0 };
  for (const v of snap.vehicles) counts[v.condition === 'new' ? 'new' : 'used']++;
  res.json({
    success: true, lead_mode: leadMode(dealer, req.body || {}), dealer_id: dealer.dealer_id, dealer_name: dealer.name, caller_ani_last4: callerAni(req.body?.from).slice(-4), brand: dealer.brand || '', dealer_address: dealer.address || '',
    sales_transfer_number: dealer.sales_transfer_number || dealer.sales_phone || '', service_phone: dealer.service_phone || '', parts_phone: dealer.parts_phone || '',
    ...salesStatus(dealer), inventory_ready: snap.vehicles.length > 0, new_count: counts.new, used_count: counts.used, inventory_as_of: snap.refreshed_at || '',
  });
});

// The dealer's published lease terms are separate from cached vehicle prices.
app.post('/inventory/incentives', requireAuth, async (req, res) => {
  const dealer = resolveDealer(req, res); if (!dealer) return;
  try {
    res.json(await incentives(dealer, clean(req.body?.model), clean(req.body?.year)));
  } catch {
    res.json({status:'unavailable', programs:[], incentive_facts:'', source_url:''});
  }
});

app.post('/inventory/specials', requireAuth, (req, res) => {
  const dealer = resolveDealer(req, res); if (!dealer) return;
  if (!['balise-toyota-warwick', 'classic-buick-gmc-arlington'].includes(dealer.dealer_id) || clean(req.body?.kind) !== 'lease') {
    return res.json({ status: 'no_verified_terms', offer_spoken: '' });
  }
  const variant = selectedCorollaVariant(req.body?.corolla_variant);
  if (!variant && !clean(req.body?.stock) && optBool.parse(req.body?.corolla_variant_needed)) {
    return res.json({ status: 'clarify_corolla', offer_spoken: '' });
  }
  const query = { model: variant || clean(req.body?.requested_model ?? req.body?.model).slice(0, 100), stock: clean(req.body?.stock).slice(0, 20),
    exactModel: optBool.parse(req.body?.exact_model) };
  const monthlyMax = optNum.parse(req.body?.max_monthly);
  const exclusive = optBool.parse(req.body?.under_monthly);
  const current = currentLeaseOffers(dealer, query);
  if (!current) return res.json({ status: 'unavailable', offer_spoken: '' });
  const provenance = { source: 'browserless', offers_fetched_at: current.fetchedAt, offer_source_url: new URL('/newspecials.html', dealer.website).href, offer_requested_model: query.model, offer_model_match_count: current.offers.length };
  if (!current.offers.length) return res.json({ status: 'no_verified_terms', offer_spoken: '', offer_count: 0, offer_max_monthly: monthlyMax, ...provenance });
  const matching = withinMonthlyLeaseBudget(current.offers, monthlyMax, exclusive);
  if (!matching.length) {
    return res.json({ status: 'no_budget_match', offer_spoken: '', offer_count: 0, offer_max_monthly: monthlyMax, ...provenance });
  }
  // Keep ordinary lookup behavior for unrelated models. A Highlander-family or
  // budget-filtered query can present more than one verified match.
  const family = matching.some(offer => offer.model === 'highlander') && matching.some(offer => offer.model === 'grand highlander');
  const selected = (family || monthlyMax) ? matching.slice(0, 3) : matching.slice(0, 1);
  return res.json({ status: 'verified', offer_spoken: speakLeaseOffers(selected), offer_stock: selected[0].stock,
    offer_expires: selected[0].expires, offer_count: matching.length, offer_max_monthly: monthlyMax,
    offer_titles: selected.map(offer => offer.title), ...provenance });
});

// Read-only vehicle helper; deterministic material answers prevent cross-unit inference.
app.post('/vehicle/answer', requireAuth, async (req, res) => {
  const { question, vehicle_facts: facts } = req.body || {};
  if (typeof question !== 'string' || !question.trim() || question.length > 3000 || !facts || typeof facts !== 'object' || !Array.isArray(facts.units) || facts.units.length > 3 || JSON.stringify(facts).length > 16000) {
    return res.status(400).json({ success: false, status: 'invalid_question' });
  }
  const guidance = req.body.dealer_id === 'classic-buick-gmc-arlington' ? classicTruckAnswer(question) : null;
  if (guidance) return res.json(guidance);
  const known = unitKnownAnswer(question, facts);
  if (known) return res.json(known);
  const material = unitMaterialAnswer(question, facts);
  if (material) {
    if (material.needs_exact_listing) {
      const dealer = resolveDealer({ body: { ...req.body, dealer_id: req.body?.dealer_id || 'balise-toyota-warwick' } }, res); if (!dealer) return;
      const record = findByStockOrVin(getSnapshot(dealer.dealer_id).vehicles, { stock: material.needs_exact_listing });
      const verified = await exactListingSeatMaterial(dealer, record);
      delete material.needs_exact_listing;
      if (verified) {
        material.helper_answer = `The dealer's listing for this vehicle specifies ${verified}.`;
        material.helper_source = 'exact_dealer_listing';
      }
    }
    return res.json(material);
  }
  try {
    const result = await fetch('https://alphadrive-sales-helper-staging.onrender.com/assist', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${WEBHOOK_SECRET}` },
      body: JSON.stringify({ question, vehicle_facts: facts }), signal: AbortSignal.timeout(11000),
    });
    if (!result.ok) throw new Error('helper_unavailable');
    const answer = await result.json();
    return res.json({ ...answer, helper_source: 'openai' });
  } catch {
    if (/bz|b z/i.test(question) && /woodland/i.test(question) && /difference|compare|versus|vs/i.test(question)) {
      return res.json({ success: true, status: 'answered', helper_source: 'verified_manufacturer_fallback', helper_answer: 'Both are fully electric. Woodland is a separate, larger, adventure-focused SUV with standard all-wheel drive and more cargo space.', helper_sales_note: 'Answered bZ versus Woodland from verified manufacturer guidance while OpenAI helper unavailable.' });
    }
    return res.json({ success: false, status: 'unavailable', helper_answer: 'Sales can confirm that specific detail for you.', helper_sales_note: '' });
  }
});

app.post('/inventory/search', requireAuth, (req, res) => {
  const dealer = resolveDealer(req, res); if (!dealer) return;
  const q = SearchSchema.parse(req.body || {});
  q.strict_preferences = dealer.dealer_id === 'classic-buick-gmc-arlington';
  q.model = q.requested_model || q.model;
  const variant = selectedCorollaVariant(req.body?.corolla_variant);
  if (!q.stock && !q.vin) {
    if (!variant && optBool.parse(req.body?.corolla_variant_needed)) {
      return res.json({ success: true, found: false, status: 'clarify_corolla', match_count: 0, results_spoken: '' });
    }
    if (variant) q.model = variant;
  }
  const snap = getSnapshot(dealer.dealer_id);
  const staged = q.strict_preferences && req.body?.alternative_colors === true;
  const colors = staged ? [...new Set((q.color || '').split(/[,;|/]|\bor\b/i).map(c=>c.trim()).filter(Boolean))] : [];
  if (colors.length > 1 && !q.stock && !q.vin && !req.body?.interior_options) {
    q.colorOptions = colors;
  }
  q.scopedRange = staged && q.price_comparison;
  if (req.body?.interior_options === true && snap.vehicles.length && q.model) {
    const pool = searchVehicles(snap.vehicles, { ...q, color: '' }).matches.filter(v =>
      (!q.year || Number(v.year) === q.year) && (!q.trim || clean(v.trim).toLowerCase() === q.trim.toLowerCase()));
    const selected = new Set(searchVehicles(pool, q).matches.filter(v => !q.color || colorMatches(v.exterior_color, q.color, v.make)));
    const materials = units => [...new Set(units.map(v => v.interior_color).filter(Boolean))];
    const examples = [...new Set(pool.filter(v => !selected.has(v) && v.interior_color && !materials([...selected]).includes(v.interior_color))
      .map(v => v.interior_color + ' with ' + v.exterior_color + ' exterior'))].slice(0, 2);
    return res.json({ status: 'interior_options', interior_options_spoken:
      (selected.size && materials([...selected]).length ? 'The matching listings show ' + materials([...selected]).join(' or ') + '.' : 'I could not verify an interior for that combination.') +
      (examples.length ? ' With a different exterior, I also see ' + examples.join(', or ') + '.' : '') });
  }
  if (!snap.vehicles.length) {
    return res.json({ success: false, found: false, status: 'inventory_unavailable', match_count: 0, results_spoken: '', message: 'Inventory has not loaded for this dealer.' });
  }
  const models = requestedModels(q);
  if (models.length > 8) return res.status(400).json({ success: false, status: 'bad_request', message: 'At most 8 models may be searched together.' });
  // A caller identifying a specific unit still receives that unit, not a list.
  let payload;
  if (q.exact_identifier_only || q.stock || q.vin || models.length <= 1) {
    payload = searchPayload(snap, { ...q, model: models[0] || '' });
  } else {
    const groups = models.map(model => ({ ...searchPayload(snap, { ...q, model }), model }));
    // Round-robin the existing three slots; all groups remain available below.
    const shortlist = [];
    const seen = new Set();
    for (let i = 1; i <= 3; i++) {
      for (const group of groups) {
        const vin = group[`vehicle_${i}_vin`];
        const key = vin || group[`vehicle_${i}_stock`];
        if (!key || seen.has(key)) continue;
        seen.add(key);
        shortlist.push(Object.fromEntries(Object.entries(group)
          .filter(([k]) => k.startsWith(`vehicle_${i}_`))
          .map(([k, v]) => [k.slice(`vehicle_${i}_`.length), v])));
      }
    }
    const slots = {};
    for (const [i, prefix] of [[0, 'vehicle'], [0, 'vehicle_1'], [1, 'vehicle_2'], [2, 'vehicle_3']]) {
      for (const key of Object.keys(flatVehicle(null, prefix))) {
        slots[key] = shortlist[i]?.[key.slice(prefix.length + 1)] ?? '';
      }
    }
    const sum = key => groups.reduce((n, g) => n + g[key], 0);
    const exact = sum('exact_match_count'), alternatives = sum('alternative_count');
    const summary = groups.map(g => {
      const label = g.vehicle_model || g.model;
      if (!g.found) return `For ${label}, I found no matching listings.`;
      return `For ${label}, I found ${g.match_count} ${g.status === 'match' ? 'matching' : 'alternative'} listings.`;
    }).join(' ');
    payload = {
      ...searchPayload({ ...snap, vehicles: [] }, q), ...slots,
      found: groups.some(g => g.found),
      status: groups.every(g => g.status === 'match') ? 'match' : groups.some(g => g.found) ? 'partial_match' : 'no_match',
      match_count: sum('match_count'), exact_match_count: exact, alternative_count: alternatives,
      model_total: sum('model_total'), multi_model: true, requested_models: models,
      model_results: groups, model_results_json: JSON.stringify(groups),
      results_spoken: summary + (groups.some(g => g.found) ? ' Which model would you like to review first?' : ''),
      no_match_spoken: groups.some(g => g.found) ? '' : summary,
      relaxed_note: groups.filter(g => g.status !== 'match').map(g => `${g.model}: ${g.relaxed_note || g.no_match_spoken}`).join(' '),
      broadened_note: groups.filter(g => g.broadened_note).map(g => `${g.model}: ${g.broadened_note}`).join(' '),
    };
  }
  const priceGroups = payload.model_results?.length ? payload.model_results : [payload];
  payload.price_comparison_spoken = q.price_comparison ? priceGroups.map(g => {
    const label = g.vehicle_model || g.model || q.model || 'that model';
    return g.price_low_spoken ? `For ${label}, current ${q.condition || ''} listed prices run from ${g.price_low_spoken} to ${g.price_high_spoken}.` : `I have no verified current listing prices for ${label}.`;
  }).join(' ') + ' These are advertised inventory prices, not base MSRP or an out-the-door quote.' : '';
  if (q.price_comparison) {payload.results_spoken=payload.price_comparison_spoken;payload.inventory_intro_ready=false;}
  payload.multi_model ??= false;
  payload.requested_models ??= models;
  payload.model_results ??= [];
  payload.model_results_json ??= '[]';
  console.log(JSON.stringify({ event: 'inventory_search', dealer_id: dealer.dealer_id, call_id: q.call_id || null, q: { condition: q.condition, year: q.year, make: q.make, models, trim: q.trim }, matches: payload.match_count, status: payload.status }));
  res.json(payload);
});

const corollaPaintNames = new Map([
  ['Inked', 'black, called Inked'], ['Underground', 'dark gray, called Underground'],
  ['Blueprint', 'blue, called Blueprint'], ['Ruby Flare Pearl', 'red, called Ruby Flare Pearl'],
  ['Ice Cap', 'white, called Ice Cap'], ['Wind Chill Pearl', 'pearl white, called Wind Chill Pearl'],
  ['Classic Silver Metallic', 'silver, called Classic Silver Metallic']
]);

function spokenPaint(value, model) {
  if (!/^corolla\b/i.test(model || '')) return value;
  return value.replace(/^(.+?)(?= \(\d+\)$|$)/, name => corollaPaintNames.get(name) || name);
}

function searchPayload(snap, q) {
  const stockQueried = Boolean(q.stock || q.vin);
  const stockHit = stockQueried ? findByStockOrVin(snap.vehicles, q) : null;
  const exactOnly = q.exact_identifier_only || stockQueried;
  let { matches, relaxed, notes = [] } = exactOnly
    ? { matches: stockHit ? [stockHit] : [], relaxed: false }
    : searchVehicles(snap.vehicles, { ...q, stock: '', vin: '' });
  let broadened = '';
  // Nothing matched: drop the narrowest preferences one at a time so the agent can offer the closest units.
  if (!matches.length && !exactOnly && !q.strict_preferences) {
    const relaxations = [['trim'], ['trim', 'color'], ['trim', 'color', 'year']];
    if (!q.hard_limits) relaxations.push(['trim', 'color', 'year', 'max_price'], ['trim', 'color', 'year', 'max_price', 'condition']);
    for (const drop of relaxations) {
      const q2 = { ...q }; for (const k of drop) q2[k] = k === 'year' || k === 'max_price' ? null : '';
      const r = searchVehicles(snap.vehicles, q2);
      if (r.matches.length) { matches = r.matches; notes = r.notes; relaxed = true; broadened = `Nothing matched exactly; closest units shown after ignoring ${drop.join(', ')}.`; break; }
    }
  }
  // When shopping either condition, show a representative from each group.
  const representatives = !stockHit && !normalizeCondition(q.condition)
    ? [matches.find(v => v.condition === 'new'), matches.find(v => v.condition !== 'new')].filter(Boolean) : [];
  const top = [...new Set([...representatives, ...matches])].slice(0, 3);
  const newMatches = matches.filter(v => v.condition === 'new');
  const usedMatches = matches.filter(v => v.condition !== 'new');
  const groupSummary = (label, vehicles) => {
    const priced = vehicles.filter(v => v.price && (label === 'New' || v.price_type !== 'msrp'));
    const prices = priced.map(v => v.price);
    return `${label}: ${vehicles.length} matching listing${vehicles.length === 1 ? '' : 's'}${prices.length ? `, listed prices from ${spokenPrice(Math.min(...prices))} to ${spokenPrice(Math.max(...prices))}` : ', no verified listed prices'}${priced.some(v => v.price_type === 'msrp') ? ' (new MSRP where indicated)' : ''}.`;
  };
  const comparison = !stockHit && !normalizeCondition(q.condition) && !relaxed
    ? `${groupSummary('New', newMatches)} ${groupSummary('Used', usedMatches)} These are listings, including any in-transit or in-production units, not confirmed on-lot availability.` : '';
  const modelPool = q.model ? searchVehicles(snap.vehicles, { condition: q.condition, make: q.make, model: q.model }).matches : matches;
  const f = facets(q.scopedRange ? matches : modelPool);
  const colorSummary = q.colorOptions && matches.length ? facets(matches).colors.join(', ') : '';
  const first = top[0];
  let opening = '';
  if (first && !relaxed && normalizeCondition(q.condition) !== 'either' && clean(q.condition) !== 'either') {
    const label = [first.year, first.make, first.model, first.trim].filter(Boolean).join(' ');
    const color = first.exterior_color ? ' in ' + spokenPaint(cleanInventoryText(first.exterior_color), first.model) : '';
    const timing = first.in_production ? ' It is still in production.' : first.in_transit ? ' It is in transit to the dealership.' : '';
    opening = (stockHit ? "I found that stock number. It's a " : "One match is a ") + label + color + '.' + timing + ' Would you like any details?';
  }
  if (colorSummary && !relaxed) {
    opening = 'I see ' + matches.length + ' matching listings: ' + colorSummary + '. Would you like details on one of those colors?';
  }
  return {
    stock_queried: stockQueried, stock_found: Boolean(stockHit), stock_spoken: q.stock ? q.stock.toUpperCase().replace(/[^A-Z0-9]/g, '').split('').join(' ') : '',
    success: true, found: matches.length > 0, status: matches.length ? (relaxed ? 'partial_match' : 'match') : 'no_match', match_count: matches.length, exact_match_count: relaxed ? 0 : matches.length, alternative_count: relaxed ? matches.length : 0, broadened_note: broadened,
    condition_comparison_spoken: comparison, new_match_count: newMatches.length, used_match_count: usedMatches.length,
    color_callback_eligible: q.condition === 'new' && Boolean(q.color) && relaxed && !broadened && notes.some(n => n.length === 1 && n[0] === 'color_miss'),
    inventory_opening: opening, inventory_intro_ready: Boolean(opening), model_total: modelPool.length, results_spoken: spokenResults(top, matches.length, q, { relaxed }),
    no_match_spoken: matches.length ? '' : (q.strict_preferences && (q.upholstery || q.interior_color) ? `I found no confirmed match for all your requirements, including ${[q.upholstery ? q.upholstery + ' seating' : '', q.interior_color ? q.interior_color + ' interior' : ''].filter(Boolean).join(' and ')}. I have not relaxed your color, budget or seating requirement. Would you like to change one requirement?` : modelPool.length ? `I don't see one matching everything you asked for, but I do have ${modelPool.length} ${[q.make, q.model].filter(Boolean).join(' ')} listings.` : `I'm not seeing that in stock right now.`),
    relaxed_note: broadened || (relaxed ? `These are alternatives, not exact matches. Unmet requirements: ${[...new Set(notes.flat())].map(n => ({ color_miss: 'exterior color', year_near: 'model year', trim_miss: 'trim', fuel_miss: 'fuel type', body_miss: 'body style', slightly_over_budget: 'budget' }[n] || n)).join(', ')}.` : ''),
    available_trims: f.trims.join(', '), available_colors: colorSummary || f.colors.map(color => spokenPaint(color, q.model)).join(', '), available_years: f.years.join(', '),
    price_low_spoken: f.price_low ? spokenPrice(f.price_low) : '', price_high_spoken: f.price_high ? spokenPrice(f.price_high) : '',
    inventory_as_of: snap.refreshed_at, ...flatVehicle(top[0], 'vehicle'), ...flatVehicle(top[0], 'vehicle_1'), ...flatVehicle(top[1], 'vehicle_2'), ...flatVehicle(top[2], 'vehicle_3'),
  };
}


// One specific unit, checked live against the dealer site.
app.post('/inventory/vehicle', requireAuth, async (req, res) => {
  const dealer = resolveDealer(req, res); if (!dealer) return;
  const q = VehicleSchema.parse(req.body || {});
  const snap = getSnapshot(dealer.dealer_id);
  const v = snap.vehicles.find((x) => (q.vin && x.vin === q.vin.toUpperCase()) || (q.stock && x.stock.toLowerCase() === q.stock.toLowerCase()));
  if (!v) return res.json({ success: true, found: false, status: 'not_in_cache', still_listed: 'unknown' });
  const live = await vinStillListed(dealer, v.vin);
  res.json({ success: true, found: true, status: live.checked ? (live.listed ? 'listed' : 'not_listed') : 'cache_only', still_listed: live.checked ? String(live.listed) : 'unknown', ...flatVehicle(v, 'vehicle') });
});

const phoneWords = { zero: '0', oh: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9' };
function phoneDigits(value) {
  const parts = String(value || '').toLowerCase().match(/\d+|\b(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)\b/g) || [];
  return parts.map(part => phoneWords[part] ?? part).join('').replace(/^1(?=\d{10}$)/, '');
}

function callerAni(value) {
  if (typeof value !== 'string' || !/^[+\d\s().-]+$/.test(value)) return '';
  const number = phoneDigits(value);
  return number.length === 10 ? number : '';
}

app.post('/lead/callback-contact', requireAuth, async (req, res) => {
  const number = callerAni(req.body?.from);
  const reply = clean(req.body?.confirmation);
  const affirmative = /^(?:(?:uh|um|oh)[,.]?\s+)*(?:yes\b|yeah\b|yep\b|sure\b|correct\b|okay\b|ok\b|that(?:’|')s (?:fine|right|correct|the best number)\b|(?:you can )?(?:use|call) (?:that|this|me at that) number\b)/i.test(reply);
  if (!number || !affirmative || /\b(?:no|not|don.t|different|wrong|instead|another|but|except|actually|rather)\b/i.test(reply) || /\d{3}/.test(reply)) {
    return res.json({ status: 'callback_ani_unverified', validated_callback_phone: '' });
  }
  return res.json({ status: 'callback_ani_verified', validated_callback_phone: number });
});

const sentLeads = new Map(); // call_id -> response (idempotency for webhook retries)

app.post('/lead/submit', requireAuth, async (req, res) => {
  const dealer = resolveDealer(req, res); if (!dealer) return;
  const b = LeadSchema.parse(req.body || {});
  if (b.callback_only) {
    const provided = phoneDigits(b.callback_phone_evidence);
    if (!b.customer_name || provided.length !== 10 || provided !== phoneDigits(b.customer_phone)) {
      return res.json({ success: false, lead_sent: false, status: 'callback_phone_unverified' });
    }
  }
  const classicVisit = dealer.dealer_id === 'classic-buick-gmc-arlington' && req.body.classic_visit === true;
  if (classicVisit) {
    const slot = String(req.body.visit_slot || '').trim();
    const match = /^(\d{4}-\d\d-\d\d) ([01]\d|2[0-3]):([0-5]\d)$/.exec(slot);
    const date = match && new Date(match[1] + 'T12:00:00Z');
    const minutes = match && Number(match[2])*60 + Number(match[3]);
    const local = new Intl.DateTimeFormat('sv-SE', {timeZone:'America/Chicago',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date());
    if (!date || !Number.isFinite(date.getTime()) || date.toISOString().slice(0,10)!==match[1] ||
        !date.getUTCDay() || minutes<510 || minutes>=1140 || slot<=local ||
        !b.customer_name || phoneDigits(b.customer_phone || b.from).length!==10 || !b.call_id || !b.call_id.endsWith('-visit') ||
        req.body.visit_approved !== 'yes' || !b.vehicle_interest_text) {
      return res.json({success:false,lead_sent:false,status:'invalid_visit'});
    }
    b.comments = 'SALES APPOINTMENT / TEST DRIVE | ' + slot + ' Central | ' + b.vehicle_interest_text + '\n' + (b.comments || '');
  }
  const leadKey = b.call_id ? `${dealer.dealer_id}:${b.call_id}` : '';
  if (leadKey && sentLeads.has(leadKey)) return res.json({ ...sentLeads.get(leadKey), duplicate: true });
  const phone = b.customer_phone || b.from;
  const status = salesStatus(dealer);
  // Prefer the cached record for the chosen unit so the ADF carries the exact VIN/stock/price.
  const snap = getSnapshot(dealer.dealer_id);
  const cached = findByStockOrVin(snap.vehicles, { vin: b.vehicle_vin, stock: b.vehicle_stock }) || (b.caller_stock ? findByStockOrVin(snap.vehicles, { stock: b.caller_stock }) : null);
  const vehicle = cached || (b.vehicle_model ? { vin: b.vehicle_vin, stock: b.vehicle_stock, year: b.vehicle_year, make: b.vehicle_make || (dealer.dealer_id === 'classic-buick-gmc-arlington' ? '' : dealer.brand), model: b.vehicle_model, trim: b.vehicle_trim, condition: /new/i.test(b.vehicle_condition) ? 'new' : b.vehicle_condition ? 'used' : '', exterior_color: b.vehicle_color, price: b.vehicle_price, price_type: 'listed' } : null);
  const commentParts = [b.comments,
    b.caller_stock ? `Caller asked about stock number ${b.caller_stock.toUpperCase()}${cached ? '' : ' (not matched to the website inventory snapshot; please confirm)'}.` : '',
    b.caller_price_quoted ? `Caller referenced a price of ${b.caller_price_quoted} from the website.` : '', b.vehicle_interest_text && !cached ? `Vehicle of interest (caller's words): ${b.vehicle_interest_text}` : '', b.consent_recorded ? 'Caller consented to call recording.' : ''].filter(Boolean).join('\n');
  const tradeKnown = dealer.dealer_id !== 'classic-buick-gmc-arlington' || /^(true|false|yes|no|1|0)$/i.test(String(req.body?.has_trade));
  const xml = dealer.dealer_id === classicId
    ? classicAdf(dealer, b, req.body, cached, snap.vehicles)
    : buildAdf({ dealer, customer: { name: b.customer_name, phone, email: b.customer_email }, vehicle, comments: commentParts, trade: { known: tradeKnown, has_trade: b.has_trade, year: b.trade_year, make: b.trade_make, model: b.trade_model, description: b.trade_description }, timeframe: b.timeframe, call_id: b.call_id });

  const vehicleLabel = vehicle ? [vehicle.year, vehicle.make, vehicle.model, vehicle.trim].filter(Boolean).join(' ') : 'general sales inquiry';
  const summaryBase = `Caller ${b.customer_name || 'unknown name'}, phone ${phone || 'unknown'}${b.customer_email ? ', email ' + b.customer_email : ''}. Interested in ${vehicleLabel}${vehicle?.stock ? ', stock ' + vehicle.stock : ''}${vehicle?.condition ? ' (' + vehicle.condition + ')' : ''}. ${b.has_trade ? 'Has a trade-in' + ([b.trade_year, b.trade_make, b.trade_model].filter(Boolean).length ? ': ' + [b.trade_year, b.trade_make, b.trade_model].filter(Boolean).join(' ') : '') + '.' : tradeKnown ? 'No trade-in.' : 'Trade-in not discussed.'}${b.timeframe ? ' Timeframe: ' + b.timeframe + '.' : ''}`;

  const mode = leadMode(dealer, req.body || {});
  const to = mode === 'safe' ? (classicVisit ? 'alisha@alphadriveai.com' : SAFE_LEAD_EMAIL)
    : dealer.dealer_id === classicId ? classicRecipient : dealer.adf_email;
  let result;
  if (!to) {
    result = { ok: false, status: mode === 'safe' ? 'safe_mode_no_test_inbox' : 'dealer_adf_email_missing', error: mode === 'safe' ? 'SAFE_LEAD_EMAIL is not set' : `No adf_email configured for ${dealer.dealer_id}` };
  } else {
    result = await sendAdfEmail({ to, subject: `ADF Lead: ${vehicleLabel} - ${b.customer_name || 'Phone up'}${mode === 'safe' ? ' [TEST]' : ''}`, text: xml, bcc: mode === 'live' && dealer.dealer_id !== classicId ? LEAD_ARCHIVE_BCC || undefined : undefined, idempotencyKey: leadKey ? `${mode}:${leadKey}` : undefined, tags: [{ name: 'dealer', value: dealer.dealer_id.replace(/[^a-z0-9_-]/gi, '_') }, { name: 'mode', value: mode }] });
  }
  const response = {
    success: result.ok, lead_sent: result.ok, status: result.ok ? (mode === 'safe' ? 'sent_test_inbox' : 'sent') : result.status, lead_mode: mode, lead_id: result.id || '',
    message: result.ok ? (mode === 'safe' ? 'Test lead delivered to the test inbox.' : 'Lead accepted for delivery to the dealer CRM.') : (result.error || 'Lead was not sent.'),
    transfer_summary: `${summaryBase} ${result.ok ? (mode === 'safe' ? 'A test lead was accepted by the test inbox delivery service.' : 'An ADF lead was accepted for CRM email delivery.') : 'Lead delivery failed; please capture the details manually.'}`,
    ...status, sales_transfer_number: dealer.sales_transfer_number || dealer.sales_phone || '', vehicle_label: vehicleLabel,
  };
  console.log(JSON.stringify({ event: 'lead_submit', dealer_id: dealer.dealer_id, call_id: b.call_id || null, mode, ok: result.ok, status: response.status, resend_id: result.id || null, error: result.error || null }));
  if (leadKey && result.ok) sentLeads.set(leadKey, response);
  res.json(response);
});

// Operator endpoints.
app.post('/adf/preview', requireAuth, (req, res) => {
  const dealer = resolveDealer(req, res); if (!dealer) return;
  const b = LeadSchema.parse(req.body || {});
  if (dealer.dealer_id === classicId) {
    const { vehicles } = getSnapshot(dealer.dealer_id);
    const unit = findByStockOrVin(vehicles, {vin:b.vehicle_vin, stock:b.vehicle_stock || b.caller_stock});
    return res.type('application/xml').send(classicAdf(dealer, b, req.body, unit, vehicles));
  }
  const xml = buildAdf({ dealer, customer: { name: b.customer_name, phone: b.customer_phone || b.from, email: b.customer_email }, vehicle: b.vehicle_model ? { vin: b.vehicle_vin, stock: b.vehicle_stock, year: b.vehicle_year, make: b.vehicle_make || (dealer.dealer_id === 'classic-buick-gmc-arlington' ? '' : dealer.brand), model: b.vehicle_model, trim: b.vehicle_trim, condition: b.vehicle_condition, exterior_color: b.vehicle_color, price: b.vehicle_price, price_type: 'listed' } : null, comments: b.comments, trade: { has_trade: b.has_trade, year: b.trade_year, make: b.trade_make, model: b.trade_model, description: b.trade_description }, timeframe: b.timeframe, call_id: b.call_id });
  res.type('application/xml').send(xml);
});
app.get('/inventory/status', requireAuth, (_req, res) => {
  const out = {};
  for (const d of allDealers()) { const s = getSnapshot(d.dealer_id); out[d.dealer_id] = { count: s.vehicles.length, refreshed_at: s.refreshed_at, error: s.error, direct_sources: knownSources(d.dealer_id) || d.direct_sources || null, diagnostics: s.diagnostics }; }
  res.json(out);
});
app.post('/inventory/refresh', requireAuth, async (req, res) => {
  const dealer = clean(req.body?.dealer_id || req.query?.dealer_id) ? resolveDealer(req, res) : null;
  if (clean(req.body?.dealer_id || req.query?.dealer_id) && !dealer) return;
  if (req.query?.wait === '1') {
    const snap = dealer ? await refreshDealer(dealer) : (await refreshAll(), null);
    return res.json({ ok: true, waited: true, inventory: cacheSummary(), diagnostics: snap?.diagnostics || null, error: snap?.error || null });
  }
  (dealer ? refreshDealer(dealer) : refreshAll()).catch(() => {});
  res.json({ ok: true, started: true });
});
app.get('/inventory/sample', requireAuth, (req, res) => {
  const dealer = resolveDealer(req, res); if (!dealer) return;
  const snap = getSnapshot(dealer.dealer_id);
  res.json({ count: snap.vehicles.length, refreshed_at: snap.refreshed_at, sample: snap.vehicles.slice(0, Number(req.query.n || 5)) });
});
app.post('/inventory/seed', requireAuth, (req, res) => {
  const dealer = resolveDealer(req, res); if (!dealer) return;
  if (!Array.isArray(req.body?.vehicles)) return res.status(400).json({ ok: false, error: 'vehicles array required' });
  loadSeed(dealer.dealer_id, req.body.vehicles);
  res.json({ ok: true, count: req.body.vehicles.length });
});

app.use((err, _req, res, _next) => {
  if (err instanceof z.ZodError) return res.status(400).json({ success: false, status: 'bad_request', issues: err.issues });
  console.error('unhandled', err);
  res.status(500).json({ success: false, status: 'server_error', message: err?.message || String(err) });
});

if (process.env.NODE_ENV !== 'test') {
  app.listen(PORT, () => {
    console.log(JSON.stringify({ event: 'listening', service: SERVICE, port: Number(PORT), lead_mode: LEAD_MODE, dealers: allDealers().map((d) => d.dealer_id) }));
    startScheduler();
    const balise = findDealer({ dealer_id: 'balise-toyota-warwick' });
    if (balise) startLeaseOffersRefresh(balise);
    const classic = findDealer({ dealer_id: 'classic-buick-gmc-arlington' });
    if (classic) startLeaseOffersRefresh(classic);
  });
}
export default app;
