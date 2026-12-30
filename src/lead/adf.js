// ADF 1.0 lead XML. Every CRM the dealers use (VinSolutions, DealerSocket, Elead, Tekion,
// DriveCentric) parses this format from a plain-text email body.

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const tag = (name, value, attrs = '') => (value === '' || value == null ? '' : `<${name}${attrs ? ' ' + attrs : ''}>${esc(value)}</${name}>`);

function splitName(full) {
  const parts = String(full || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return { first: parts[0] || '', last: '' };
  return { first: parts.slice(0, -1).join(' '), last: parts[parts.length - 1] };
}

function adfDate(d = new Date()) {
  // ADF wants ISO 8601 with offset; UTC "Z" is accepted by all major CRMs.
  return d.toISOString().replace(/\.\d{3}Z$/, '+00:00');
}

export function buildAdf({ dealer, customer, vehicle, comments, trade, timeframe, call_id, provider = 'Alpha Drive AI', requestdate = new Date() }) {
  const name = splitName(customer.name);
  const status = vehicle?.condition === 'new' ? 'new' : vehicle?.condition ? 'used' : '';
  const vehicleXml = vehicle && (vehicle.model || vehicle.vin)
    ? `<vehicle interest="buy"${status ? ` status="${status}"` : ''}>` +
      tag('year', vehicle.year) + tag('make', vehicle.make) + tag('model', vehicle.model) + tag('trim', vehicle.trim) +
      tag('vin', vehicle.vin) + tag('stock', vehicle.stock) + tag('bodystyle', vehicle.body) +
      (vehicle.exterior_color ? `<colorcombination>${tag('exteriorcolor', vehicle.exterior_color)}${tag('interiorcolor', vehicle.interior_color)}</colorcombination>` : '') +
      (vehicle.price ? `<price type="${vehicle.price_type === 'msrp' ? 'msrp' : 'quote'}" currency="USD">${esc(vehicle.price)}</price>` : '') +
      (vehicle.mileage ? tag('odometer', Math.round(vehicle.mileage), 'units="miles"') : '') +
      '</vehicle>'
    : '';
  const tradeXml = trade && trade.has_trade && (trade.model || trade.description)
    ? `<vehicle interest="trade-in" status="used">` + tag('year', trade.year) + tag('make', trade.make) + tag('model', trade.model) + tag('comments', trade.description) + '</vehicle>'
    : '';
  const commentLines = [
    comments,
    timeframe ? `Timeframe: ${timeframe}` : '',
    trade?.known === false ? 'Trade-in: not discussed' : trade && trade.has_trade ? `Trade-in: ${[trade.year, trade.make, trade.model].filter(Boolean).join(' ') || trade.description || 'yes'}` : 'Trade-in: no',
    call_id ? `Source: inbound phone call handled by ${provider}. Call ID ${call_id}.` : `Source: inbound phone call handled by ${provider}.`,
  ].filter(Boolean).join('\n');
  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>\n<?adf version="1.0"?>\n<adf><prospect status="new">` +
    tag('requestdate', adfDate(requestdate)) +
    vehicleXml + tradeXml +
    `<customer><contact>` +
    tag('name', name.first, 'part="first"') + tag('name', name.last, 'part="last"') +
    tag('email', customer.email) +
    (customer.phone ? tag('phone', customer.phone, 'type="voice" time="nopreference"') : '') +
    `</contact>` + tag('comments', commentLines) + (timeframe ? tag('timeframe', timeframe) : '') + `</customer>` +
    `<vendor>` + tag('vendorname', dealer.name) + `<contact>` + tag('name', dealer.name, 'part="full"') +
    (dealer.sales_phone ? tag('phone', dealer.sales_phone, 'type="voice"') : '') + `</contact></vendor>` +
    `<provider>` + tag('name', provider, 'part="full"') + tag('service', 'Inbound sales call AI agent') + `</provider>` +
    `</prospect></adf>`;
  return xml;
}

// Classic's BDC sometimes sends only a model and a spoken description.
// Do not pick a VIN from a list of possible vehicles.
function purchaseDetails(b, cached, inventory) {
  if (cached) return cached;
  const text = b.vehicle_interest_text || '';
  const v = { year: b.vehicle_year, make: b.vehicle_make, model: b.vehicle_model,
    trim: b.vehicle_trim, vin: b.vehicle_vin, stock: b.vehicle_stock,
    exterior_color: b.vehicle_color, price: b.vehicle_price };
  const condition = b.vehicle_condition || text;
  if (/\b(used|pre[- ]?owned|certified|cpo)\b/i.test(condition)) v.condition = 'used';
  else if (/^new\b/i.test(condition)) v.condition = 'new';
  if (/\b(and|or|versus|vs)\b|[&/]/i.test(text)) return v;
  const parts = text.replace(/^(?:new|used|pre[- ]?owned|certified)\s+/i, '').match(/^((?:19|20)\d\d)\s+(\S+)\s+(.+)$/);
  const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
  if (parts && (!v.make || same(v.make, parts[2])) && (!v.year || same(v.year, parts[1]))) {
    const rest = parts[3];
    const model = v.model || inventory.filter(u => same(u.make, parts[2]) && u.model)
      .map(u => u.model).sort((a,b) => b.length - a.length)
      .find(m => same(rest, m) || rest.toLowerCase().startsWith(m.toLowerCase() + ' '));
    if (model && (same(rest, model) || rest.toLowerCase().startsWith(model.toLowerCase() + ' '))) {
      v.year = parts[1];
      v.make = parts[2];
      v.model = model;
      const trim = rest.slice(model.length).trim();
      if (!v.trim && /^[\w+.-]+(?: [\w+.-]+){0,4}$/.test(trim) && !/\b(stock|in|with|for|under|at|SUV|truck|sedan)\b/i.test(trim)) v.trim = trim;
    }
  }
  if (!v.condition && v.year && v.make && v.model) {
    const matches = inventory.filter(u => same(u.year,v.year) && same(u.make,v.make) && same(u.model,v.model));
    const kinds = new Set(matches.map(u => u.condition === 'certified' ? 'used' : u.condition));
    if (kinds.size === 1) v.condition = matches[0].condition;
  }
  return v;
}

function classicVehicle(v, interest) {
  const status = ['certified','used'].includes(v.condition) ? 'used' : v.condition === 'new' ? 'new' : '';
  const required = key => tag(key, v[key]) || '<' + key + '/>';
  return '<vehicle interest="' + interest + '"' + (status ? ' status="' + status + '"' : '') + '>' +
    required('year') + required('make') + required('model') + tag('vin',v.vin) + tag('stock',v.stock) +
    tag('trim',v.trim) + tag('bodystyle',v.body) +
    (v.mileage != null && v.mileage !== '' && Number.isFinite(+v.mileage) ? tag('odometer',Math.round(v.mileage),'units="mi"') : '') +
    (v.exterior_color ? '<colorcombination>' + tag('interiorcolor',v.interior_color) + tag('exteriorcolor',v.exterior_color) + '<preference>1</preference></colorcombination>' : '') +
    (v.price ? tag('price', v.price, 'type="' + (v.price_type === 'msrp' ? 'msrp' : 'quote') + '" currency="USD"') : '') +
    tag('comments', v.description) + '</vehicle>';
}

export function classicAdf(dealer, b, raw, cached, inventory) {
  const v = purchaseDetails(b, cached, inventory);
  const name = splitName(b.customer_name);
  const digits = value => String(value || '').replace(/\D/g,'').replace(/^1(?=\d{10}$)/,'');
  const visit = raw.classic_visit === true;
  const known = /^(true|false|yes|no|1|0)$/i.test(String(raw.has_trade));
  const trade = known && b.has_trade;
  const current = b.trade_description || [b.trade_year,b.trade_make,b.trade_model].filter(Boolean).join(' ');
  const vehicle = b.vehicle_interest_text || [v.year,v.make,v.model,v.trim].filter(Boolean).join(' ');
  const notes = [];
  if (visit) {
    const slot = String(raw.visit_slot || '').trim();
    const parts = /^(\d{4}-\d\d-\d\d) (\d\d):(\d\d)$/.exec(slot);
    const kind = /visit status tentative\b/i.test(b.comments) ? 'Tentative' : 'Confirmed';
    notes.push('SALES APPOINTMENT / TEST DRIVE', 'Status: ' + kind);
    if (parts) {
      const date = new Date(parts[1]+'T12:00:00Z').toLocaleDateString('en-US',{timeZone:'UTC',month:'long',day:'numeric',year:'numeric'});
      const h = Number(parts[2]);
      notes.push('Appointment: ' + date + ' at ' + (h%12 || 12) + ':' + parts[3] + (h<12?' AM':' PM') + ' Central');
    }
  } else if (b.comments) notes.push(b.comments);
  if (vehicle && (visit || !b.comments?.includes(vehicle))) notes.push('Vehicle: ' + vehicle);
  // Preferences reflect caller requests only. Never interpret a budget as a listing price.
  const plain = x => String(x||'').replace(/[\r\n]+/g,' ').replace(/\{\{.*?\}\}/g,'').trim().slice(0,150);
  const amount = x => /^\d{1,7}$/.test(x) && +x>0 ? Number(x).toLocaleString('en-US') : '';
  const budget=amount(raw.budget_cap), miles=amount(raw.miles_cap), paint=plain(raw.paint_choice);
  const email=plain(raw.visit_email);
  const usable=visit && email.length<=120 && !email.includes('..') && /^[a-z0-9][a-z0-9._+-]*[a-z0-9]@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,24}$/i.test(email);
  if(visit){
    const prefs=[paint && 'prefers a '+paint+' exterior',budget && 'is shopping '+(raw.budget_rule==='under'?'under':'around')+' $'+budget,miles&&'wants a vehicle with up to '+miles+' miles'].filter(Boolean);
    if(prefs.length) notes.push('Customer Summary: Customer '+prefs.join(' and ')+'.');
    const specials=raw.promo_interest==='yes', stockQuestion=raw.inventory_interest==='yes';
    if(specials||stockQuestion) notes.push('Customer asked about '+[specials&&'current specials and promotions',stockQuestion&&'available inventory'].filter(Boolean).join(' and ')+'.');
    if(plain(raw.inventory_examples)) notes.push('Inventory examples (no selection made): '+plain(raw.inventory_examples));
    if(plain(raw.extra_note)) notes.push('In the customer’s words: “'+plain(raw.extra_note)+'”');
    if(raw.check_before==='yes') notes.push('Sales Follow-Up: Customer requested an availability check before the trip. Confirm matching options with the customer before the visit.');
    if(specials) notes.push('Sales Follow-Up: Review applicable incentives and available options with the customer.');
    else if(raw.check_before!=='yes'&&prefs.length) notes.push('Sales Follow-Up: Prepare matching options for the visit.');
    if(usable)notes.push('Email: Provided by phone, unverified.');
  }
  if (b.caller_stock && !cached) notes.push('Caller-provided stock (unverified): ' + b.caller_stock);
  if (b.caller_price_quoted) notes.push('Caller-quoted price: ' + b.caller_price_quoted);
  if (current) notes.push('Current Vehicle: ' + current);
  if (known || current || visit) notes.push('Trade-In Interest: ' + (trade ? 'Confirmed' : known ? 'Declined' : 'Unconfirmed'));
  if (visit && /contact confirmed by caller/i.test(b.comments)) notes.push('Contact Number: Confirmed');
  if (b.consent_recorded) notes.push('Caller consented to recording.');
  if (b.call_id) notes.push('Call ID: ' + b.call_id);
  const car = {year:b.trade_year, make:b.trade_make, model:b.trade_model, condition:'used'};
  const parsed = /^(\d{4})\s+(\S+)\s+(.+)$/.exec(current);
  if (parsed && !car.model) [car.year,car.make,car.model] = parsed.slice(1);
  if (!car.model) car.description = current;
  const vendor = tag('vendorname',dealer.name) + '<contact>' + tag('name',dealer.name,'part="full"') +
    tag('phone',digits(dealer.sales_phone),'type="voice"') + '</contact>';
  return [
    '<?xml version="1.0" encoding="UTF-8"?>','<?adf version="1.0"?>','<adf><prospect status="new">',
    tag('requestdate',adfDate()),classicVehicle(v,'buy'),
    trade && (car.model || current) ? classicVehicle(car,'trade-in') : '',
    '<customer><contact>' + tag('name',name.first,'part="first"') + tag('name',name.last,'part="last"') +
    (usable?tag('email',email):'') + tag('phone',digits(b.customer_phone || b.from),'type="voice" preferredcontact="1"') + '</contact>',
    tag('timeframe',b.timeframe),
    tag('comments',notes.join('\n')) + '</customer>',
    '<vendor>'+vendor+'</vendor>',
    '<provider><name part="full">Alpha Drive AI</name><service>Inbound Sales AI</service><sourceType>PHONE_UP</sourceType></provider>',
    '</prospect></adf>'
  ].filter(Boolean).join('\n');
}
