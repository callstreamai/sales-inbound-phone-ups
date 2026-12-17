// DealerOn's Internet Price can equal MSRP before accessories, discounts and fees.
// Read only the advertised purchase amount adjacent to Classic's retail label.
export function classicPrice(record) {
  const card = record.VehicleCard ?? record;
  const tabs = card.WasabiVehiclePricingPanelViewModel?.PriceStakViewModel?.PriceStakTabsModel;
  if (!tabs?.BuyContent || (tabs.Vin && tabs.Vin !== card.VehicleVin)) return null;
  const text = String(tabs.BuyContent).replace(/<[^>]*>/g, ' ').replace(/&nbsp;|&#160;/gi, ' ').replace(/\s+/g, ' ');
  const match = text.match(/\$\s*([\d,]+(?:\.\d{2})?)\s*CLASSIC PRICE\b/i);
  const amount = Number(match?.[1].replaceAll(',', ''));
  return amount >= 1000 && amount < 1000000 ? amount : null;
}
