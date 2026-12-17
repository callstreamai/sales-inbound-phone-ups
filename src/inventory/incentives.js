import { loadDealerPage } from '../adapters/browserlessPage.js';

const clean = s => (s || '').replace(/<[^>]*>/g,' ').replace(/&amp;/gi,'&').replace(/&nbsp;/gi,' ').replace(/&#39;/g,"'").replace(/&quot;/g,'"').replace(/\s+/g,' ').trim();
const key = s => s.toLowerCase().replace(/[^a-z0-9]/g,'');
const cache = new Map(), pending = new Map();
const path = '/manufacturer-specials.aspx';

function date(s) {
  const [m,d,y] = s.split('/').map(Number);
  const iso = new Date(Date.UTC(y,m-1,d)).toISOString().slice(0,10);
  return iso === [y,String(m).padStart(2,'0'),String(d).padStart(2,'0')].join('-') ? iso : '';
}
export function programs(html, vehicle, today) {
  const groups = new Map();
  for (const card of html.split(/data-dotagging-promotion-id="/i).slice(1)) {
    const code = card.match(/^([A-Z0-9-]+)"/i)?.[1];
    const title = clean(card.match(/data-dotagging-promotion-name="([^"]+)"/i)?.[1]);
    const href = card.match(/href="(\/searchnew\.aspx\?[^"]+)"/i)?.[1];
    if (!href || !title || !code) continue;
    const params = new URLSearchParams(href.replaceAll('&amp;','&').split('?')[1]);
    if (['make','model','year'].some(k => params.get(k)!==vehicle[k])) continue;
    const amount = clean(card.match(/<span[^>]+class="[^"]*label-default[^"]*"[^>]*>(.*?)<\/span>/is)?.[1]);
    const dates = clean(card.split('</div>\n</div>')[0]).match(/Valid\s*:\s*(\d{1,2}\/\d{1,2}\/20\d\d) to (\d{1,2}\/\d{1,2}\/20\d\d)/i);
    if (!dates || !/^\$[\d,]+(?:\.\d\d)?$/.test(amount)) continue;
    const start=date(dates[1]), expires=date(dates[2]);
    if (!start || !expires || today<start || today>expires) continue;
    const terms = clean(card.match(/<ul[^>]*class="list-group"[^>]*>(.*?)<\/ul>/is)?.[1]).replace(/^Not all customers.*?with questions\.\s*/i,'');
    const id = JSON.stringify([code,title,start,expires,terms]);
    if (!groups.has(id)) groups.set(id,{code,title,start,expires,terms,amounts:[]});
    const choices=groups.get(id).amounts;
    if (!choices.includes(amount)) choices.push(amount);
  }
  return [...groups.values()];
}

async function page(url) {
  const k=url.href, hit=cache.get(k);
  if (hit && Date.now()-hit.at<3600000) return hit.text;
  if (!pending.has(k)) pending.set(k,loadDealerPage(url,{navigationMs:10500,requestMs:13000}).then(text=>{
    if (!text.includes('manufacturer-specials.aspx')) throw Error('Unexpected incentives page');
    cache.set(k,{at:Date.now(),text});
    return text;
  }).finally(()=>pending.delete(k)));
  return pending.get(k);
}
const blank = status => ({status,programs:[],incentive_facts:'',source_url:''});
export async function incentives(dealer, model, year, read=page) {
  if (dealer.dealer_id!=='classic-buick-gmc-arlington') return blank('unsupported');
  if (!model || !/^20\d\d$/.test(year)) return blank('clarify_vehicle');
  const index=new URL(path,dealer.website);
  const links=[...(await read(index)).matchAll(/href="(\/manufacturer-specials\.aspx\?[^"]+)"/gi)];
  if (!links.length) return blank('unavailable');
  const request=key(model.replace(/^(?:new )?(?:buick|gmc) /i,''));
  const urls=links.map(m=>new URL(m[1].replaceAll('&amp;','&'),index)).filter(u=>{
    const p=u.searchParams;
    return p.get('type')==='cash' && p.get('year')===year && key(p.get('model')||'')===request && /^(Buick|GMC)$/.test(p.get('make'));
  });
  if (!urls.length) return blank('no_listing');
  const url=urls[0], vehicle=Object.fromEntries(url.searchParams);
  const html=await read(url);
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:dealer.timezone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const rows=programs(html,vehicle,today);
  if (!rows.length) return blank('no_verified_incentives');
  const label=[year,vehicle.make,vehicle.model].join(' ');
  return {status:'current',vehicle:label,programs:rows,source_url:url.href,
    incentive_facts:label+'\n'+rows.map(r=>[r.title,r.amounts.join(' OR '),'valid '+r.start+' through '+r.expires,r.terms||'Eligibility details unavailable. Sales must verify.'].join(' | ')).join('\n')};
}
