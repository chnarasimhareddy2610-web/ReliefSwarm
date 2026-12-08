import { readFileSync } from 'node:fs';
import { z } from 'zod';
import type { Region, Site } from '../domain/types.ts';
import { offsetMetres, type LatLng } from '../lib/geo.ts';

/**
 * Loader for the ReliefAid_Distribution benchmark (Apache-2.0,
 * https://github.com/mahdims/ReliefAid_Distribution).
 *
 * The dataset stores node positions as metre offsets from the depot, not as
 * latitude/longitude. We place the depot at an approximate anchor so the
 * shelters can be shown on a map and matched to weather grid cells
 * (≈1–10 km resolution). The anchor is an estimate, which the region marks
 * as `georeference: 'approximate'`.
 */
const NodeInfoSchema = z.record(
  z.string().regex(/^\d+$/),
  z.object({
    demand: z.number().nonnegative(),
    coordinates: z.tuple([z.number(), z.number()]),
  }),
);

const DatasetSchema = z.object({
  Name: z.string(),
  Number_of_nodes: z.number().int().positive(),
  Vehicle_capacity: z.number().positive(),
  Number_of_vehicles: z.number().int().positive(),
  Total_supply_at_depot: z.number().nonnegative().optional(),
  Maximum_tour_limit: z.number().positive().optional(),
  /** Road distances in metres between node pairs, keyed "(i, j)". */
  Shortest_distances: z.record(z.string().regex(/^\(\d+, \d+\)$/), z.number().nonnegative()).optional(),
  Node_info: NodeInfoSchema,
});

export type ReliefAidDataset = z.infer<typeof DatasetSchema>;

export function parseReliefAidDataset(raw: unknown): ReliefAidDataset {
  return DatasetSchema.parse(raw);
}

export function datasetToSites(dataset: ReliefAidDataset, anchor: LatLng, idPrefix: string): Site[] {
  return Object.entries(dataset.Node_info)
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([nodeId, info]) => {
      const [eastM, northM] = info.coordinates;
      const position = offsetMetres(anchor, eastM, northM);
      const isDepot = nodeId === '0';
      const label = nodeId.padStart(2, '0');
      return {
        site_id: `${idPrefix}-${isDepot ? 'DEP' : 'SHL'}-${label}`,
        name: isDepot ? 'Distribution Depot' : `Shelter ${label}`,
        kind: isDepot ? 'depot' : 'shelter',
        ...position,
        ...(isDepot ? {} : { demand: Math.round(info.demand) }),
      } satisfies Site;
    });
}

/** Approximate depot anchor inside Kartal district, Istanbul. */
const KARTAL_ANCHOR: LatLng = { lat: 40.918, lng: 29.225 };

export function loadKartalRegion(filePath: string): Region {
  const dataset = parseReliefAidDataset(JSON.parse(readFileSync(filePath, 'utf8')));
  return {
    region_id: 'kartal',
    name: 'Kartal, Istanbul (ReliefAid dataset)',
    description: `${dataset.Number_of_nodes - 1} earthquake shelters and one depot from instance ${dataset.Name}; ${dataset.Number_of_vehicles} vehicles of capacity ${dataset.Vehicle_capacity}.`,
    synthetic: false,
    georeference: 'approximate',
    source: {
      label: 'ReliefAid_Distribution (Kartal)',
      url: 'https://github.com/mahdims/ReliefAid_Distribution',
      license: 'Apache-2.0',
    },
    center: KARTAL_ANCHOR,
    sites: datasetToSites(dataset, KARTAL_ANCHOR, 'KTL'),
    logistics_hint: {
      vehicles: dataset.Number_of_vehicles,
      vehicle_capacity: dataset.Vehicle_capacity,
      // Without a stated supply, assume the depot can cover total demand.
      total_supply: Math.round(dataset.Total_supply_at_depot ?? Object.values(dataset.Node_info).reduce((sum, n) => sum + n.demand, 0)),
      max_tour_m: dataset.Maximum_tour_limit ?? Number.POSITIVE_INFINITY,
    },
  };
}
