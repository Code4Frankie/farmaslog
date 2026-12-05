const err = (desc) => ({ description: desc, content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } });
const bearerJwt = [{ jwt: [] }];

export const openapi = {
  openapi: '3.0.3',
  info: {
    title: 'FarmasLog-API',
    version: '1.0.0',
    description:
      'Farmer and farm verification. Partners call `GET /v1/verify` with an API key (`Authorization: Bearer sk_test_...`). ' +
      'Staff use JWT-protected endpoints. Evidence is always labelled by source: self-reported, satellite signal, or field verified. ' +
      'A satellite signal is never proof of a farm or of ownership.',
  },
  servers: [{ url: '/' }],
  tags: [{ name: 'Verification' }, { name: 'Auth' }, { name: 'Farmers' }, { name: 'Partners & keys' }, { name: 'Reporting' }, { name: 'Webhooks' }, { name: 'Public (farmers)' }, { name: 'Field agents' }],
  paths: {
    '/v1/verify': {
      get: {
        tags: ['Verification'],
        summary: 'Verify a farmer record (partner API key)',
        description: 'Provide exactly one of `phone` or `farmaslogId`. `state` and `lga` optionally narrow the match. A phone number can be shared by several farmers: when more than one approved record matches you get 409 `MULTIPLE_RECORDS` (never a guess). Retry with `farmaslogId`, or add `state`/`lga`. Billable only on 200.',
        security: [{ apiKey: [] }],
        parameters: [
          { name: 'phone', in: 'query', schema: { type: 'string' }, example: '08000000001', description: 'Nigerian mobile number in any common format.' },
          { name: 'farmaslogId', in: 'query', schema: { type: 'string' }, example: 'FL-7K3M9Q2X' },
          { name: 'state', in: 'query', schema: { type: 'string' }, example: 'Benue' },
          { name: 'lga', in: 'query', schema: { type: 'string' }, example: 'Vandeikya' },
        ],
        responses: {
          200: { description: 'Record found and caller authorized', content: { 'application/json': { schema: { $ref: '#/components/schemas/VerifyResult' } } } },
          400: err('Missing/invalid query'),
          401: err('Missing or invalid API key'),
          403: err('Key lacks scope, or partner suspended'),
          404: err('No matching record available to caller'),
          409: err('MULTIPLE_RECORDS: several approved records share this phone. Use farmaslogId or add state/lga. Not billed.'),
          429: err('Rate limit or free-plan quota exceeded (see retryAfterSeconds)'),
        },
      },
    },
    '/v1/auth/login': {
      post: {
        tags: ['Auth'], summary: 'Sign in (staff and partner users)',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['email', 'password'], properties: { email: { type: 'string' }, password: { type: 'string' } } } } } },
        responses: { 200: { description: 'JWT issued' }, 401: err('Invalid credentials') },
      },
    },
    '/v1/reference/areas': {
      get: {
        tags: ['Reference'], summary: 'Nigerian states and LGAs (public) for dropdowns and suggestions',
        description: 'Without parameters returns every state with its LGAs. With `state` returns that state only. Any area may still be entered by hand.',
        parameters: [{ name: 'state', in: 'query', schema: { type: 'string' }, example: 'Nasarawa' }],
        responses: { 200: { description: 'States / LGAs' }, 404: err('Unknown state') },
      },
    },
    '/v1/farmers/sync': {
      post: {
        tags: ['Farmers'], summary: 'Upload farmers saved offline (up to 25 per call)', security: bearerJwt,
        description: 'For the field app. Each record is the normal registration body plus `clientId` (8 to 64 letters, digits or dashes, made on the phone) and `capturedAt` (when the details were taken). `source`, `sourceRef`, `sourceChannel` and `submittedAt` are not accepted: the server sets source `field_agent`, channel `field_app` and an idempotency reference from the agent and `clientId`, so sending the same record again never creates a second farmer. The farmer\'s consent is dated `capturedAt`, and stamped with the server time it arrived. Records are judged one by one: a bad record does not block the others. Statuses: `created`, `already_synced`, `duplicate_review` (held for review, no ID), `error` (with `errorCode` and `message`). `capturedAt` more than 10 minutes in the future (`BAD_CAPTURE_TIME`) or older than 120 days (`TOO_OLD`) is refused.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['records'], properties: { records: { type: 'array', minItems: 1, maxItems: 25, items: { type: 'object', required: ['clientId', 'capturedAt'], properties: { clientId: { type: 'string' }, capturedAt: { type: 'string', format: 'date-time' } }, additionalProperties: true } } } } } } },
        responses: { 200: { description: '`{ created, already_synced, duplicate_review, error, results: [{ clientId, status, id?, farmaslogId?, errorCode?, message? }] }`' }, 400: err('No records, or more than 25') },
      },
    },
    '/v1/agent/summary': { get: { tags: ['Field agents'], summary: 'My numbers (field agent)', security: bearerJwt, description: 'Registrations by status, farms waiting for a visit (`mine` and in my `area`), farms I have verified, and my patch (the state and LGA on the agent account).', responses: { 200: { description: 'OK' }, 403: err('Field agents only') } } },
    '/v1/agent/visits': {
      get: {
        tags: ['Field agents'], summary: 'Farms waiting for a visit (field agent)', security: bearerJwt,
        description: 'Approved farmers whose farm has no confirming visit yet and who have not withdrawn consent: the agent\'s own registrations plus approved farmers in the agent\'s patch, including self-registered ones. Longest waiting first. Each row has `visitScope` (`mine` | `area`). Agents can open and field-verify farmers in their patch, but only change consent or files on records they registered.',
        parameters: [{ name: 'scope', in: 'query', schema: { type: 'string', enum: ['mine', 'area', 'all'] } }, { name: 'page', in: 'query', schema: { type: 'integer' } }, { name: 'limit', in: 'query', schema: { type: 'integer' } }],
        responses: { 200: { description: 'Page of farmers' }, 403: err('Field agents only') },
      },
    },
    '/v1/public/otp/request': {
      post: {
        tags: ['Public (farmers)'], summary: 'Send a one-time code by SMS (no sign-in, rate limited)',
        description: 'Sends a 6-digit code to a Nigerian mobile number. For any valid number the answer is the same `202`, whether or not the number is on FarmasLog, and the cooldown (30 s) and hourly limit (3 sends) are applied silently, so the response never reveals anything about the number. Needs a Cloudflare Turnstile `captchaToken` when captcha is required (production). Never cached.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['phone', 'purpose'], properties: { phone: { type: 'string' }, purpose: { type: 'string', enum: ['register', 'access'] }, captchaToken: { type: 'string' } } } } } },
        responses: { 202: { description: '`{ status: "sent_if_valid", resendAfterSeconds }`. When the deployment is in OTP test mode (`OTP_MODE=test`) the answer also has `testMode: true` and a `testHint`; no text message is sent and one fixed code works. Records made that way are flagged synthetic. In screen mode (`OTP_MODE=screen`, registration only) the answer has `onScreen: true` and, when a code was made, `screenCode`: the page shows it instead of texting it. Those records are marked `phoneCheck: on_screen`; the phone is not proved.' }, 400: err('Invalid phone, or the security check failed'), 429: err('Too many requests from this address'), 503: err('SMS or security check unavailable (nothing was recorded; retry)') },
      },
    },
    '/v1/public/otp/verify': {
      post: {
        tags: ['Public (farmers)'], summary: 'Check a one-time code and get a phone proof',
        description: 'A correct code is burned and returns `phoneProof`, a signed token (15 minutes) showing that the caller controls this number for this purpose. Every failure (wrong, expired, already used, never sent, too many tries) returns the same `400 INVALID_CODE`. After 5 wrong tries the code is dead; request a new one.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['phone', 'purpose', 'code'], properties: { phone: { type: 'string' }, purpose: { type: 'string', enum: ['register', 'access'] }, code: { type: 'string', example: '123456' } } } } } },
        responses: { 200: { description: '`{ phoneProof, expiresInSeconds }`' }, 400: err('INVALID_CODE'), 429: err('Too many requests from this address') },
      },
    },
    '/v1/public/registrations': {
      post: {
        tags: ['Public (farmers)'], summary: 'A farmer registers themselves (needs a phoneProof; rate limited)',
        description: 'Needs the `phoneProof` from `/v1/public/otp/verify` for the same number. Creates the record exactly like an agent registration: `pending_review`, source `self_registration`, no FarmasLog ID until a data manager approves, and never "verified" without a field visit. Consent must be given in the current wording; `partnerSharing: false` is allowed and keeps the farmer hidden from partners. A farm location, if sent, is stored as a farmer pin. BVN, NIN, date of birth and photos are refused (`400`). The answer is the same `202` whether or not the farmer is already on record: a possible duplicate waits in duplicate review and the caller is not told. A phone can register at most 5 records a day (extras are accepted but not stored); 8 submissions per hour per IP.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['phoneProof', 'name', 'phone', 'state', 'lga', 'crop', 'consent'], properties: {
          phoneProof: { type: 'string' }, name: { type: 'string' }, phone: { type: 'string' }, state: { type: 'string' }, lga: { type: 'string' }, ward: { type: 'string' }, community: { type: 'string' },
          crop: { type: 'string' }, reportedAreaHa: { type: 'number' }, inclusion: { $ref: '#/components/schemas/Inclusion' },
          location: { type: 'object', properties: { lat: { type: 'number' }, lng: { type: 'number' }, accuracyMeters: { type: 'number' } } },
          consent: { type: 'object', required: ['given', 'wordingVersion', 'partnerSharing'], properties: { given: { type: 'boolean', enum: [true] }, wordingVersion: { type: 'string', example: 'consent-v1-draft' }, language: { type: 'string' }, partnerSharing: { type: 'boolean' }, mediaStorage: { type: 'boolean' } } },
        } } } } },
        responses: { 202: { description: '`{ status: "received", reference }`' }, 400: err('Validation failed, or a field that is not collected was sent'), 403: err('PHONE_NOT_VERIFIED'), 429: err('Too many requests from this address') },
      },
    },
    '/v1/public/my-records': {
      post: {
        tags: ['Public (farmers)'], summary: 'A farmer sees their own records (needs a phoneProof for purpose "access")',
        description: 'Get the `phoneProof` by asking for a code with `purpose: "access"` and checking it. Returns the records registered on that phone (up to 20; a shared phone shows each farmer): what the farmer gave us, where it stands (`status`), whether a field visit confirmed the farm, consent, and any `pendingCorrection`. Never internal notes, evidence reasons, satellite results, reviewer or exact coordinates. A phone with no record gets `{ records: [] }` (the caller has already proved they own the number). A proof made for `register` is refused. Records that only have a contact person cannot be reached this way. In OTP test mode only test (synthetic) records are returned. POST so the proof is never in a URL. Rate limited.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['phone', 'phoneProof'], properties: { phone: { type: 'string' }, phoneProof: { type: 'string' } } } } } },
        responses: { 200: { description: '`{ records: [{ id, farmaslogId, name, state, lga, ward, community, crop, reportedAreaHa, inclusion, locationShared, status, confirmedInField, consent, pendingCorrection, canEdit }] }`' }, 403: err('PHONE_NOT_VERIFIED'), 429: err('Too many requests') },
      },
    },
    '/v1/public/my-records/{id}': {
      patch: {
        tags: ['Public (farmers)'], summary: 'A farmer corrects their own record',
        description: 'Needs the phone and `phoneProof` (purpose "access") plus at least one of `name`, `state`, `lga`, `ward`, `community`, `crop`, `reportedAreaHa`, `inclusion`, `location`. Before the record is approved every change applies at once. After approval, `name`, `state` and `lga` are held as a `pendingCorrection` until a data manager approves it (`POST /v1/farmers/{id}/correction-review`); everything else applies at once. A new farm location (stored as a farmer pin) or size undoes an earlier field confirmation, as when staff change it; a farmer can never make a record "verified". The phone number cannot be changed here. BVN, NIN, date of birth and photos are refused (`400`). A rejected record or one with withdrawn consent returns `409`. A record that is not on this phone returns the same `404 RECORD_NOT_FOUND` as one that does not exist. Audited without personal values.',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['phone', 'phoneProof'], properties: { phone: { type: 'string' }, phoneProof: { type: 'string' }, name: { type: 'string' }, state: { type: 'string' }, lga: { type: 'string' }, ward: { type: 'string' }, community: { type: 'string' }, crop: { type: 'string' }, reportedAreaHa: { type: 'number' }, inclusion: { $ref: '#/components/schemas/Inclusion' }, location: { type: 'object', properties: { lat: { type: 'number' }, lng: { type: 'number' }, accuracyMeters: { type: 'number' } } } } } } } },
        responses: { 200: { description: '`{ record, applied: [field], awaitingApproval: [field] }`' }, 400: err('Validation failed, or a field that is not collected was sent'), 403: err('PHONE_NOT_VERIFIED'), 404: err('RECORD_NOT_FOUND'), 409: err('INVALID_STATE or CONSENT_WITHDRAWN') },
      },
    },
    '/v1/public/my-records/{id}/consent-withdrawal': {
      post: {
        tags: ['Public (farmers)'], summary: 'A farmer withdraws their own consent',
        description: 'Needs the phone and `phoneProof` (purpose "access"). The record stops appearing to partners straight away. `reason` is optional free text and is not written to the audit log. A second withdrawal returns `409 ALREADY_WITHDRAWN`.',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['phone', 'phoneProof'], properties: { phone: { type: 'string' }, phoneProof: { type: 'string' }, reason: { type: 'string' } } } } } },
        responses: { 200: { description: '`{ record }`' }, 403: err('PHONE_NOT_VERIFIED'), 404: err('RECORD_NOT_FOUND'), 409: err('ALREADY_WITHDRAWN') },
      },
    },
    '/v1/farmers/export.csv': {
      get: {
        tags: ['Farmers'], summary: 'Download farmers as CSV (data manager / super admin)', security: bearerJwt,
        description: 'One row per farmer with their farm, newest first (up to 50,000 rows; `X-Truncated: true` if cut). Filters: `state`, `lga`, `status`, `consentStatus`. Test records are included; the last column `test_record` says yes or no. Review notes, programme names and agent ids are not included. Cells that start with `=`, `+`, `-` or `@` are quoted so a spreadsheet cannot run them. The audit log records `farmers.exported` with the filters and row count only.',
        parameters: ['state', 'lga', 'status', 'consentStatus'].map((n) => ({ name: n, in: 'query', schema: { type: 'string' } })),
        responses: { 200: { description: 'CSV file', content: { 'text/csv': { schema: { type: 'string' } } } }, 403: err('Not allowed for this role') },
      },
    },
    '/v1/farmers/{id}/confirm-real': {
      post: {
        tags: ['Farmers'], summary: 'Turn a test record into a real one (data manager, super admin, field agent in the patch)', security: bearerJwt,
        description: 'For records made while the deployment was in OTP test mode: after a person has met the farmer, this clears the test flag. Nothing else changes (review, evidence and consent are untouched). `409 NOT_A_TEST_RECORD` if it is already real. Audited as `farmer.test_flag_cleared`.',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'The farmer record' }, 404: err('Not found, or outside the agent\'s patch'), 409: err('NOT_A_TEST_RECORD') },
      },
    },
    '/v1/farmers/{id}/correction-review': {
      post: {
        tags: ['Farmers'], summary: 'Approve or reject a correction a farmer made (data manager / super admin)', security: bearerJwt,
        description: 'A farmer corrected their name or area themselves on an approved record. Nothing changes until this is approved. Approving is refused (`409 DUPLICATE_PHONE`) if another active record would then have the same name, LGA and phone. `GET /v1/farmers?pendingCorrection=true` lists the waiting ones; each farmer row shows `pendingCorrection`.',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['decision'], properties: { decision: { type: 'string', enum: ['approve', 'reject'] } } } } } },
        responses: { 200: { description: 'The farmer record' }, 409: err('NO_PENDING_CORRECTION, or DUPLICATE_PHONE') },
      },
    },
    '/v1/reference/consent': {
      get: {
        tags: ['Reference'], summary: 'Farmer consent text (public)',
        description: 'Returns the versioned consent text and the agent read-aloud script. The version in force is whatever an administrator last published (`consent-v1-draft` until then); older published versions can still be requested with `version`. Languages without a reviewed translation are served in English (`textLanguage` says what was actually returned, `needsTranslation` is true). `incomplete` is true while the operator has not filled the contact/retention/hosting details.',
        parameters: [
          { name: 'lang', in: 'query', schema: { type: 'string', enum: ['en', 'ha', 'yo', 'ig', 'tiv', 'pcm'], default: 'en' } },
          { name: 'version', in: 'query', schema: { type: 'string', example: 'consent-v1-draft' } },
        ],
        responses: { 200: { description: 'Consent text', content: { 'application/json': { schema: { $ref: '#/components/schemas/ConsentText' } } } }, 400: err('Unknown language or version') },
      },
    },
    '/v1/me/api-keys': {
      get: { tags: ['Partners & keys'], summary: 'Your organisation\'s keys (partner users)', security: bearerJwt, responses: { 200: { description: 'Keys (prefix only)' } } },
      post: { tags: ['Partners & keys'], summary: 'Create a test-mode key for your organisation (max 5 active; shown once)', security: bearerJwt, responses: { 201: { description: 'Created' }, 409: err('Key limit reached') } },
    },
    '/v1/me/api-keys/{id}/revoke': { post: { tags: ['Partners & keys'], summary: 'Revoke one of your keys', security: bearerJwt, parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: { description: 'Revoked' } } } },
    '/v1/partners/{partnerId}/reject': { post: { tags: ['Partners & keys'], summary: 'Reject a pending partner (super admin)', security: bearerJwt, parameters: [{ name: 'partnerId', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: { description: 'Rejected' } } } },
    '/v1/auth/signup': {
      post: {
        tags: ['Auth'], summary: 'Request access for an organisation (bank, programme, insurer...)',
        description: 'Creates a pending partner and user. They cannot sign in until a super admin calls POST /v1/partners/{id}/approve.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['organization', 'name', 'email', 'password'], properties: { organization: { type: 'string' }, type: { type: 'string' }, name: { type: 'string' }, email: { type: 'string' }, password: { type: 'string', minLength: 12 } } } } } },
        responses: { 201: { description: 'Request received' }, 400: err('Validation error'), 409: err('Email already in use') },
      },
    },
    '/v1/partners/{partnerId}/approve': {
      post: { tags: ['Partners & keys'], summary: 'Approve a pending partner and its users (super admin)', security: bearerJwt, parameters: [{ name: 'partnerId', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: { description: 'Approved' }, 409: err('Not pending') } },
    },
    '/v1/farmers': {
      post: {
        tags: ['Farmers'], summary: 'Register a farmer and farm (field agent / data manager / admin)', security: bearerJwt,
        description: 'Consent is required, and so is either `phone` or `contactVia` (a person who can reach the farmer). The FarmasLog ID, not the phone, identifies the farmer. A phone may be shared: a different person on the same number is registered normally and both records get `sharedPhone: true`. Only the same name + LGA + phone (or, with no phone, name + LGA + community) is a duplicate: it goes to duplicate review and the FarmasLog ID is withheld.',
        requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/RegisterFarmer' } } } },
        responses: { 201: { description: 'Registered (pending review)' }, 400: err('Validation error'), 403: err('Role not allowed') },
      },
      get: {
        tags: ['Farmers'], summary: 'List farmers (paginated; field agents see only their own)', security: bearerJwt,
        parameters: ['state', 'lga', 'ward', 'status', 'phone', 'page', 'limit'].map((n) => ({ name: n, in: 'query', schema: { type: 'string' } })),
        responses: { 200: { description: 'Page of farmers' } },
      },
    },
    '/v1/farmers/{id}': {
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      get: { tags: ['Farmers'], summary: 'Get one farmer', security: bearerJwt, responses: { 200: { description: 'Farmer and farm' }, 404: err('Not found') } },
      patch: { tags: ['Farmers'], summary: 'Update (audited; data manager / super admin)', security: bearerJwt, description: 'Send `phone: null` to remove the phone (a `contactVia` must remain). `sharedPhone` can be corrected by hand here.', requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { name: { type: 'string' }, phone: { type: 'string', nullable: true }, contactVia: { $ref: '#/components/schemas/ContactVia' }, sharedPhone: { type: 'boolean' }, inclusion: { $ref: '#/components/schemas/Inclusion' }, state: { type: 'string' }, lga: { type: 'string' }, ward: { type: 'string' }, community: { type: 'string' } } } } } }, responses: { 200: { description: 'Updated' }, 400: err('Invalid phone, or a farmer would be left with no phone and no contact person') } },
    },
    '/v1/farmers/{id}/review': {
      post: {
        tags: ['Farmers'], summary: 'Approve or reject a pending/duplicate record', security: bearerJwt,
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['decision'], properties: { decision: { type: 'string', enum: ['approve', 'reject'] }, note: { type: 'string' } } } } } },
        responses: { 200: { description: 'Reviewed' }, 409: err('Invalid state, or an active record with the same name, LGA and phone already exists') },
      },
    },
    '/v1/farmers/{id}/field-verification': {
      post: {
        tags: ['Farmers'], summary: 'Record a field verification outcome', security: bearerJwt,
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Evidence status recalculated' }, 409: err('Rejected record or consent withdrawn') },
      },
    },
    '/v1/farmers/{id}/consent-withdrawal': {
      post: {
        tags: ['Farmers'], summary: 'Withdraw a farmer\'s consent (staff)', security: bearerJwt,
        description: 'Sets `consentStatus: withdrawn`. The record is immediately hidden from partner verification, cannot be approved, enriched or field-verified, and the change is audited (the free-text reason is stored on the record, never in the audit log). Erasure is a manual super-admin task, see docs/OPERATIONS.md.',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { reason: { type: 'string', maxLength: 300 } } } } } },
        responses: { 200: { description: 'Withdrawn' }, 403: err('Role not allowed'), 409: err('Already withdrawn') },
      },
    },
    '/v1/farmers/{id}/reconsent': {
      post: {
        tags: ['Farmers'], summary: 'Record fresh consent (clears needs_reconsent or withdrawn)', security: bearerJwt,
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['consent'], properties: { consent: { $ref: '#/components/schemas/ConsentInput' } } } } } },
        responses: { 200: { description: 'Consent recorded, consentStatus valid' }, 400: err('Must use the current consent version') },
      },
    },
    '/v1/farmers/{id}/enrich': {
      post: {
        tags: ['Farmers'], summary: 'Queue geocoding/satellite enrichment (async)', security: bearerJwt,
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 202: { description: 'Queued' } },
      },
    },
    '/v1/farmers/{id}/files': {
      post: {
        tags: ['Farmers'], summary: 'Upload evidence (JPEG, PNG or PDF, max 5 MB)', security: bearerJwt,
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: { content: { 'multipart/form-data': { schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } } } } } },
        responses: { 201: { description: 'Stored privately' }, 400: err('Bad type, size or content') },
      },
    },
    '/v1/partners': {
      post: { tags: ['Partners & keys'], summary: 'Create partner (super admin)', security: bearerJwt, responses: { 201: { description: 'Created' } } },
      get: { tags: ['Partners & keys'], summary: 'List partners', security: bearerJwt, responses: { 200: { description: 'OK' } } },
    },
    '/v1/auth/agent-signup': { post: { tags: ['Auth'], summary: 'Apply to become a field agent (stays pending until a super admin approves)', requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['name', 'email', 'phone', 'state', 'lga', 'password'], properties: { name: { type: 'string' }, email: { type: 'string' }, phone: { type: 'string' }, state: { type: 'string' }, lga: { type: 'string' }, password: { type: 'string', minLength: 12 } } } } } }, responses: { 201: { description: 'Application received' }, 409: err('Email already in use') } } },
    '/v1/staff/{id}/approve': { post: { tags: ['Team'], summary: 'Approve a pending field-agent application (super admin)', security: bearerJwt, parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: { description: 'Approved' }, 409: err('Not pending') } } },
    '/v1/staff/{id}/reject': { post: { tags: ['Team'], summary: 'Reject a pending field-agent application (super admin)', security: bearerJwt, parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: { description: 'Rejected' }, 409: err('Not pending') } } },
    '/v1/auth/change-password': { post: { tags: ['Auth'], summary: 'Change your own password (also how a new team member replaces a temporary one)', security: bearerJwt, requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['currentPassword', 'newPassword'], properties: { currentPassword: { type: 'string' }, newPassword: { type: 'string', minLength: 12 } } } } } }, responses: { 200: { description: 'Updated' }, 400: err('Wrong current password, or new password too short or unchanged') } } },
    '/v1/staff': {
      get: { tags: ['Team'], summary: 'List FarmasLog team members (super admin)', security: bearerJwt, responses: { 200: { description: 'OK' } } },
      post: { tags: ['Team'], summary: 'Onboard a team member with a one-time temporary password (super admin)', security: bearerJwt, requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['name', 'email', 'role'], properties: { name: { type: 'string' }, email: { type: 'string' }, role: { type: 'string', enum: ['data_manager', 'field_agent', 'finance', 'auditor'] } } } } } }, responses: { 201: { description: 'Created; response includes the temporary password once' }, 409: err('Email already in use') } },
    },
    '/v1/staff/{id}/reset-password': { post: { tags: ['Team'], summary: 'Issue a new temporary password (super admin)', security: bearerJwt, parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: { description: 'Reset; response includes the temporary password once' } } } },
    '/v1/staff/{id}/status': { post: { tags: ['Team'], summary: 'Disable or re-enable a team member (super admin)', security: bearerJwt, parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['status'], properties: { status: { type: 'string', enum: ['active', 'disabled'] } } } } } }, responses: { 200: { description: 'Updated' } } } },
    '/v1/users': { post: { tags: ['Partners & keys'], summary: 'Create a user (super admin)', security: bearerJwt, responses: { 201: { description: 'Created' } } } },
    '/v1/partners/{partnerId}/api-keys': {
      parameters: [{ name: 'partnerId', in: 'path', required: true, schema: { type: 'string' } }],
      post: { tags: ['Partners & keys'], summary: 'Create API key (secret shown once)', security: bearerJwt, responses: { 201: { description: 'Created; response includes the key once' } } },
      get: { tags: ['Partners & keys'], summary: 'List keys (prefix only)', security: bearerJwt, responses: { 200: { description: 'OK' } } },
    },
    '/v1/api-keys/{keyId}/revoke': { post: { tags: ['Partners & keys'], summary: 'Revoke key', security: bearerJwt, parameters: [{ name: 'keyId', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: { description: 'Revoked' } } } },
    '/v1/api-keys/{keyId}/rotate': { post: { tags: ['Partners & keys'], summary: 'Rotate key with optional grace period', security: bearerJwt, parameters: [{ name: 'keyId', in: 'path', required: true, schema: { type: 'string' } }], responses: { 201: { description: 'New key issued once' } } } },
    '/v1/admin/inclusion-stats': {
      get: {
        tags: ['Reporting'], summary: 'Inclusion statistics (super admin, data manager, auditor)', security: bearerJwt,
        description: 'Counts of farmers by gender, age band and disability for funder reporting. Aggregate numbers only. Rejected and withdrawn records are not counted, and unanswered fields appear as `not_recorded`. Groups of 1 to 4 are hidden (`count: null, suppressed: true`); if only one group in a breakdown is hidden, the smallest visible group is hidden too so it cannot be worked out by subtraction. Never available to partners.',
        parameters: [
          { name: 'state', in: 'query', schema: { type: 'string' } }, { name: 'lga', in: 'query', schema: { type: 'string' } },
          { name: 'groupBy', in: 'query', schema: { type: 'string', enum: ['state', 'lga'] }, description: 'Adds `areas`: total and gender counts per state or LGA (areas under 5 farmers fully hidden).' },
        ],
        responses: { 200: { description: 'Counts' }, 403: err('Not allowed for this role') },
      },
    },
    '/v1/admin/consent-details': {
      get: { tags: ['Reporting'], summary: 'Consent contact details (super admin, data manager, auditor)', security: bearerJwt, description: 'The six details printed in the consent text, each with its `source` (`saved` | `default` | `missing`).', responses: { 200: { description: 'Details, plus `incomplete` and `missingPlaceholders`' }, 403: err('Not allowed for this role') } },
      put: {
        tags: ['Reporting'], summary: 'Edit consent contact details (super admin only, audited)', security: bearerJwt,
        description: 'Send only the keys to change. An empty string removes the saved value (falls back to the environment variable or default). New consents use the new text; consents already recorded keep the hash of the text the farmer saw.',
        requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { registeredAddress: { type: 'string' }, email: { type: 'string' }, phone: { type: 'string' }, whatsapp: { type: 'string' }, retention: { type: 'string' }, hosting: { type: 'string' } } } } } },
        responses: { 200: { description: 'Updated details and the keys that changed' }, 400: err('Invalid value'), 403: err('Only a super admin can edit') },
      },
    },
    '/v1/admin/consent-texts': {
      get: { tags: ['Consent wording'], summary: 'List consent wordings (super admin, data manager, auditor)', security: bearerJwt, description: 'Every version with its status (`draft` | `published`), the languages that have reviewed text, and which one is `current`. The wording built into the system is listed as `builtIn`.', responses: { 200: { description: 'Versions, `current`, `hasDraft`' }, 403: err('Not allowed for this role') } },
      post: { tags: ['Consent wording'], summary: 'Start a new draft (super admin, audited)', security: bearerJwt, description: 'Copies the English text now in use. Only one draft can be open at a time. `version` is optional (`consent-v2`, `consent-v3`, ...); the next free number is used when omitted.', requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { version: { type: 'string', example: 'consent-v2' }, notes: { type: 'string' } } } } } }, responses: { 201: { description: 'The draft' }, 409: err('A draft is already open, or the version exists') } },
    },
    '/v1/admin/consent-texts/{version}': {
      parameters: [{ name: 'version', in: 'path', required: true, schema: { type: 'string' } }],
      get: { tags: ['Consent wording'], summary: 'One version: all texts, plus a preview', security: bearerJwt, parameters: [{ name: 'lang', in: 'query', schema: { type: 'string' } }], description: '`preview` is how a farmer would see it today (contact details filled in; `incomplete` lists any that are still missing).', responses: { 200: { description: 'Version' }, 404: err('No such version') } },
      delete: { tags: ['Consent wording'], summary: 'Discard a draft (super admin, audited)', security: bearerJwt, responses: { 204: { description: 'Discarded' }, 409: err('Published versions cannot be removed') } },
    },
    '/v1/admin/consent-texts/{version}/{language}': {
      parameters: [{ name: 'version', in: 'path', required: true, schema: { type: 'string' } }, { name: 'language', in: 'path', required: true, schema: { type: 'string', enum: ['en', 'ha', 'yo', 'ig', 'tiv', 'pcm'] } }],
      put: { tags: ['Consent wording'], summary: 'Save the text for one language in a draft (super admin, audited)', security: bearerJwt, description: 'Body: `title`, `sections[{heading, body}]`, `agreementsIntro`, `agreements{core, partnerSharing, mediaStorage}`, `readAloud`, `agentNote`. Only {{registeredAddress}}, {{email}}, {{phone}}, {{whatsapp}}, {{retention}}, {{hosting}} may be used as placeholders. For a non-English language add `reviewed: true` and `reviewedBy` once a person has translated and back-translated it; until then farmers who choose that language are shown English. The audit entry records the version and language, not the text.', responses: { 200: { description: 'Updated version' }, 400: err('Invalid text or unknown placeholder'), 409: err('Version is published') } },
      delete: { tags: ['Consent wording'], summary: 'Remove a non-English language from a draft (super admin)', security: bearerJwt, responses: { 200: { description: 'Updated version' }, 400: err('English cannot be removed'), 409: err('Version is published') } },
    },
    '/v1/admin/consent-texts/{version}/publish': {
      post: { tags: ['Consent wording'], summary: 'Publish a draft (super admin, audited)', security: bearerJwt, parameters: [{ name: 'version', in: 'path', required: true, schema: { type: 'string' } }], description: 'Makes this the wording for all new consents and freezes it. `reconsent` is required: `none` leaves existing farmers as they are; `flag` marks farmers whose consent is `valid` on an older wording as `needs_reconsent` (withdrawn stays withdrawn). Refused with `422 INCOMPLETE_DETAILS` (and `details.missing`) while any contact detail used by a ready language is still blank, and with `422 ENGLISH_REQUIRED` without English text.', requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['reconsent'], properties: { reconsent: { type: 'string', enum: ['none', 'flag'] } } } } } }, responses: { 200: { description: 'Published version and `flaggedCount`' }, 422: err('Details missing') } },
    },
    '/v1/admin/pages': { get: { tags: ['Website pages'], summary: 'List the privacy notice and terms (super admin, data manager, auditor)', security: bearerJwt, responses: { 200: { description: 'Pages with published version and whether there are unpublished changes' } } } },
    '/v1/admin/pages/{slug}': {
      parameters: [{ name: 'slug', in: 'path', required: true, schema: { type: 'string', enum: ['privacy', 'terms'] } }],
      get: { tags: ['Website pages'], summary: 'Page for editing', security: bearerJwt, description: 'The saved draft, else the published text, else starter wording (`isStarter: true`). `preview` has the contact details filled in.', responses: { 200: { description: 'Page' } } },
      put: { tags: ['Website pages'], summary: 'Save the draft (super admin, audited)', security: bearerJwt, requestBody: { content: { 'application/json': { schema: { type: 'object', required: ['title', 'sections'], properties: { title: { type: 'string' }, sections: { type: 'array', items: { type: 'object', properties: { heading: { type: 'string' }, body: { type: 'string' } } } } } } } } }, responses: { 200: { description: 'Page' }, 400: err('Invalid text or placeholder') } },
    },
    '/v1/admin/pages/{slug}/publish': { post: { tags: ['Website pages'], summary: 'Publish the saved draft as the next version (super admin, audited)', security: bearerJwt, parameters: [{ name: 'slug', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: { description: 'Page, now live' }, 409: err('Nothing saved to publish'), 422: err('Contact details used by the page are missing') } } },
    '/v1/reference/pages/{slug}': { get: { tags: ['Reference'], summary: 'Published privacy notice or terms (public)', parameters: [{ name: 'slug', in: 'path', required: true, schema: { type: 'string', enum: ['privacy', 'terms'] } }], responses: { 200: { description: 'Title, sections, version and date, with contact details filled in' }, 404: err('Not published yet') } } },
    '/v1/usage': { get: { tags: ['Reporting'], summary: 'Usage by partner, plan and period', security: bearerJwt, responses: { 200: { description: 'OK' } } } },
    '/v1/verification-logs': { get: { tags: ['Reporting'], summary: 'Verification request log', security: bearerJwt, responses: { 200: { description: 'OK' } } } },
    '/v1/audit-logs': { get: { tags: ['Reporting'], summary: 'Audit trail (admin, auditor)', security: bearerJwt, responses: { 200: { description: 'OK' } } } },
    '/v1/webhooks/paystack': {
      post: {
        tags: ['Webhooks'], summary: 'Paystack events (signature verified, idempotent)',
        description: 'Verifies `x-paystack-signature` (HMAC-SHA512) against the raw body. Duplicate events are acknowledged without reprocessing.',
        responses: { 200: { description: 'Accepted' }, 401: err('Bad signature') },
      },
    },
  },
  components: {
    securitySchemes: {
      apiKey: { type: 'http', scheme: 'bearer', description: 'Partner API key, e.g. sk_test_ab12cd34_...' },
      jwt: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
    },
    schemas: {
      Error: { type: 'object', properties: { errorCode: { type: 'string' }, message: { type: 'string' }, requestId: { type: 'string' }, retryAfterSeconds: { type: 'integer' }, details: { type: 'array', items: { type: 'string' } } } },
      VerifyResult: {
        type: 'object',
        properties: {
          verificationStatus: { type: 'string', enum: ['verified', 'record_found', 'review_required'], description: "'verified' only after a field review." },
          farmaslogId: { type: 'string' },
          location: { type: 'object', properties: { state: { type: 'string' }, lga: { type: 'string' }, ward: { type: 'string', nullable: true }, community: { type: 'string', nullable: true } } },
          crop: { type: 'string' },
          reportedArea: { type: 'object', nullable: true, properties: { value: { type: 'number' }, unit: { type: 'string' } } },
          estimatedArea: { type: 'object', nullable: true },
          areaDiscrepancy: { type: 'boolean', nullable: true },
          evidenceStatus: { type: 'string', enum: ['pending', 'self_reported', 'satellite_signal', 'field_verified', 'needs_review'] },
          evidenceMessage: { type: 'string' },
          locationConfirmation: { type: 'string', enum: ['confirmed_by_field_agent', 'unconfirmed', 'not_provided'], description: 'Records are verifiable whether or not a field agent has confirmed the GPS. Apply your own policy using this and `limitations`.' },
          limitations: { type: 'array', items: { type: 'string', enum: ['location_not_confirmed_by_field_agent', 'area_self_reported'] } },
          enrichmentState: { type: 'string', enum: ['not_assessed', 'pending', 'completed', 'insufficient_imagery', 'failed'] },
          confidence: { type: 'number', nullable: true },
          lastUpdated: { type: 'string', format: 'date-time' },
          requestId: { type: 'string' },
        },
      },
      ConsentInput: {
        type: 'object', required: ['given', 'wordingVersion'],
        description: 'Send the version and language of the text that was actually shown (GET /v1/reference/consent). Unknown versions are rejected. The current version also requires `method` and `partnerSharing`. Legacy versions (console-draft-v0, qservers-form-v1) are accepted only for imports and are flagged needs_reconsent.',
        properties: {
          given: { type: 'boolean', enum: [true] },
          wordingVersion: { type: 'string', enum: ['consent-v1-draft', 'console-draft-v0', 'qservers-form-v1'] },
          language: { type: 'string', enum: ['en', 'ha', 'yo', 'ig', 'tiv', 'pcm'], default: 'en' },
          method: { type: 'string', enum: ['agent_read_aloud', 'agent_checkbox', 'self_checkbox'] },
          partnerSharing: { type: 'boolean', description: 'Second agreement box. If false the record is never returned to partners.' },
          mediaStorage: { type: 'boolean', default: false, description: 'Optional third agreement box (photos/documents).' },
        },
      },
      ConsentText: {
        type: 'object',
        properties: {
          version: { type: 'string' }, language: { type: 'string' }, textLanguage: { type: 'string', description: 'Language of the text shown. English until a reviewed translation exists.' },
          needsTranslation: { type: 'boolean' }, title: { type: 'string' },
          sections: { type: 'array', items: { type: 'object', properties: { heading: { type: 'string' }, body: { type: 'string' } } } },
          text: { type: 'string' }, agreementsIntro: { type: 'string' },
          agreements: { type: 'object', properties: { core: { type: 'string' }, partnerSharing: { type: 'string' }, mediaStorage: { type: 'string' } } },
          readAloud: { type: 'string' }, agentNote: { type: 'string' },
          incomplete: { type: 'boolean', description: 'True while placeholders such as [registered address] are unfilled.' },
          missingPlaceholders: { type: 'array', items: { type: 'string' } },
        },
      },
      ContactVia: {
        type: 'object', required: ['type'], nullable: true,
        description: 'A person who can reach the farmer. Their number is never used to look the farmer up. `phone` is required unless `type` is `agent`.',
        properties: { type: { type: 'string', enum: ['farmer', 'relative', 'cooperative_leader', 'agent'] }, name: { type: 'string' }, phone: { type: 'string' }, relationship: { type: 'string' } },
      },
      Inclusion: {
        type: 'object', description: 'Optional and voluntary. Age is a band, never a date of birth. Staff-only: never returned by /v1/verify.',
        properties: {
          gender: { type: 'string', enum: ['female', 'male', 'other', 'prefer_not_to_say'] },
          ageBand: { type: 'string', enum: ['18_24', '25_34', '35_44', '45_54', '55_64', '65_plus', 'prefer_not_to_say'] },
          disability: { type: 'string', enum: ['none', 'yes', 'prefer_not_to_say'] },
        },
      },
      RegisterFarmer: {
        type: 'object',
        required: ['name', 'state', 'lga', 'consent', 'farm'],
        description: 'Provide `phone` and/or `contactVia`: at least one is required.',
        properties: {
          name: { type: 'string' }, phone: { type: 'string' }, contactVia: { $ref: '#/components/schemas/ContactVia' }, inclusion: { $ref: '#/components/schemas/Inclusion' }, state: { type: 'string' }, lga: { type: 'string' },
          ward: { type: 'string' }, community: { type: 'string' },
          consent: { $ref: '#/components/schemas/ConsentInput' },
          farm: { type: 'object', required: ['crop'], properties: { crop: { type: 'string' }, reportedAreaHa: { type: 'number' }, location: { type: 'object', properties: { lat: { type: 'number' }, lng: { type: 'number' }, source: { type: 'string' }, accuracyMeters: { type: 'number' } } } } },
        },
      },
    },
  },
};
