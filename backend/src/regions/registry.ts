import { existsSync } from 'node:fs';
import path from 'node:path';
import type { Region } from '../domain/types.ts';
import { hyderabadRegion } from './hyderabad.ts';
import { loadKartalRegion } from './reliefAidDataset.ts';

/**
 * ReliefAid extract (Apache-2.0). Found next to the source tree, or next to
 * the bundled serverless function (see scripts/build-vercel.mjs).
 */
export const DATASET_DIR =
  [path.resolve(import.meta.dirname, '../../../data/datasets/reliefaid'), path.resolve(import.meta.dirname, 'data/reliefaid')].find((dir) =>
    existsSync(path.join(dir, 'Kartal_A1.json')),
  ) ?? path.resolve(import.meta.dirname, '../../../data/datasets/reliefaid');

export class RegionRegistry {
  readonly #regions: Map<string, Region>;

  constructor(regions: Region[]) {
    this.#regions = new Map(regions.map((r) => [r.region_id, r]));
  }

  get(regionId: string): Region | undefined {
    return this.#regions.get(regionId);
  }

  require(regionId: string): Region {
    const region = this.#regions.get(regionId);
    if (!region) throw new Error(`Unknown region "${regionId}"`);
    return region;
  }

  list(): Region[] {
    return [...this.#regions.values()];
  }
}

export function createDefaultRegistry(datasetDir = DATASET_DIR): RegionRegistry {
  return new RegionRegistry([hyderabadRegion, loadKartalRegion(path.join(datasetDir, 'Kartal_A1.json'))]);
}
