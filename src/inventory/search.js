import { cleanInventoryText } from './text.js';

// Ranks cached vehicles against what the caller said. Tolerant of spoken input
// ("rav four", "tacoma t r d off road", "the hybrid one").

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const squash = (s) => norm(s).replace(/\s+/g, '');
const SPOKEN = [[/\brav ?four\b/g, 'rav4'], [/\b(?:four ?runner|4 runner)\b/g, '4runner'], [/\bc ?h ?r\b/g, 'chr'], [/\bb ?z ?4 ?x\b/g, 'bz4x'], [/\bt ?r ?d\b/g, 'trd'], [/\bx ?s ?e\b/g, 'xse'], [/\bx ?l ?e\b/g, 'xle'], [/\bs ?r ?5\b/g, 'sr5'], [/\bg ?r\b/g, 'gr']];
function spoken(s) { let t = norm(s); for (const [re, rep] of SPOKEN) t = t.replace(re, rep); return t; }

function modelMatch(v, want) {
  if (!want) return 0;
  // bZ succeeds bZ4X; Woodland remains a distinct model, never a prefix match.
  const family = s => squash(spoken(s)).replace(/^bz4x$/, 'bz');
  const actualEV = family(v.model), requestedEV = family(want);
  if (['bz', 'bzwoodland'].includes(requestedEV)) return actualEV === requestedEV ? 3 : -1;
  const a = squash(spoken(v.model)), b = squash(spoken(want));
  if (!b) return 0;
  if (a === b) return 3;
  // Distinct Toyota models must not match just because they share a name.
  const actualModel = detectModel(v.model), requestedModel = detectModel(want);
  if (actualModel && requestedModel && actualModel !== requestedModel) return -1;
  if (a.startsWith(b) || b.startsWith(a)) return 2;
  if (a.includes(b) || b.includes(a)) return 1;
  // "corolla cross hybrid" asked, vehicle model "Corolla Cross" with hybrid fuel
  const words = spoken(want).split(' ').filter(Boolean);
  const hay = squash(spoken(`${v.model} ${v.trim} ${v.fuel} ${v.body}`));
  return words.every((w) => hay.includes(squash(w))) ? 1 : -1;
}
function textMatch(field, want) {
  if (!want) return 0;
  const a = squash(spoken(field)), b = squash(spoken(want));
  if (!b) return 0;
  if (!a) return -1;
  return a.includes(b) || b.includes(a) ? 1 : -1;
}

// Dealer feeds commonly use "4dr Car" for a sedan. Explicit hatchback and
// wagon evidence wins over that generic label. A bare model name is ambiguous.
function bodyStyleMatch(vehicle, requested) {
  const body = norm(cleanInventoryText(vehicle.body));
  const model = norm(vehicle.model);
  const wanted = norm(requested);
  const suvAlias = /^(?:suv|sport utility(?: vehicle)?)$/;
  if (suvAlias.test(wanted)) return suvAlias.test(body) ? 1 : -1;
  if (/^(truck|pickup|pickup truck)$/.test(wanted)) return /\b(truck|pickup|crew cab|double cab|regular cab|extended cab|supercrew|supercab)\b/.test(body) ? 1 : -1;
  const sedanAlias = /^(?:sedan|4\s*(?:dr|door) (?:car|sedan)|four door (?:car|sedan))$/;
  if (!sedanAlias.test(wanted)) return textMatch(`${body} ${model}`, wanted);
  if (/\b(?:hatchback|liftback|wagon|coupe|convertible|sport utility|suv|truck)\b/.test(`${body} ${model}`)) return -1;
  return sedanAlias.test(body) ? 1 : -1;
}

// Known model names, longest first so "Corolla Cross" wins over "Corolla".
const MODELS = ['sierra 3500hd', 'sierra 2500hd', 'sierra 1500', 'sierra ev', 'hummer ev suv', 'hummer ev pickup', 'hummer ev', 'yukon xl', 'encore gx', 'envista', 'envision', 'enclave', 'encore', 'terrain', 'acadia', 'yukon', 'canyon', 'grand highlander', 'corolla cross hybrid', 'corolla hatchback', 'corolla hybrid', 'corolla cross', 'land cruiser', 'rav4 prime', 'prius prime', 'gr corolla', 'gr supra', 'highlander', 'sequoia', 'tacoma', 'tundra', '4runner', 'corolla', 'camry', 'sienna', 'prius', 'crown', 'bz woodland', 'bz4x', 'bz', 'rav4', 'gr86', 'supra', 'venza', 'mirai', 'chr', 'avalon', 'yaris'];
export function detectModel(text) {
  const t = ' ' + spoken(text) + ' ';
  for (const m of MODELS) { const re = new RegExp('\\b' + m.replace(/ /g, ' ?') + 's?\\b'); if (re.test(t)) return m; }
  return '';
}

// Collect non-overlapping model names in caller order. Long names claim their
// span first, so Corolla Cross does not also become a Corolla interest.
export function detectModels(text) {
  let remaining = spoken(text);
  const hits = [];
  for (const model of MODELS) {
    const re = new RegExp('\\b' + model.replace(/ /g, ' ?') + 's?\\b', 'g');
    remaining = remaining.replace(re, (match, index) => {
      hits.push({ model, index });
      return ' '.repeat(match.length);
    });
  }
  return [...new Set(hits.sort((a, b) => a.index - b.index).map(h => h.model))];
}

export function requestedModels(q) {
  // Explicit fields take precedence over narrative history, which can contain
  // a model the caller has already rejected or replaced.
  const explicit = q.models?.length ? q.models : q.model ? [q.model] : [];
  if (!explicit.length) return detectModels(q.vehicle_interest_text || '');
  return [...new Set(explicit.flatMap(value => {
    const parts = value.split(/[,;/&]|\b(?:and|or)\b/i).map(s => s.trim()).filter(Boolean);
    return parts.flatMap(part => {
      const known = detectModels(part);
      if (known.length > 1) return known;
      if (known.length === 1 && new RegExp('^' + known[0].replace(/ /g, ' ?') + 's?$').test(spoken(part))) return known;
      return [spoken(part)];
    });
  }))];
}

const clean = (x) => String(x || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
export function stockMatches(v, stock) {
  const want = clean(stock);
  if (want.length < 4) return false;
  const pool = [v.stock, ...(v.stock_alts || []), ...(v.ids || [])].map(clean).filter(Boolean);
  if (pool.includes(want)) return true;
  // Callers often read the last 6-8 characters of the VIN as the "stock number".
  return want.length >= 6 && want.length <= 8 && clean(v.vin).endsWith(want);
}
export function findByStockOrVin(vehicles, { stock, vin }) {
  if (vin && clean(vin).length === 17) { const hit = vehicles.find((v) => v.vin === clean(vin)); if (hit) return hit; }
  if (stock) return vehicles.find((v) => stockMatches(v, stock)) || null;
  return null;
}

// Unknown/both conditions must never silently select the used-only branch.
export function normalizeCondition(value) {
  const t = norm(value);
  if (t === 'new') return 'new';
  if (/^(certified|cpo|certified pre owned)$/.test(t)) return 'certified';
  if (/^(used|pre owned|preowned)$/.test(t)) return 'used';
  return ''; // either, both, undecided, empty and legacy "new and used"
}

export function searchVehicles(vehicles, q) {
  const wantCond = normalizeCondition(q.condition);
  const wantHybrid = /hybrid|plug|phev|electric|ev\b/.test(norm(q.fuel_type || ''));
  const scored = [];
  for (const v of vehicles) {
    let score = 0;
    const notes = [];
    if (wantCond) {
      const ok = wantCond === 'new' ? v.condition === 'new' : wantCond === 'certified' ? v.condition === 'certified' : v.condition !== 'new';
      if (!ok) continue;
    }
    if (q.stock && stockMatches(v, q.stock)) score += 100;
    if (q.vin && v.vin === String(q.vin).toUpperCase()) score += 100;
    if (q.make) { const m = textMatch(v.make, q.make); if (m < 0) continue; score += m * 2; }
    if (q.model) { const m = modelMatch(v, q.model); if (m < 0) continue; score += m * 10; }
    if (q.min_year && (!v.year || v.year < q.min_year)) continue;
    if (q.max_year && (!v.year || v.year > q.max_year)) continue;
    if (q.year) { const y = Number(q.year); if (v.year === y) score += 6; else if (Math.abs(v.year - y) <= 1) { score += 1; notes.push('year_near'); } else continue; }
    if (q.trim) { const a = squash(spoken(v.trim)), b = squash(spoken(q.trim)); const m = a && b && (a === b || a.startsWith(b) || (b.length >= 6 && b.startsWith(a) && a.length >= 4)) ? 1 : -1; if (m > 0) score += 8; else notes.push('trim_miss'); }
    if (/^(electric|ev|fully electric|battery electric|bev)$/.test(norm(q.fuel_type))) {
      const hay = norm(`${v.fuel} ${v.model} ${v.engine}`);
      if (!/electric|\bbev\b|\bbz(?:4x)?\b/.test(hay) || /hybrid|plug|phev/.test(hay)) continue;
    }
    const fuel = norm(`${v.fuel} ${v.engine}`);
    if (/^(gas|gasoline|petrol|regular gas)$/.test(norm(q.fuel_type)) && (!/gas|petrol/.test(fuel) || /diesel|hybrid|electric/.test(fuel))) continue;
    if (/^(diesel|diesel fuel)$/.test(norm(q.fuel_type)) && !/diesel/.test(fuel)) continue;
    if (q.upholstery && !upholsteryMatches(v.interior_color, q.upholstery)) continue;
    if (q.interior_color && !textMatch(v.interior_color, q.interior_color)) continue;
    if (q.interior_color && textMatch(v.interior_color, q.interior_color) < 0) continue;
    if (q.fuel_type) { const hay = norm(`${v.fuel} ${v.model} ${v.trim} ${v.engine}`); const isHybrid = /hybrid|plug|phev|electric|\bev\b|i force max/.test(hay); if (wantHybrid ? isHybrid : true) score += wantHybrid ? 6 : 0; else notes.push('fuel_miss'); }
    if (q.body_style) { const m = bodyStyleMatch(v, q.body_style); if (m > 0) score += 3; else if (m < 0) { if (q.strict_preferences) continue; notes.push('body_miss'); } }
    if (q.color) { const m = (q.colorOptions || [q.color]).some(color => colorMatches(v.exterior_color, color, v.make)) ? 1 : -1; if (m > 0) score += 4; else { if (q.strict_preferences) continue; notes.push('color_miss'); } }
    if (q.max_price && !v.price) continue; // Unknown selling price cannot establish a budget match.
    if (q.max_price && v.price) { if (q.under_price ? v.price < Number(q.max_price) : v.price <= Number(q.max_price)) score += 3; else if (!q.hard_limits && v.price <= Number(q.max_price) * 1.08) { score -= 2; notes.push('slightly_over_budget'); } else continue; }
    const mileageLimit = q.max_mileage || (v.condition !== 'new' && q.max_used_mileage);
    const strictMileage = q.max_mileage ? q.under_mileage : q.under_used_mileage;
    if (mileageLimit && (v.mileage == null || v.mileage > Number(mileageLimit) || (strictMileage && v.mileage === Number(mileageLimit)))) continue;
    if (v.in_transit) score -= 1;
    scored.push({ v, score, notes });
  }
  scored.sort((a, b) => b.score - a.score || (a.v.price || 1e9) - (b.v.price || 1e9));
  // Exact-ish matches (no soft misses) rank above ones that missed a soft preference.
  const clean = scored.filter((s) => !s.notes.length);
  const ordered = clean.length ? clean : scored;
  return { matches: ordered.map((s) => s.v), notes: ordered.slice(0, 3).map((s) => s.notes), relaxed: !clean.length && scored.length > 0, exact_count: clean.length };
}

export function upholsteryMatches(description, requested) {
 const text = norm(description), want = norm(requested);
 if (!text) return false;
 if (/leather/.test(want) && !/synthetic|faux|leatherette/.test(want))
   return /leather/.test(text) && !/leatherette|synthetic|faux|softex|cloth|fabric/.test(text);
 if (/cloth|fabric/.test(want)) return /cloth|fabric/.test(text);
 if (/synthetic|faux|leatherette|softex/.test(want)) return /synthetic|faux|leatherette|softex/.test(text);
 return textMatch(text, want) > 0;
}

// Match generic caller colors to verified Toyota marketing names; exact color
// requests still require the actual named color rather than the whole family.
export function colorMatches(actual, requested, make = '') {
  const a = norm(cleanInventoryText(actual)), b = norm(requested);
  if (!a || !b) return false;
  if (a === b || a.includes(b)) return true;
  const toyota = {
    white: ['ice cap', 'wind chill pearl', 'super white', 'blizzard pearl'],
    black: ['inked', 'midnight black metallic', 'jet black', 'black sand pearl', 'celestial black', 'attitude black'],
  };
  return norm(make) === 'toyota' && (toyota[b] || []).includes(a);
}

// Facets that help the agent refine ("we have it in XLE and Limited").
export function facets(vehicles) {
  const count = (key, fn) => { const m = new Map(); for (const v of vehicles) { const k = fn(v); if (k) m.set(k, (m.get(k) || 0) + 1); } return [...m.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} (${n})`); };
  const prices = vehicles.map((v) => v.price).filter(Boolean);
  return {
    trims: count('trim', (v) => v.trim).slice(0, 8),
    colors: count('color', (v) => cleanInventoryText(v.exterior_color)).slice(0, 8),
    years: count('year', (v) => String(v.year)),
    price_low: prices.length ? Math.min(...prices) : null,
    price_high: prices.length ? Math.max(...prices) : null,
  };
}
