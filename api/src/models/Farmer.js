import mongoose from 'mongoose';
import { FARMER_STATUS, FARMER_SOURCE, CONTACT_TYPES, INCLUSION } from '../config/constants.js';
import { CONSENT_METHODS, CONSENT_STATUSES } from '../config/consent.js';

const { Schema } = mongoose;

const farmerSchema = new Schema(
  {
    farmaslogId: { type: String, default: undefined },
    name: { type: String, required: true, trim: true },
    // Optional: the FarmasLog ID is the identity key. A record needs the farmer's phone OR a contactVia.
    phoneNormalized: { type: String },
    // Several farmers may share one phone (set automatically when a second record uses the number; editable by a data manager).
    sharedPhone: { type: Boolean, default: false },
    // Someone who can reach the farmer. Their number is NOT used to look the farmer up or to unlock the record.
    contactVia: {
      type: { type: String, enum: CONTACT_TYPES },
      name: { type: String, trim: true },
      phoneNormalized: String,
      relationship: { type: String, trim: true },
      _id: false,
    },
    // Optional, voluntary. Age is a band, never a date of birth.
    inclusion: {
      gender: { type: String, enum: INCLUSION.gender },
      ageBand: { type: String, enum: INCLUSION.ageBand },
      disability: { type: String, enum: INCLUSION.disability },
      _id: false,
    },
    state: { type: String, required: true, trim: true },
    lga: { type: String, required: true, trim: true },
    ward: { type: String, trim: true },
    community: { type: String, trim: true },
    consent: {
      given: { type: Boolean, required: true },
      wordingVersion: { type: String, required: true },
      purpose: String,
      capturedAt: { type: Date, default: Date.now },
      language: String, // language the consent was given in
      textLanguage: String, // language of the text actually shown (English until a reviewed translation exists)
      method: { type: String, enum: CONSENT_METHODS },
      recordedAt: Date, // server time
      recordedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
      partnerSharing: Boolean,
      mediaStorage: Boolean,
      textHash: String, // sha256 of the exact text shown (placeholders filled)
    },
    // A farmer corrected their name or area themselves while the record is approved. Nothing changes until a data manager approves it.
    pendingCorrection: { name: String, state: String, lga: String, requestedAt: Date, _id: false },
    consentStatus: { type: String, enum: CONSENT_STATUSES, default: 'valid' },
    consentWithdrawnAt: Date,
    consentWithdrawnBy: { type: Schema.Types.ObjectId, ref: 'User' },
    consentWithdrawalReason: { type: String, maxlength: 300 },
    source: { type: String, enum: FARMER_SOURCE, default: 'field_agent' },
    status: { type: String, enum: FARMER_STATUS, default: 'pending_review' },
    isSynthetic: { type: Boolean, default: false },
    // How the phone number was checked at self-registration: a text message, a code shown on the page (not proof of ownership), or test mode. Empty for agent registrations.
    phoneCheck: { type: String, enum: ['sms', 'on_screen', 'test'], default: undefined },
    // Where the record came from. sourceRef makes imports idempotent (e.g. 'webform:FB-BE-20261020-101010-AB12CD').
    sourceRef: { type: String, default: undefined },
    sourceChannel: { type: String, enum: ['web_form', 'field_app', 'manual', 'csv_import'] },
    submittedAt: Date,
    programmeRequested: String, // internal only: never returned by /v1/verify
    registeredBy: { type: Schema.Types.ObjectId, ref: 'User' },
    reviewedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    reviewedAt: Date,
    reviewNote: String,
  },
  { timestamps: true },
);

// An ID is only issued once dedup checks pass, so it is optional but unique when present.
farmerSchema.index({ farmaslogId: 1 }, { unique: true, partialFilterExpression: { farmaslogId: { $type: 'string' } } });
// A phone may be shared, so it is no longer unique. Duplicates are judged on name + LGA + phone together and wait in
// review; nothing is merged silently. (The old unique index is dropped by migrations/phone.js.)
farmerSchema.index({ sourceRef: 1 }, { unique: true, partialFilterExpression: { sourceRef: { $type: 'string' } } });
farmerSchema.index({ phoneNormalized: 1, status: 1 });
farmerSchema.index({ state: 1, lga: 1, status: 1 });
farmerSchema.index({ registeredBy: 1, createdAt: -1 });
farmerSchema.index({ consentStatus: 1 });
farmerSchema.index({ 'inclusion.gender': 1 });

export const Farmer = mongoose.model('Farmer', farmerSchema);
