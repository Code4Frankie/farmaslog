import mongoose from 'mongoose';
import { Farmer } from '../models/Farmer.js';
import { Farm } from '../models/Farm.js';
import { env } from '../config/env.js';
import { AppError } from '../utils/AppError.js';
import { requirePhoneProof } from './otp.service.js';
import { updateFarmer } from './farmer.service.js';
import { withdrawConsent } from './consent.service.js';
import { writeAudit } from './audit.service.js';

const notFound = () => new AppError(404, 'RECORD_NOT_FOUND', 'We could not find that record on this phone number.');

/**
 * What a farmer sees of their own record. Only what they gave us, plus where it stands. Never internal notes, evidence
 * reasons, satellite results, who reviewed it, or exact coordinates.
 */
function selfView(f, farm) {
  return {
    id: String(f._id),
    farmaslogId: f.farmaslogId ?? null,
    name: f.name, state: f.state, lga: f.lga, ward: f.ward ?? null, community: f.community ?? null,
    crop: farm?.crop ?? null, reportedAreaHa: farm?.reportedArea?.value ?? null,
    inclusion: { gender: f.inclusion?.gender ?? null, ageBand: f.inclusion?.ageBand ?? null, disability: f.inclusion?.disability ?? null },
    locationShared: !!farm?.location,
    status: f.status,
    confirmedInField: farm?.evidence?.status === 'field_verified',
    consent: { status: f.consentStatus ?? 'valid', partnerSharing: !!f.consent?.partnerSharing, mediaStorage: !!f.consent?.mediaStorage, givenAt: f.consent?.capturedAt ?? null },
    pendingCorrection: f.pendingCorrection?.requestedAt ? { name: f.pendingCorrection.name ?? null, state: f.pendingCorrection.state ?? null, lga: f.pendingCorrection.lga ?? null, requestedAt: f.pendingCorrection.requestedAt } : null,
    // A rejected record or one the farmer withdrew is shown, but cannot be edited online.
    canEdit: !['rejected'].includes(f.status) && f.consentStatus !== 'withdrawn',
  };
}

// In OTP test mode nobody proves they own a phone, so only test records can be opened: real farmers' data is never exposed.
const visible = () => (env.otp.mode === 'test' ? { isSynthetic: true } : {});

/** The records registered on a phone the caller has just proved they control. Records that only have a contact person are not reachable this way. */
export async function listMine({ phone, phoneProof }, ctx) {
  const e164 = requirePhoneProof(phoneProof, phone, 'access');
  const rows = await Farmer.find({ phoneNormalized: e164, ...visible() }).sort({ createdAt: 1 }).limit(20);
  const farms = await Farm.find({ farmerId: { $in: rows.map((r) => r._id) } });
  const byFarmer = new Map(farms.map((m) => [String(m.farmerId), m]));
  await writeAudit(ctx, { action: 'farmer.self_viewed', entityType: 'Farmer', changes: { count: rows.length } });
  return { records: rows.map((r) => selfView(r, byFarmer.get(String(r._id)))) };
}

async function owned(e164, id) {
  if (!mongoose.isValidObjectId(id)) throw notFound();
  const farmer = await Farmer.findOne({ _id: id, phoneNormalized: e164, ...visible() });
  if (!farmer) throw notFound(); // same answer for "not yours" and "does not exist"
  return farmer;
}

const IDENTITY = ['name', 'state', 'lga'];

/**
 * A farmer corrects their own details. Before approval everything applies at once (a data manager reviews the corrected record).
 * After approval, name and area go to a data manager first, because they decide who this record is; everything else applies at once.
 * A new farm location or size resets any earlier field confirmation, exactly as when staff change them. Nothing here can make a
 * record "verified".
 */
export async function correctMine(id, input, ctx) {
  const e164 = requirePhoneProof(input.phoneProof, input.phone, 'access');
  const farmer = await owned(e164, id);
  if (farmer.status === 'rejected') throw new AppError(409, 'INVALID_STATE', 'This record was not accepted, so it cannot be changed online. Contact us.');
  if (farmer.consentStatus === 'withdrawn') throw new AppError(409, 'CONSENT_WITHDRAWN', 'You withdrew your consent for this record, so it cannot be changed. Contact us if you want to be registered again.');

  const patch = {};
  for (const k of ['name', 'state', 'lga', 'ward', 'community', 'inclusion']) if (input[k] !== undefined) patch[k] = input[k];
  const farm = {};
  if (input.crop !== undefined) farm.crop = input.crop;
  if (input.reportedAreaHa !== undefined) farm.reportedAreaHa = input.reportedAreaHa;
  if (input.location) farm.location = { ...input.location, source: 'farmer_pin' };
  if (Object.keys(farm).length) patch.farm = farm;

  const awaitingApproval = [];
  if (farmer.status === 'active') {
    const pending = {};
    for (const k of IDENTITY) {
      if (patch[k] === undefined) continue;
      if (String(patch[k]) !== String(farmer[k] ?? '')) pending[k] = patch[k];
      delete patch[k];
    }
    if (Object.keys(pending).length) {
      const pc = farmer.pendingCorrection;
      farmer.pendingCorrection = { name: pc?.name, state: pc?.state, lga: pc?.lga, ...pending, requestedAt: new Date() };
      await farmer.save();
      awaitingApproval.push(...Object.keys(pending));
      // Names are personal, so the audit entry says which fields, not what they became.
      await writeAudit(ctx, { action: 'farmer.correction.requested', entityType: 'Farmer', entityId: farmer._id, changes: { fields: awaitingApproval } });
    }
  }
  let applied = [];
  if (Object.keys(patch).length) {
    // Staff-style update, recorded without a staff actor. updateFarmer audits what changed (personal values redacted).
    const r = await updateFarmer(farmer, patch, { ...ctx, actor: null });
    if (r.changed) applied = Object.keys(patch).flatMap((k) => (k === 'farm' ? Object.keys(patch.farm) : [k]));
    if (r.changed) await writeAudit(ctx, { action: 'farmer.self_corrected', entityType: 'Farmer', entityId: farmer._id, changes: { fields: applied } });
  }
  const farmDoc = await Farm.findOne({ farmerId: farmer._id });
  return { record: selfView(farmer, farmDoc), applied, awaitingApproval };
}

/** A farmer withdraws their own consent. The record stops appearing to partners straight away. */
export async function withdrawMine(id, { phone, phoneProof, reason }, ctx) {
  const e164 = requirePhoneProof(phoneProof, phone, 'access');
  const farmer = await owned(e164, id);
  await withdrawConsent(farmer, { reason: reason || undefined }, { ...ctx, actor: null });
  return { record: selfView(farmer, await Farm.findOne({ farmerId: farmer._id })) };
}
