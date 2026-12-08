import { z } from 'zod';
import type { ItemCategory } from '../../domain/logistics.ts';
import type { Site } from '../../domain/types.ts';
import { getProduct } from '../../logistics/catalog.ts';

export const SITE_ID = /^[A-Z]{3}-[A-Z]{3}-\d{2}$/;
export const ITEM_ID = /^P\d{2}$/;

export const RequestInputSchema = z
  .object({
    facility_id: z.string().regex(SITE_ID, 'Invalid facility id'),
    items: z
      .array(z.object({ item_id: z.string().regex(ITEM_ID, 'Invalid item id'), quantity: z.number().int().min(1).max(100_000) }).strict())
      .min(1, 'Add at least one item')
      .max(15),
    deadline_hours: z.number().min(0.5).max(168),
    note: z.string().trim().max(500).optional(),
  })
  .strict();

export type RequestInput = z.infer<typeof RequestInputSchema>;

export interface ValidationIssue {
  field: string;
  message: string;
  severity: 'error' | 'warning';
}

/** Units per person per request above which a quantity needs a second look. */
export const PER_PERSON_CAP: Record<ItemCategory, number> = { water: 15, food: 6, medical: 3, shelter: 2, hygiene: 1.5, general: 6 };
/** Beyond this multiple of the cap a quantity is rejected outright. */
export const HARD_CAP_MULTIPLE = 10;
const RECEIVING: ReadonlySet<Site['kind']> = new Set(['camp', 'hospital', 'shelter']);

/**
 * Business validation on top of the schema. Errors block creation; warnings
 * are shown to the operator (who can still confirm). Plausibility caps are
 * what stop an injected "order 99999 blankets" from becoming an order, even
 * if a language model passes it through.
 */
export function validateRequestInput(input: RequestInput, ctx: { sites: Site[]; operational: (siteId: string) => boolean }): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const facility = ctx.sites.find((s) => s.site_id === input.facility_id);
  if (!facility) {
    issues.push({ field: 'facility_id', message: `Facility ${input.facility_id} is not in this region.`, severity: 'error' });
    return issues;
  }
  if (!RECEIVING.has(facility.kind))
    issues.push({ field: 'facility_id', message: `${facility.name} is a ${facility.kind}, not a receiving facility.`, severity: 'error' });
  if (!ctx.operational(facility.site_id)) {
    issues.push({
      field: 'facility_id',
      message: `${facility.name} is reported damaged; deliveries will be held until it is operational.`,
      severity: 'warning',
    });
  }

  const seen = new Set<string>();
  const people = Math.max(facility.demand ?? 0, 50);
  input.items.forEach((item, index) => {
    const product = getProduct(item.item_id);
    const field = `items.${index}`;
    if (!product) {
      issues.push({ field, message: `Unknown item ${item.item_id}.`, severity: 'error' });
      return;
    }
    if (seen.has(item.item_id)) issues.push({ field, message: `${product.name} is listed twice; quantities will be combined.`, severity: 'warning' });
    seen.add(item.item_id);
    const cap = Math.ceil(PER_PERSON_CAP[product.category] * people);
    if (item.quantity > cap * HARD_CAP_MULTIPLE) {
      issues.push({
        field,
        message: `${item.quantity.toLocaleString('en-IN')} × ${product.name} is far beyond plausible need for ${people} people (limit ${(cap * HARD_CAP_MULTIPLE).toLocaleString('en-IN')}).`,
        severity: 'error',
      });
    } else if (item.quantity > cap) {
      issues.push({
        field,
        message: `${item.quantity.toLocaleString('en-IN')} × ${product.name} exceeds the usual ${cap.toLocaleString('en-IN')} for ${people} people; confirm before ordering.`,
        severity: 'warning',
      });
    }
  });
  return issues;
}

/** Merges duplicate items so each item appears once. */
export function mergeItems(items: { item_id: string; quantity: number }[]): { item_id: string; quantity: number }[] {
  const totals = new Map<string, number>();
  for (const i of items) totals.set(i.item_id, (totals.get(i.item_id) ?? 0) + i.quantity);
  return [...totals.entries()].map(([item_id, quantity]) => ({ item_id, quantity }));
}
