import type { Product } from '../domain/logistics.ts';

/**
 * Relief catalogue. Weights and volumes are typical packed values (Sphere /
 * IFRC catalogue orders of magnitude) and are simulated, not sourced from a
 * live supplier. `cold_chain` items need a refrigerated vehicle and a powered
 * store; `life_saving` items drive the highest priority band.
 */
export const PRODUCTS: readonly Product[] = [
  {
    item_id: 'P01',
    name: 'Drinking water, 1 L',
    category: 'water',
    unit: 'bottle',
    unit_weight_kg: 1.05,
    unit_volume_l: 1.1,
    cold_chain: false,
    criticality: 'life_saving',
  },
  {
    item_id: 'P02',
    name: 'Oral rehydration salts',
    category: 'medical',
    unit: 'pack of 10',
    unit_weight_kg: 0.25,
    unit_volume_l: 0.4,
    cold_chain: false,
    criticality: 'life_saving',
  },
  {
    item_id: 'P03',
    name: 'Insulin',
    category: 'medical',
    unit: 'vial',
    unit_weight_kg: 0.05,
    unit_volume_l: 0.1,
    cold_chain: true,
    criticality: 'life_saving',
  },
  {
    item_id: 'P04',
    name: 'Vaccines',
    category: 'medical',
    unit: 'box of 10 vials',
    unit_weight_kg: 0.4,
    unit_volume_l: 1.2,
    cold_chain: true,
    criticality: 'essential',
  },
  {
    item_id: 'P05',
    name: 'Blood units (O-negative)',
    category: 'medical',
    unit: 'unit',
    unit_weight_kg: 0.5,
    unit_volume_l: 0.6,
    cold_chain: true,
    criticality: 'life_saving',
  },
  {
    item_id: 'P06',
    name: 'Antibiotics course',
    category: 'medical',
    unit: 'course',
    unit_weight_kg: 0.1,
    unit_volume_l: 0.2,
    cold_chain: false,
    criticality: 'life_saving',
  },
  {
    item_id: 'P07',
    name: 'Trauma and first-aid kit',
    category: 'medical',
    unit: 'kit',
    unit_weight_kg: 1.2,
    unit_volume_l: 3,
    cold_chain: false,
    criticality: 'essential',
  },
  {
    item_id: 'P08',
    name: 'Ready-to-eat ration, 1 day',
    category: 'food',
    unit: 'ration',
    unit_weight_kg: 0.9,
    unit_volume_l: 1.5,
    cold_chain: false,
    criticality: 'essential',
  },
  {
    item_id: 'P09',
    name: 'Infant formula',
    category: 'food',
    unit: 'tin',
    unit_weight_kg: 0.9,
    unit_volume_l: 1.2,
    cold_chain: false,
    criticality: 'life_saving',
  },
  { item_id: 'P10', name: 'Blanket', category: 'shelter', unit: 'blanket', unit_weight_kg: 1.8, unit_volume_l: 6, cold_chain: false, criticality: 'support' },
  {
    item_id: 'P11',
    name: 'Tarpaulin sheet, 4×6 m',
    category: 'shelter',
    unit: 'sheet',
    unit_weight_kg: 4,
    unit_volume_l: 8,
    cold_chain: false,
    criticality: 'essential',
  },
  { item_id: 'P12', name: 'Hygiene kit', category: 'hygiene', unit: 'kit', unit_weight_kg: 2.5, unit_volume_l: 6, cold_chain: false, criticality: 'essential' },
  {
    item_id: 'P13',
    name: 'Water purification tablets',
    category: 'water',
    unit: 'strip of 10',
    unit_weight_kg: 0.02,
    unit_volume_l: 0.05,
    cold_chain: false,
    criticality: 'essential',
  },
  {
    item_id: 'P14',
    name: 'Relief aid unit (ReliefAid dataset)',
    category: 'general',
    unit: 'unit',
    unit_weight_kg: 1,
    unit_volume_l: 1,
    cold_chain: false,
    criticality: 'essential',
  },
];

const BY_ID = new Map(PRODUCTS.map((p) => [p.item_id, p]));

export function getProduct(itemId: string): Product | undefined {
  return BY_ID.get(itemId);
}

export function requireProduct(itemId: string): Product {
  const product = BY_ID.get(itemId);
  if (!product) throw new Error(`Unknown item "${itemId}"`);
  return product;
}

/** Total weight, volume and cold-chain need of a set of item quantities. */
export function loadOf(items: { item_id: string; quantity: number }[]): { weight_kg: number; volume_l: number; cold_chain: boolean } {
  let weight = 0;
  let volume = 0;
  let cold = false;
  for (const { item_id, quantity } of items) {
    const p = requireProduct(item_id);
    weight += p.unit_weight_kg * quantity;
    volume += p.unit_volume_l * quantity;
    cold ||= p.cold_chain && quantity > 0;
  }
  return { weight_kg: Math.round(weight * 10) / 10, volume_l: Math.round(volume * 10) / 10, cold_chain: cold };
}
