import type { Region } from '../domain/types.ts';

/**
 * Synthetic demo region. Coordinates are real places in Hyderabad so that
 * live weather is meaningful, but every facility, name and population here is
 * fictional. Area names are geographic references only.
 */
export const hyderabadRegion: Region = {
  region_id: 'hyderabad',
  name: 'Hyderabad (synthetic sites)',
  description: 'Fictional relief camps, a hospital, a depot and four supplier warehouses placed across flood-prone parts of Hyderabad along the Musi river.',
  synthetic: true,
  georeference: 'exact',
  source: { label: 'ReliefSwarm synthetic demo data' },
  center: { lat: 17.395, lng: 78.487 },
  sites: [
    { site_id: 'HYD-DEP-01', name: 'Central Relief Depot', kind: 'depot', lat: 17.4399, lng: 78.4983, area: 'Secunderabad' },
    { site_id: 'HYD-HSP-01', name: 'General Hospital', kind: 'hospital', lat: 17.3713, lng: 78.4747, area: 'Afzalgunj', demand: 900 },
    { site_id: 'HYD-CMP-01', name: 'Relief Camp 01', kind: 'camp', lat: 17.3753, lng: 78.5, area: 'Malakpet', demand: 1200 },
    { site_id: 'HYD-CMP-02', name: 'Relief Camp 02', kind: 'camp', lat: 17.3313, lng: 78.473, area: 'Falaknuma', demand: 850 },
    { site_id: 'HYD-CMP-03', name: 'Relief Camp 03', kind: 'camp', lat: 17.3093, lng: 78.4846, area: 'Chandrayangutta', demand: 640 },
    { site_id: 'HYD-CMP-04', name: 'Relief Camp 04', kind: 'camp', lat: 17.3999, lng: 78.4143, area: 'Tolichowki', demand: 520 },
    { site_id: 'HYD-CMP-05', name: 'Relief Camp 05', kind: 'camp', lat: 17.4172, lng: 78.5025, area: 'Musheerabad', demand: 410 },
    { site_id: 'HYD-CMP-06', name: 'Relief Camp 06', kind: 'camp', lat: 17.3474, lng: 78.5522, area: 'LB Nagar', demand: 760 },
    { site_id: 'HYD-CMP-07', name: 'Relief Camp 07', kind: 'camp', lat: 17.4849, lng: 78.4138, area: 'Kukatpally', demand: 300 },
    { site_id: 'HYD-CMP-08', name: 'Relief Camp 08', kind: 'camp', lat: 17.39, lng: 78.517, area: 'Amberpet', demand: 980 },
    { site_id: 'HYD-CMP-09', name: 'Relief Camp 09', kind: 'camp', lat: 17.4018, lng: 78.5602, area: 'Uppal', demand: 450 },
    { site_id: 'HYD-WHS-01', name: 'North Warehouse', kind: 'warehouse', lat: 17.4709, lng: 78.4469, area: 'Balanagar' },
    { site_id: 'HYD-WHS-02', name: 'East Warehouse', kind: 'warehouse', lat: 17.4256, lng: 78.553, area: 'Nacharam' },
    { site_id: 'HYD-MED-01', name: 'Medical Cold Store', kind: 'warehouse', lat: 17.444, lng: 78.4672, area: 'Begumpet' },
    { site_id: 'HYD-MED-02', name: 'South Pharmacy Hub', kind: 'warehouse', lat: 17.349, lng: 78.513, area: 'Santosh Nagar' },
  ],
  // Approximate Musi river course (west to east), used only to mark bridge edges.
  river: [
    { lat: 17.366, lng: 78.39 },
    { lat: 17.371, lng: 78.43 },
    { lat: 17.369, lng: 78.462 },
    { lat: 17.372, lng: 78.482 },
    { lat: 17.377, lng: 78.505 },
    { lat: 17.382, lng: 78.53 },
    { lat: 17.375, lng: 78.575 },
  ],
};
