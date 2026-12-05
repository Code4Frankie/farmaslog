import { Farmer } from '../models/Farmer.js';
import { Farm } from '../models/Farm.js';

export const EXPORT_LIMIT = 50000;

// A cell that starts with = + - @ can run as a formula when the file is opened in Excel, so it gets a leading quote.
// Phone numbers are made by the server (+234...), so they are passed as { phone } and left as they are.
const cell = (v) => {
  if (v === undefined || v === null) return '';
  if (v.phone !== undefined) return String(v.phone);
  let s = v instanceof Date ? v.toISOString() : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const ph = (v) => (v ? { phone: v } : undefined);
const line = (arr) => arr.map(cell).join(',');

const COLUMNS = [
  'farmaslog_id', 'name', 'phone', 'shared_phone', 'contact_type', 'contact_name', 'contact_phone', 'contact_relationship',
  'state', 'lga', 'ward', 'community', 'crop', 'reported_area_ha', 'farm_lat', 'farm_lng', 'farm_location_source',
  'status', 'evidence_status', 'field_visit_outcome', 'field_visit_date',
  'gender', 'age_band', 'disability',
  'consent_status', 'partner_sharing', 'consent_wording_version', 'consent_date',
  'source', 'channel', 'phone_check', 'registered_on', 'test_record',
];

function row(f, m) {
  return [
    f.farmaslogId, f.name, ph(f.phoneNormalized), f.sharedPhone ? 'yes' : 'no', f.contactVia?.type, f.contactVia?.name, ph(f.contactVia?.phoneNormalized), f.contactVia?.relationship,
    f.state, f.lga, f.ward, f.community, m?.crop, m?.reportedArea?.value, m?.location?.lat, m?.location?.lng, m?.location?.source,
    f.status, m?.evidence?.status, m?.fieldVerification?.outcome, m?.fieldVerification?.verifiedAt,
    f.inclusion?.gender, f.inclusion?.ageBand, f.inclusion?.disability,
    f.consentStatus ?? 'valid', f.consent?.partnerSharing === undefined ? '' : f.consent.partnerSharing ? 'yes' : 'no', f.consent?.wordingVersion, f.consent?.capturedAt,
    f.source, f.sourceChannel, f.phoneCheck, f.createdAt, f.isSynthetic ? 'yes' : 'no',
  ];
}

/**
 * CSV of farmers (newest first) with their farm. Internal review notes, programme names and agent ids are left out.
 * Returns { csv, count, truncated }. Test records are included and marked in the last column.
 */
export async function exportFarmersCsv(filter) {
  const farmers = await Farmer.find(filter).sort({ createdAt: -1 }).limit(EXPORT_LIMIT + 1).lean();
  const truncated = farmers.length > EXPORT_LIMIT;
  if (truncated) farmers.pop();
  const lines = [line(COLUMNS)];
  for (let i = 0; i < farmers.length; i += 1000) {
    const batch = farmers.slice(i, i + 1000);
    const farms = await Farm.find({ farmerId: { $in: batch.map((b) => b._id) } }).lean();
    const byFarmer = new Map(farms.map((m) => [String(m.farmerId), m]));
    for (const f of batch) lines.push(line(row(f, byFarmer.get(String(f._id)))));
  }
  // The byte-order mark makes Excel read names with accents correctly.
  return { csv: `﻿${lines.join('\r\n')}\r\n`, count: farmers.length, truncated };
}
