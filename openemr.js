// ============================================================
// OpenEMR FHIR/REST client (Session 4.1)
//
// The app is a FRONT END to OpenEMR: one patient record lives in OpenEMR and
// this module renders/edits it. It never duplicates the clinical record into
// the KV store — the only app-side clinical pointers are client.openEmrPatientId,
// client.carePlan, and audit/activity entries (see CLAUDE.md architecture rule).
//
// Transport (approved deviation, 08/2026): OpenEMR 7.0.4's FHIR R4 API is
// read-only for clinical resources, so READS go through FHIR
// (/apis/<site>/fhir/*) while clinical WRITES (encounter, vitals, soap note,
// problem list, medications, allergies, documents) go through OpenEMR's
// standard REST API (/apis/<site>/api/*). Patient create/update is FHIR.
//
// Auth (Session 5.2): OAuth2 authorization_code + PKCE, PER USER. Each
// clinician signs in to OpenEMR as themselves; the app holds their refresh
// token server-side (emrAuth.js, encrypted at rest) and every call here runs
// under the acting user's own access token. The browser never sees a token.
// The dev-window password grant is gone from this file (build-enforced).
//
// Every FHIR/REST call is logged through the activity logger injected by
// server.js (setActivityLogger) with user, role, patientId, resource, action.
// ============================================================

// Uses Node's global fetch (Node 18+) — plays correctly with proxied
// environments where axios's env-proxy handling does not.
const config = require('./config');

const BASE_URL = (config.OPENEMR.BASE_URL || '').replace(/\/+$/, '');
const SITE = config.OPENEMR.SITE || 'default';

const fhirUrl = (path) => `${BASE_URL}/apis/${SITE}/fhir/${path.replace(/^\/+/, '')}`;
const apiUrl = (path) => `${BASE_URL}/apis/${SITE}/api/${path.replace(/^\/+/, '')}`;
const tokenUrl = () => `${BASE_URL}/oauth2/${SITE}/token`;

const REQUIRED_ENV = [
  ['OPENEMR_BASE_URL', () => BASE_URL],
  ['OPENEMR_CLIENT_ID', () => config.OPENEMR.CLIENT_ID],
  ['OPENEMR_CLIENT_SECRET', () => config.OPENEMR.CLIENT_SECRET],
  ['OPENEMR_REDIRECT_URI', () => config.OPENEMR.REDIRECT_URI],
  ['EMR_TOKEN_ENCRYPTION_KEY', () => config.OPENEMR.TOKEN_ENCRYPTION_KEY]
];
// Which required env vars are absent/blank. NAMES ONLY — never values, so this
// is safe to surface in the UI for setup diagnostics.
const missingConfig = () => REQUIRED_ENV.filter(([, read]) => !String(read() || '').trim()).map(([name]) => name);
const isConfigured = () => missingConfig().length === 0;

// ---- Activity logging (injected by server.js to avoid a require cycle) ----
let activityLogger = null;
const setActivityLogger = (fn) => { activityLogger = fn; };
const logEmrAccess = (actor, action, resource, patientId, details) => {
  if (!activityLogger || !actor) return;
  // Fire-and-forget: audit failure must never fail the clinical call itself
  Promise.resolve(activityLogger(
    actor.id, actor.name || actor.email, `emr_${action}`, `openemr:${resource}`,
    patientId || null, { role: actor.role, resource, action, ...details }
  )).catch(err => console.error('OpenEMR activity log failed:', err.message));
};

// ---- Token management (Session 5.2: PER USER, server-side only) ----
// There is no password grant and no shared service token any more. server.js
// injects a token provider backed by emrAuth.js: given the acting app user it
// returns THAT user's OpenEMR access token (minted from their own refresh
// token, obtained when they signed in to OpenEMR through authorization_code +
// PKCE). Every EMR call therefore runs as the clinician who made it, and
// OpenEMR's own audit log, note author and encounter provider say so.
//
//   provider(actor) → { accessToken, emrUser: { username, name, sub }, scopes }
//   provider.invalidate(actor) → forget the access token after a 401
//
// A user with no connected OpenEMR account gets EMR_NOT_CONNECTED (409) from
// the provider, which every route surfaces as "connect your OpenEMR account".
let tokenProvider = null;
const setTokenProvider = (fn) => { tokenProvider = fn; };
// Maps an OpenEMR provider id to the OpenEMR username an admin recorded on that
// clinician's app user record (server.js wires it to the users store).
let providerUsernameLookup = null;
const setProviderUsernameLookup = (fn) => { providerUsernameLookup = fn; };

class OpenEmrError extends Error {
  constructor(message, status, data, code) { super(message); this.name = 'OpenEmrError'; this.status = status; this.data = data; if (code) this.code = code; }
}

const tokenFor = async (actor) => {
  if (!isConfigured()) throw new OpenEmrError(`OpenEMR is not configured (missing env: ${missingConfig().join(', ')})`, 503, null, 'EMR_NOT_CONFIGURED');
  if (!tokenProvider) throw new OpenEmrError('No OpenEMR token provider is installed (server wiring)', 500, null, 'EMR_NO_TOKEN_PROVIDER');
  try {
    return await tokenProvider(actor);
  } catch (err) {
    if (err && err.code) throw new OpenEmrError(err.message, err.status || 409, null, err.code);
    throw err;
  }
};
const invalidateToken = async (actor) => {
  if (tokenProvider && tokenProvider.invalidate) await tokenProvider.invalidate(actor);
};

// ---- Low-level request with one automatic re-auth on 401 ----
// Returns { status, data } — data parsed as JSON when possible. Runs as
// `actor`: the bearer token is the acting user's own.
const rawRequest = async ({ actor, method, url, body, headers, formData }) => {
  const attempt = async () => {
    const { accessToken } = await tokenFor(actor);
    const h = { Authorization: `Bearer ${accessToken}`, ...(headers || {}) };
    let payload;
    if (formData) {
      payload = formData; // global FormData — fetch sets the multipart boundary
    } else if (body !== undefined && body !== null) {
      h['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(url, {
      method, headers: h, body: payload,
      signal: AbortSignal.timeout(30000)
    });
    let data = null;
    const text = await res.text();
    try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text.slice(0, 500) }; }
    return { status: res.status, data };
  };
  let res = await attempt();
  if (res.status === 401) { await invalidateToken(actor); res = await attempt(); }
  return res;
};


// The insurance route is gated on `user/insurance.write` / `.read` (derived
// from the path). The deployed client predates B1, so this is the expected
// failure until the owner registers a successor client — named as such.
const insuranceScopeError = (res, kind) => {
  const msg = String((res.data && (res.data.message || res.data.error)) || '');
  const acl = /Organization policy/i.test(msg);
  const e = new OpenEmrError(acl
    ? `OpenEMR's access policy does not let this user ${kind} patient insurance (HTTP ${res.status}).`
    : `The OpenEMR client this app uses does not carry the insurance ${kind} scope yet (HTTP ${res.status}). Register the successor client and swap its credentials.`, res.status, res.data);
  e.code = acl ? 'EMR_INSURANCE_ACL' : 'EMR_INSURANCE_SCOPE';
  return e;
};

const expectOk = (res, what) => {
  if (res.status >= 200 && res.status < 300) return res.data;
  const detail = res.data && (res.data.error_description || res.data.error ||
    (res.data.validationErrors && JSON.stringify(res.data.validationErrors)) ||
    (res.data.issue && JSON.stringify(res.data.issue).slice(0, 300)));
  throw new OpenEmrError(`OpenEMR ${what} failed (HTTP ${res.status}${detail ? `: ${detail}` : ''})`, res.status, res.data);
};

// Standard-API responses wrap payloads as { validationErrors, internalErrors, data }.
const unwrapApi = (payload) => (payload && typeof payload === 'object' && 'data' in payload) ? payload.data : payload;

// Flatten a FHIR searchset Bundle to its resources. Deduped by
// resourceType/id: this 7.0.4 instance returns every Encounter twice in both
// the FHIR search and the standard-API list (a join duplication, verified live
// 2026-09-04), and a search bundle never legitimately repeats a resource.
const bundleResources = (bundle) => {
  const seen = new Set();
  return ((bundle && bundle.entry) || []).map(e => e.resource).filter(r => {
    if (!r) return false;
    const key = `${r.resourceType || ''}/${r.id || ''}`;
    if (r.id && seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

// OpenEMR 7.0.4 endpoint quirks (verified against the dev instance):
//  - medical_problem.begdate: plain YYYY-MM-DD
//  - allergy.begdate: datetime "YYYY-MM-DD 00:00:00"
//  - medication endpoints: numeric pid, NOT the patient uuid
const toEmrDatetime = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) ? `${d} 00:00:00` : d;

// uuid → numeric pid cache (a pointer, not clinical data; in-memory only)
const pidCache = new Map();
// encounter uuid → numeric eid cache (same nature). The soap_note and vital
// routes key by NUMERIC pid + eid (verified against the 7.0.4 route table and
// live 2026-09-04: passing uuids is silently coerced to pid 0 / encounter 0,
// which ORPHANS the note from the encounter — the 4.1 note writes had been
// landing that way). Every note/vital call below resolves ids first.
const eidCache = new Map();

// ============================================================
// Actor-bound client: every route builds one per request so all
// EMR access is attributed to the acting user in the activity log.
// ============================================================
const forActor = (actor) => {
  const fhirGet = async (path, resource, patientId, what) => {
    const res = await rawRequest({ actor, method: 'GET', url: fhirUrl(path) });
    const data = expectOk(res, what || `read ${resource}`);
    logEmrAccess(actor, 'read', resource, patientId, { path });
    return data;
  };
  const apiWrite = async (method, path, body, resource, patientId, what) => {
    const res = await rawRequest({ actor, method, url: apiUrl(path), body });
    const data = expectOk(res, what || `write ${resource}`);
    logEmrAccess(actor, 'write', resource, patientId, { path });
    return unwrapApi(data);
  };
  // The medication endpoints key by numeric pid, not uuid — resolve once.
  const resolvePid = async (puuid) => {
    if (pidCache.has(puuid)) return pidCache.get(puuid);
    const res = await rawRequest({ actor, method: 'GET', url: apiUrl(`patient/${encodeURIComponent(puuid)}`) });
    const row = unwrapApi(expectOk(res, 'read patient (pid resolve)'));
    const pid = row && row.id;
    if (pid == null) throw new OpenEmrError('Could not resolve OpenEMR pid for patient uuid', 404, null);
    pidCache.set(puuid, pid);
    return pid;
  };
  // Standard-API encounter row (has eid, reason, billing_note, provider_id…).
  const getEncounterRow = async (puuid, euuid) => {
    const res = await rawRequest({ actor, method: 'GET', url: apiUrl(`patient/${encodeURIComponent(puuid)}/encounter/${encodeURIComponent(euuid)}`) });
    const data = expectOk(res, 'read encounter');
    logEmrAccess(actor, 'read', 'encounter', puuid, { euuid });
    const payload = unwrapApi(data);
    const row = Array.isArray(payload) ? payload[0] || null : payload || null;
    if (row && row.eid != null) eidCache.set(euuid, row.eid);
    return row;
  };
  const resolveEid = async (puuid, euuid) => {
    if (/^\d+$/.test(String(euuid))) return Number(euuid);
    if (eidCache.has(euuid)) return eidCache.get(euuid);
    const row = await getEncounterRow(puuid, euuid);
    if (!row || row.eid == null) throw new OpenEmrError('Could not resolve OpenEMR encounter id for encounter uuid', 404, null);
    return row.eid;
  };
  // POST an appointment. Like soap_note / encounter PUT / allergy, OpenEMR
  // can answer this HTTP 200 carrying a validationErrors map and write
  // nothing (verified live 2026-09-11: a pc_aid that does not resolve to an
  // authorized provider is refused this way, not with an error status), so
  // the body is checked here rather than the status code. Without this the
  // caller only ever saw "OpenEMR did not return an appointment id" with no
  // way to tell a bad provider id from any other cause.
  const postAppointmentRow = async (pid, puuid, fields, what) => {
    const res = await rawRequest({ actor, method: 'POST', url: apiUrl(`patient/${pid}/appointment`), body: fields });
    const data = expectOk(res, what || 'create appointment');
    const body = data && typeof data === 'object' ? data : {};
    const ve = body.validationErrors;
    const hasErrors = Array.isArray(ve) ? ve.length > 0 : !!(ve && Object.keys(ve).length);
    if (hasErrors) {
      throw new OpenEmrError(`OpenEMR rejected the appointment: ${JSON.stringify(ve).slice(0, 300)}`, 422, body);
    }
    logEmrAccess(actor, 'write', 'appointment', puuid, { path: `patient/${pid}/appointment` });
    const row = unwrapApi(data);
    const eid = row && (row.id ?? row.pc_eid);
    // OpenEMR's appointment validator can also answer with its complaints as a
    // bare map (e.g. a required pc_facility missing) rather than under
    // validationErrors. Whatever came back is named, so the next failure says
    // its own cause instead of only "no id".
    if (eid == null) {
      const said = body && Object.keys(body).length ? `: ${JSON.stringify(body).slice(0, 300)}` : ' (empty response)';
      throw new OpenEmrError(`OpenEMR did not accept the appointment${said}`, 502, row);
    }
    return String(eid);
  };

  return {
    // ---- FHIR reads ----
    async searchPatients(params) {
      const q = new URLSearchParams(params || {}).toString();
      const bundle = await fhirGet(`Patient${q ? `?${q}` : ''}`, 'Patient', null, 'search Patient');
      return bundleResources(bundle);
    },
    async getPatient(puuid) {
      return fhirGet(`Patient/${encodeURIComponent(puuid)}`, 'Patient', puuid);
    },
    // The chart's own record number. The standard API row carries both the
    // internal pid and pubpid (the "Patient ID" OpenEMR shows on the chart);
    // FHIR does not reliably expose either, so this reads the standard row.
    async getRecordNumber(puuid) {
      const res = await rawRequest({ actor, method: 'GET', url: apiUrl(`patient/${encodeURIComponent(puuid)}`) });
      const row = unwrapApi(expectOk(res, 'read patient (record number)'));
      logEmrAccess(actor, 'read', 'patient', puuid, { field: 'record_number' });
      const r = Array.isArray(row) ? row[0] || null : row || null;
      if (r && r.id != null) pidCache.set(puuid, r.id);
      return { pid: r && r.id != null ? r.id : null, pubpid: r ? r.pubpid : null };
    },
    async getProblems(puuid) {
      return bundleResources(await fhirGet(`Condition?patient=${encodeURIComponent(puuid)}`, 'Condition', puuid));
    },
    async getAllergies(puuid) {
      return bundleResources(await fhirGet(`AllergyIntolerance?patient=${encodeURIComponent(puuid)}`, 'AllergyIntolerance', puuid));
    },
    async getMedicationRequests(puuid) {
      return bundleResources(await fhirGet(`MedicationRequest?patient=${encodeURIComponent(puuid)}`, 'MedicationRequest', puuid));
    },
    async getEncounters(puuid) {
      return bundleResources(await fhirGet(`Encounter?patient=${encodeURIComponent(puuid)}`, 'Encounter', puuid));
    },
    async getCarePlans(puuid) {
      return bundleResources(await fhirGet(`CarePlan?patient=${encodeURIComponent(puuid)}`, 'CarePlan', puuid));
    },
    async getDocumentReferences(puuid) {
      return bundleResources(await fhirGet(`DocumentReference?patient=${encodeURIComponent(puuid)}`, 'DocumentReference', puuid));
    },
    async getVitalObservations(puuid) {
      return bundleResources(await fhirGet(
        `Observation?patient=${encodeURIComponent(puuid)}&category=vital-signs`, 'Observation', puuid));
    },
    async getPractitioners() {
      return bundleResources(await fhirGet('Practitioner', 'Practitioner', null));
    },

    // ---- Session 4.12 Scope J — the rest of the patient-scoped FHIR reads ----
    //
    // READS ONLY, and that is a decision rather than an omission. On 8.4 the
    // FHIR API is read-only for clinical resources (the finding this whole
    // transport is shaped around), so a write for any of these would have to
    // go through the standard API or a patch route — a separate decision, per
    // resource, that nothing has asked for yet. Adding a write here that
    // silently no-ops is the trap this repo has already paid for six times.
    //
    // EVERY ONE OF THESE MAY 403 OR 404 ON THIS INSTANCE, and the two mean
    // different things: 403 is the org-level ACL (the Phase 8.6 class of
    // problem, fixed by widening a group), 404 is a route 8.4 does not serve
    // at all. Neither is "the patient has none". The callers carry that
    // distinction to the screen rather than rendering an empty list, because
    // an empty result is not a diagnosis.
    // ---- B1 Scope C: patient insurance through the STANDARD REST route ----
    // OpenEMR 8.4: POST/PUT /api/patient/:puuid/insurance, validated by
    // src/Validators/CoverageValidator.php. FHIR Coverage is read-only on 8.4.
    // A refused row answers HTTP 200 with a validationErrors map and writes
    // nothing (InsuranceRestController::post → handleProcessingResult(…, 200)),
    // so the BODY is checked, never the status code. The route needs
    // `user/insurance.write`, which the deployed client may not carry; a 401
    // here is reported as that, by name, never as "OpenEMR is down".
    async listInsuranceCompanies() {
      const res = await rawRequest({ actor, method: 'GET', url: apiUrl('insurance_company') });
      if (res.status === 401 || res.status === 403) throw insuranceScopeError(res, 'read');
      const rows = unwrapApi(expectOk(res, 'read insurance companies'));
      logEmrAccess(actor, 'read', 'insurance_company', null, {});
      return (Array.isArray(rows) ? rows : []).map(r => ({ id: r.id != null ? String(r.id) : null, name: r.name || '', cmsId: r.cms_id || null, inactive: String(r.inactive || '0') === '1' }))
        .filter(r => r.id);
    },
    async listPatientInsurance(puuid) {
      const res = await rawRequest({ actor, method: 'GET', url: apiUrl(`patient/${encodeURIComponent(puuid)}/insurance`) });
      if (res.status === 401 || res.status === 403) throw insuranceScopeError(res, 'read');
      const rows = unwrapApi(expectOk(res, 'read patient insurance'));
      logEmrAccess(actor, 'read', 'insurance', puuid, {});
      return Array.isArray(rows) ? rows : [];
    },
    async writePatientInsurance(puuid, row, insuranceUuid) {
      const path = insuranceUuid
        ? `patient/${encodeURIComponent(puuid)}/insurance/${encodeURIComponent(insuranceUuid)}`
        : `patient/${encodeURIComponent(puuid)}/insurance`;
      const res = await rawRequest({ actor, method: insuranceUuid ? 'PUT' : 'POST', url: apiUrl(path), body: row });
      if (res.status === 401 || res.status === 403) throw insuranceScopeError(res, 'write');
      const data = expectOk(res, 'write patient insurance');
      const ve = data && data.validationErrors;
      if (ve && (Array.isArray(ve) ? ve.length : Object.keys(ve).length)) {
        throw new OpenEmrError(`OpenEMR rejected the insurance row: ${JSON.stringify(ve).slice(0, 400)}`, 422, data);
      }
      const out = unwrapApi(data);
      const saved = Array.isArray(out) ? out[0] : out;
      if (!saved || !saved.uuid) throw new OpenEmrError('OpenEMR did not return the insurance row it saved', 502, data);
      logEmrAccess(actor, 'write', 'insurance', puuid, { type: row.type });
      return saved;
    },
    async getCoverage(puuid) {
      return bundleResources(await fhirGet(`Coverage?patient=${encodeURIComponent(puuid)}`, 'Coverage', puuid));
    },
    async getImmunizations(puuid) {
      return bundleResources(await fhirGet(`Immunization?patient=${encodeURIComponent(puuid)}`, 'Immunization', puuid));
    },
    async getCareTeams(puuid) {
      return bundleResources(await fhirGet(`CareTeam?patient=${encodeURIComponent(puuid)}`, 'CareTeam', puuid));
    },
    async getRelatedPersons(puuid) {
      return bundleResources(await fhirGet(`RelatedPerson?patient=${encodeURIComponent(puuid)}`, 'RelatedPerson', puuid));
    },
    async getGoals(puuid) {
      return bundleResources(await fhirGet(`Goal?patient=${encodeURIComponent(puuid)}`, 'Goal', puuid));
    },
    async getDevices(puuid) {
      return bundleResources(await fhirGet(`Device?patient=${encodeURIComponent(puuid)}`, 'Device', puuid));
    },
    async getMedia(puuid) {
      return bundleResources(await fhirGet(`Media?patient=${encodeURIComponent(puuid)}`, 'Media', puuid));
    },
    async getQuestionnaireResponses(puuid) {
      return bundleResources(await fhirGet(`QuestionnaireResponse?patient=${encodeURIComponent(puuid)}`, 'QuestionnaireResponse', puuid));
    },
    async getProcedures(puuid) {
      return bundleResources(await fhirGet(`Procedure?patient=${encodeURIComponent(puuid)}`, 'Procedure', puuid));
    },

    // ---- FHIR Patient create/update (the link step) ----
    async createPatient(fhirPatient) {
      const res = await rawRequest({ actor, method: 'POST', url: fhirUrl('Patient'), body: fhirPatient });
      const data = expectOk(res, 'create Patient');
      // 7.0.4 quirk (verified live): the FHIR Patient POST does NOT echo the
      // created resource — it returns {"pid":N,"uuid":"..."}. Accept that, the
      // spec-shaped {id}, and the standard-API {data:{...}} wrapper, so the
      // link step works regardless of which shape the instance returns.
      const body = (data && typeof data === 'object' && data.data && typeof data.data === 'object') ? data.data : data;
      const puuid = body && (body.uuid || body.id || null);
      if (!puuid) {
        throw new OpenEmrError(
          `OpenEMR created the patient but returned no id (response keys: ${body && typeof body === 'object' ? Object.keys(body).join(', ') || 'none' : typeof body})`,
          res.status, data);
      }
      logEmrAccess(actor, 'write', 'Patient', puuid, { op: 'create' });
      // Normalize so callers can always read `.id` (the FHIR-shaped contract).
      return { ...body, id: puuid };
    },

    // ---- Standard-API clinical writes ----
    // OpenEMR wraps write responses as {validationErrors, internalErrors, data}.
    // The encounter POST requires pc_catid/facility/pos fields (verified on the
    // dev instance); defaults are env-overridable and pos_code 12 = Home, which
    // is what a home-visit practice wants.
    async createEncounter(puuid, fields) {
      const body = {
        pc_catid: config.OPENEMR.ENCOUNTER_CATEGORY,
        // facility_id (WHERE CARE HAPPENED) and pos_code are NOT defaulted
        // here. They are resolved from the PATIENT's facility assignment by the
        // caller and arrive in `fields`. A global default is exactly what puts
        // POS 12 on a Hickory Log claim, silently, the day that facility opens.
        // billing_facility is the practice's business address, which IS global.
        billing_facility: config.OPENEMR.BILLING_FACILITY_ID,
        sensitivity: 'normal',
        // The encounter's provider is the CLINICIAN WHO SAW THE PATIENT, taken
        // from the actor this client was built for. It used to be
        // config.OPENEMR.PROVIDER_ID unconditionally, which meant every
        // encounter for every patient carried the same id: a visit signed by
        // one clinician read provider 1 on the encounter and the correct
        // provider on its own charge, so the chart disagreed with the claim it
        // produced (shadow-data audit, 2026-09-08, G7).
        //
        // Resolved here rather than at each call site so a route added later
        // cannot reintroduce it by forgetting to pass one. The config value is
        // a last resort only: documenting a visit is never blocked on admin
        // setup, and sign-and-close already refuses to post charges (with a
        // named warning) when the clinician has no provider id on file.
        provider_id: (actor && actor.openEmrProviderId) || config.OPENEMR.PROVIDER_ID,
        ...fields
      };
      const row = await apiWrite('POST', `patient/${encodeURIComponent(puuid)}/encounter`, body, 'encounter', puuid);
      if (!row || (Array.isArray(row) && !row.length)) {
        throw new OpenEmrError('OpenEMR rejected the encounter (empty payload — check required fields)', 422, row);
      }
      // The create response carries both ids; remember the numeric one so the
      // note/vital writes that follow need no extra round-trip.
      if (row.euuid && row.eid != null) eidCache.set(row.euuid, row.eid);
      return row;
    },
    getEncounterRow,
    resolveEid,
    // Vitals + SOAP notes key by NUMERIC pid/eid (see eidCache note above).
    async addVitals(puuid, encounterUuid, vitals) {
      const [pid, eid] = await Promise.all([resolvePid(puuid), resolveEid(puuid, encounterUuid)]);
      return apiWrite('POST', `patient/${pid}/encounter/${eid}/vital`, vitals, 'vital', puuid);
    },
    // Returns { sid, fid } — sid is the form_soap row id needed to update the
    // note later (the GFC structured note is regenerated in place).
    async addSoapNote(puuid, encounterUuid, note) {
      const [pid, eid] = await Promise.all([resolvePid(puuid), resolveEid(puuid, encounterUuid)]);
      const res = await rawRequest({ actor, method: 'POST', url: apiUrl(`patient/${pid}/encounter/${eid}/soap_note`), body: note });
      const data = expectOk(res, 'write soap_note');
      logEmrAccess(actor, 'write', 'soap_note', puuid, { eid });
      const body = unwrapApi(data) || {};
      // 7.0.4 answers HTTP 200 with a validation map (e.g. {"plan":{"LengthBetween::TOO_SHORT":…}})
      // when a section fails validation — no sid means NO note was written.
      if (body.sid == null) {
        throw new OpenEmrError(`OpenEMR rejected the SOAP note (${JSON.stringify(body).slice(0, 200)})`, 422, body);
      }
      return { sid: String(body.sid), fid: body.fid != null ? String(body.fid) : null };
    },
    async updateSoapNote(puuid, encounterUuid, sid, note) {
      const [pid, eid] = await Promise.all([resolvePid(puuid), resolveEid(puuid, encounterUuid)]);
      return apiWrite('PUT', `patient/${pid}/encounter/${eid}/soap_note/${encodeURIComponent(sid)}`, note, 'soap_note', puuid, 'update soap_note');
    },
    // One SOAP-note row by its form_soap id — the precise read (the single-row
    // query filters on encounter AND id).
    async getSoapNote(puuid, encounterUuid, sid) {
      const [pid, eid] = await Promise.all([resolvePid(puuid), resolveEid(puuid, encounterUuid)]);
      const res = await rawRequest({ actor, method: 'GET', url: apiUrl(`patient/${pid}/encounter/${eid}/soap_note/${encodeURIComponent(sid)}`) });
      if (res.status === 404) return null;
      const data = expectOk(res, 'read soap_note');
      logEmrAccess(actor, 'read', 'soap_note', puuid, { eid, sid: String(sid) });
      const row = unwrapApi(data);
      return Array.isArray(row) ? row[0] || null : row || null;
    },
    // All SOAP-note rows on an encounter. CAUTION (7.0.4 quirk, verified live
    // 2026-09-04): the list query joins `forms` to `form_soap` on form_id
    // WITHOUT a formdir filter, so a non-SOAP form row on this encounter whose
    // form_id collides with another encounter's form_soap id leaks that other
    // note into the list (and rows can duplicate). Callers must prefer the
    // sids they recorded (getSoapNote) and treat this list as a hint only.
    async getSoapNotes(puuid, encounterUuid) {
      const [pid, eid] = await Promise.all([resolvePid(puuid), resolveEid(puuid, encounterUuid)]);
      const res = await rawRequest({ actor, method: 'GET', url: apiUrl(`patient/${pid}/encounter/${eid}/soap_note`) });
      if (res.status === 404) return []; // 7.0.4 answers 404 (empty body) when the encounter has no notes yet
      const data = expectOk(res, 'read soap_note');
      logEmrAccess(actor, 'read', 'soap_note', puuid, { eid });
      const rows = unwrapApi(data);
      const seen = new Map();
      for (const r of Array.isArray(rows) ? rows : []) if (r && r.id != null && !seen.has(String(r.id))) seen.set(String(r.id), r);
      return [...seen.values()];
    },
    // Whole-instance encounter feed (FHIR search without a patient filter) for
    // the staff coding queue — one call instead of one per patient.
    async getAllEncounters(maxPages = 10) {
      const out = [];
      let path = 'Encounter?_count=200';
      for (let i = 0; i < maxPages && path; i++) {
        const bundle = await fhirGet(path, 'Encounter', null, 'search Encounter (all)');
        out.push(...bundleResources(bundle));
        const next = ((bundle && bundle.link) || []).find(l => l.relation === 'next');
        path = next && next.url ? next.url.replace(/^.*\/fhir\//, '') : null;
      }
      return out;
    },
    async addProblem(puuid, problem) {
      return apiWrite('POST', `patient/${encodeURIComponent(puuid)}/medical_problem`, problem, 'medical_problem', puuid);
    },
    async updateProblem(puuid, problemUuid, problem) {
      return apiWrite('PUT', `patient/${encodeURIComponent(puuid)}/medical_problem/${encodeURIComponent(problemUuid)}`, problem, 'medical_problem', puuid);
    },
    async getProblemRows(puuid) {
      const res = await rawRequest({ actor, method: 'GET', url: apiUrl(`patient/${encodeURIComponent(puuid)}/medical_problem`) });
      const data = expectOk(res, 'read medical_problem');
      logEmrAccess(actor, 'read', 'medical_problem', puuid, {});
      return unwrapApi(data) || [];
    },
    async getMedicationRows(puuid) {
      const pid = await resolvePid(puuid);
      const res = await rawRequest({ actor, method: 'GET', url: apiUrl(`patient/${pid}/medication`) });
      if (res.status === 404) return []; // empty med list answers 404 (see getPatientAppointmentRows)
      const data = expectOk(res, 'read medication');
      logEmrAccess(actor, 'read', 'medication', puuid, {});
      return unwrapApi(data) || [];
    },
    async addMedication(puuid, med) {
      const pid = await resolvePid(puuid);
      return apiWrite('POST', `patient/${pid}/medication`,
        { ...med, begdate: toEmrDatetime(med.begdate) }, 'medication', puuid);
    },
    async updateMedication(puuid, medUuid, med) {
      const pid = await resolvePid(puuid);
      return apiWrite('PUT', `patient/${pid}/medication/${encodeURIComponent(medUuid)}`,
        { ...med, begdate: toEmrDatetime(med.begdate), enddate: toEmrDatetime(med.enddate) }, 'medication', puuid);
    },
    // BEGDATE IS A PLAIN DATE HERE, not a datetime. This route rejects
    // "YYYY-MM-DD 00:00:00" with `begdate must be a valid date` while storing
    // the value back as a datetime, so the shape it emits is not the shape it
    // accepts. The old code ran begdate through toEmrDatetime (per a 7.0.4-era
    // note) and every allergy write was refused.
    //
    // And it was refused SILENTLY: the route answers HTTP 200 with a
    // validationErrors map and `data: []`, which unwrapApi turns into an empty
    // array and nothing throws. Same trap as the soap_note and encounter PUT
    // writes, so this checks the body rather than the status code.
    // Verified live 2026-09-08: datetime refused, plain date accepted and
    // readable back as FHIR AllergyIntolerance.
    async addAllergy(puuid, allergy) {
      const body = { ...allergy };
      if (body.begdate) body.begdate = String(body.begdate).slice(0, 10);
      const res = await rawRequest({ actor, method: 'POST', url: apiUrl(`patient/${encodeURIComponent(puuid)}/allergy`), body });
      const data = expectOk(res, 'write allergy');
      const invalid = data && data.validationErrors;
      if (invalid && (Array.isArray(invalid) ? invalid.length : Object.keys(invalid).length)) {
        throw new OpenEmrError(`OpenEMR rejected the allergy: ${JSON.stringify(invalid)}`, 422, data);
      }
      const row = unwrapApi(data);
      if (!row || (Array.isArray(row) && !row.length)) {
        throw new OpenEmrError('OpenEMR accepted the allergy request but wrote no row', 422, data);
      }
      logEmrAccess(actor, 'write', 'allergy', puuid, {});
      return row;
    },

    // ---- Appointments (Session 4.2) ----
    // OpenEMR is the ONLY appointment ledger. 7.0.4 quirks (verified against
    // the dev instance): every appointment endpoint keys by NUMERIC pid (the
    // POST rejects uuids with "pid must be for a valid patient"), and the API
    // is create/delete only — no PUT/PATCH in any shape, FHIR Appointment is
    // read-only. Reschedule/cancel therefore go through swapAppointment()
    // below (tombstone swap, approved 08/2026).
    async getPractitionerRows() {
      const res = await rawRequest({ actor, method: 'GET', url: apiUrl('practitioner') });
      const data = expectOk(res, 'read practitioner');
      logEmrAccess(actor, 'read', 'practitioner', null, {});
      return unwrapApi(data) || [];
    },
    // Whole-calendar read — the conflict check and the admin unified view both
    // work from this live list (availability is never modeled app-side).
    async listAppointmentRows() {
      const res = await rawRequest({ actor, method: 'GET', url: apiUrl('appointment') });
      const data = expectOk(res, 'read appointment list');
      logEmrAccess(actor, 'read', 'appointment', null, { scope: 'all' });
      return unwrapApi(data) || [];
    },
    async getPatientAppointmentRows(puuid) {
      const pid = await resolvePid(puuid);
      const res = await rawRequest({ actor, method: 'GET', url: apiUrl(`patient/${pid}/appointment`) });
      // 404 = "this patient has no appointments", not an error (verified live
      // 2026-09-06 on 8.4: pid 11 with an empty calendar answers 404 with an
      // empty body, the same quirk already handled for soap_note). Without this
      // guard a newly linked patient's Appointments tab renders a red "OpenEMR
      // error … (HTTP 404)" where the empty state belongs.
      if (res.status === 404) return [];
      const data = expectOk(res, 'read patient appointments');
      logEmrAccess(actor, 'read', 'appointment', puuid, {});
      return unwrapApi(data) || [];
    },
    // The LIST endpoints omit pc_hometext / pc_duration / pc_room (verified on
    // 7.0.4) — only this single-row GET returns the full record. Every swap
    // MUST build from it, or the original notes and location marker are lost.
    async getAppointmentRow(puuid, eid) {
      const pid = await resolvePid(puuid);
      const res = await rawRequest({ actor, method: 'GET', url: apiUrl(`patient/${pid}/appointment/${encodeURIComponent(eid)}`) });
      const data = expectOk(res, 'read appointment');
      logEmrAccess(actor, 'read', 'appointment', puuid, { eid: String(eid) });
      const payload = unwrapApi(data);
      return Array.isArray(payload) ? payload[0] || null : payload || null;
    },
    async createAppointmentRow(puuid, fields) {
      const pid = await resolvePid(puuid);
      return postAppointmentRow(pid, puuid, fields, 'create appointment');
    },
    // Tombstone swap: POST every replacement row FIRST (so a mid-swap failure
    // leaves a visible duplicate, never a lost appointment), then delete the
    // superseded row LAST. A failed tail-delete is reported as a warning, not
    // an error — the replacement rows already stand.
    async swapAppointment(puuid, oldEid, replacements) {
      const pid = await resolvePid(puuid);
      const newEids = [];
      for (const fields of replacements) {
        const eid = await postAppointmentRow(pid, puuid, fields, 'create appointment (swap)');
        newEids.push(eid);
      }
      let deleted = false; let deleteError = null;
      try {
        const res = await rawRequest({ actor, method: 'DELETE', url: apiUrl(`patient/${pid}/appointment/${encodeURIComponent(oldEid)}`) });
        expectOk(res, 'remove superseded appointment');
        deleted = true;
      } catch (e) {
        deleteError = e.message;
      }
      logEmrAccess(actor, 'write', 'appointment', puuid, { op: 'swap', oldEid: String(oldEid), newEids, deleted });
      return { newEids, deleted, deleteError };
    },

    // ============================================================
    // Session 4.5 — native 8.4 writes and the Phase 6B patched routes
    //
    // Everything below was confirmed against the live 8.4 instance on
    // 2026-09-08 with the v4 client (52 granted scopes). The 6B routes come
    // from docs/openemr-patches/8.4.0-p1 and, like soap_note and vital, key on
    // NUMERIC pid and encounter id — never uuids.
    // ============================================================

    // POST /api/prescription. Verified live: there is no
    // /api/patient/{pid}/prescription route (404); the top-level route takes
    // `patient_id` in the BODY. Replaces the 4.4 workaround that packed a sig
    // into a medication-list row title because 7.0.4 had no Rx write.
    // `encounterUuid` is optional but should always be passed from a visit:
    // without it the row stores euuid null and there is no way to tell from
    // OpenEMR which visit a prescription came from, or (since FHIR
    // MedicationRequest carries no requester either) who wrote it beyond the
    // name in the note (shadow-data audit, 2026-09-08, G6). The route wants
    // the NUMERIC eid under `encounter`; passing the uuid does not link.
    async createPrescription(puuid, rx, encounterUuid) {
      const pid = await resolvePid(puuid);
      const body = { ...rx, patient_id: pid };
      if (encounterUuid) body.encounter = await resolveEid(puuid, encounterUuid);
      const row = await apiWrite('POST', 'prescription', body,
        'prescription', puuid, 'create prescription');
      return row;
    },
    async getPrescriptions(puuid) {
      const res = await rawRequest({ actor, method: 'GET', url: apiUrl('prescription') });
      if (res.status === 404) return [];
      const data = expectOk(res, 'read prescription');
      logEmrAccess(actor, 'read', 'prescription', puuid, {});
      const rows = unwrapApi(data) || [];
      // The route is instance-wide; scope to this patient by uuid.
      return rows.filter(r => !puuid || String(r.puuid || '') === String(puuid));
    },

    // PUT an encounter. 8.4 REQUIRES `user` and `group` in the body: without
    // them it answers HTTP 200 carrying a validationErrors map and writes
    // NOTHING — the same trap as the soap_note write, so the body is checked
    // here rather than the status code. Lets 4.5 change fields (billing
    // facility, POS, reason) after create instead of only at create time.
    //
    // `user` is checked by 8.4 against its users table ("Encounter Author is
    // invalid" otherwise; seen live 2026-12-08, when the signed-in username was
    // not on the token and 'unknown' was sent). The encounter row carries no
    // author, so the encounter's own provider username (a real OpenEMR user)
    // is sent, and the signed-in username is only the fallback.
    async updateEncounter(puuid, encounterUuid, fields) {
      let current = null;
      try { current = await getEncounterRow(puuid, encounterUuid); } catch (_) { current = null; }
      const tok = await tokenFor(actor);
      // OpenEMR 8.4 refuses the PUT unless `user` is a real OpenEMR username.
      // Neither the encounter row nor the sign-in token reliably carries one
      // (live 2026-12-08: both empty), so the username is looked up, in order:
      // the encounter's own author, the signed-in user, the encounter's
      // provider in OpenEMR's practitioner list, then a configured fallback.
      const tried = [];
      let author = (current && (current.user || current.provider_username)) || null;
      if (!author) { tried.push('encounter row'); author = (tok && tok.emrUser && tok.emrUser.username) || null; }
      if (!author) { tried.push('signed-in token'); author = (actor && actor.openEmrUsername) || null; }
      if (!author) {
        tried.push('your user record (OpenEMR username blank)');
        const ids = [current && current.provider_id != null ? String(current.provider_id) : null].filter(Boolean);
        if (providerUsernameLookup) {
          for (const id of ids) {
            try { author = (await providerUsernameLookup(id)) || null; } catch (_) { author = null; }
            if (author) break;
          }
        }
        if (!author) tried.push('encounter provider\'s user record');
      }
      if (!author) {
        const pid = current && current.provider_id != null ? String(current.provider_id) : null;
        const want = [pid, actor && actor.openEmrProviderId != null ? String(actor.openEmrProviderId) : null].filter(Boolean);
        try {
          const rows = await this.getPractitionerRows();
          for (const id of want) {
            const hit = (Array.isArray(rows) ? rows : []).find(r => r && String(r.id) === id && r.username);
            if (hit) { author = String(hit.username); break; }
          }
          if (!author) tried.push('practitioner list (no username)');
        } catch (e) { tried.push(`practitioner list (${e.status || e.message})`); }
      }
      const fallbackAuthor = config.OPENEMR.ENCOUNTER_AUTHOR || process.env.OPENEMR_ENCOUNTER_AUTHOR || null;
      if (!author && fallbackAuthor) author = fallbackAuthor;
      else if (!author) tried.push('OPENEMR_ENCOUNTER_AUTHOR unset');
      if (!author) throw new OpenEmrError(`Could not tell who authored this encounter in OpenEMR, so it was not updated (tried: ${tried.join('; ')}).`, 409, null);
      const group = config.OPENEMR.ENCOUNTER_GROUP;
      const res = await rawRequest({
        actor, method: 'PUT', url: apiUrl(`patient/${encodeURIComponent(puuid)}/encounter/${encodeURIComponent(encounterUuid)}`),
        body: { user: author, group, ...fields }
      });
      const data = expectOk(res, 'update encounter');
      const body = data && typeof data === 'object' ? data : {};
      const ve = body.validationErrors;
      const hasErrors = Array.isArray(ve) ? ve.length > 0 : !!(ve && Object.keys(ve).length);
      if (hasErrors) {
        throw new OpenEmrError(`OpenEMR rejected the encounter update (${JSON.stringify(ve).slice(0, 200)})`, 422, body);
      }
      logEmrAccess(actor, 'write', 'encounter', puuid, { euuid: encounterUuid, fields: Object.keys(fields || {}) });
      return unwrapApi(data);
    },

    // Facilities that may be selected as an encounter's BILLING facility.
    // `billing_location` marks the ones OpenEMR itself allows for billing.
    async getFacilities() {
      const res = await rawRequest({ actor, method: 'GET', url: apiUrl('facility') });
      if (res.status === 404) return [];
      const data = expectOk(res, 'read facilities');
      logEmrAccess(actor, 'read', 'facility', null, {});
      return unwrapApi(data) || [];
    },

    // ---- Phase 6B: fee-sheet charges ----
    // The charge write is what makes sign-and-close reach Billing Manager.
    // `diagnoses` accepts {code, code_type} objects or bare code strings; the
    // controller normalizes both. Stored `justify` comes back X12-shaped
    // ("ICD10|E11.9:ICD10|I10:").
    async postCharge(puuid, encounterUuid, charge) {
      const [pid, eid] = await Promise.all([resolvePid(puuid), resolveEid(puuid, encounterUuid)]);
      const row = await apiWrite('POST', `patient/${pid}/encounter/${eid}/billing`, charge, 'billing', puuid, 'write charge');
      return Array.isArray(row) ? row[0] || null : row;
    },
    async getCharges(puuid, encounterUuid) {
      const [pid, eid] = await Promise.all([resolvePid(puuid), resolveEid(puuid, encounterUuid)]);
      const res = await rawRequest({ actor, method: 'GET', url: apiUrl(`patient/${pid}/encounter/${eid}/billing`) });
      if (res.status === 404) return [];
      const data = expectOk(res, 'read charges');
      logEmrAccess(actor, 'read', 'billing', puuid, { eid });
      return unwrapApi(data) || [];
    },
    // Void, never hard delete: the controller sets activity = 0 so the audit
    // trail survives. A voided row therefore drops out of getCharges (which
    // filters activity = 1) — absence from the active list IS the void.
    async voidCharge(puuid, encounterUuid, chargeId) {
      const [pid, eid] = await Promise.all([resolvePid(puuid), resolveEid(puuid, encounterUuid)]);
      const row = await apiWrite('DELETE', `patient/${pid}/encounter/${eid}/billing/${encodeURIComponent(chargeId)}`,
        undefined, 'billing', puuid, 'void charge');
      return Array.isArray(row) ? row[0] || null : row;
    },

    // ---- Phase 6B: procedure orders ----
    // `user/procedure.write` does not exist on 8.4, so orders go through this
    // patched route rather than a stock one.
    async postOrder(puuid, encounterUuid, order) {
      const [pid, eid] = await Promise.all([resolvePid(puuid), resolveEid(puuid, encounterUuid)]);
      const row = await apiWrite('POST', `patient/${pid}/encounter/${eid}/order`, order, 'order', puuid, 'write order');
      return Array.isArray(row) ? row[0] || null : row;
    },
    async getOrders(puuid, encounterUuid) {
      const [pid, eid] = await Promise.all([resolvePid(puuid), resolveEid(puuid, encounterUuid)]);
      const res = await rawRequest({ actor, method: 'GET', url: apiUrl(`patient/${pid}/encounter/${eid}/order`) });
      if (res.status === 404) return [];
      const data = expectOk(res, 'read orders');
      logEmrAccess(actor, 'read', 'order', puuid, { eid });
      return unwrapApi(data) || [];
    },
    async updateOrderStatus(puuid, encounterUuid, orderId, orderStatus) {
      const [pid, eid] = await Promise.all([resolvePid(puuid), resolveEid(puuid, encounterUuid)]);
      const row = await apiWrite('PUT', `patient/${pid}/encounter/${eid}/order/${encodeURIComponent(orderId)}`,
        { order_status: orderStatus }, 'order', puuid, 'update order status');
      return Array.isArray(row) ? row[0] || null : row;
    },

    // ---- Phase 6B: code-table search ----
    // Returns [] when the code table is empty. That is the correct answer for
    // an unloaded table, NOT an error: until the ICD-10-CM load runs this is
    // 200 with zero rows, and the caller keeps its T1/T2 sources.
    async searchCodes({ type, search, limit } = {}) {
      const term = String(search || '').trim();
      if (term.length < 2) return [];
      const q = new URLSearchParams({ search: term });
      if (type) q.set('type', String(type).toUpperCase());
      if (limit) q.set('limit', String(limit));
      const res = await rawRequest({ actor, method: 'GET', url: apiUrl(`codes?${q.toString()}`) });
      if (res.status === 404) return [];
      const data = expectOk(res, 'search codes');
      logEmrAccess(actor, 'read', 'codes', null, { type: type || 'any' });
      return unwrapApi(data) || [];
    },

    // The practice's whole CPT4/HCPCS catalog (2026-10-28), via the 6B
    // route's ?catalog=1 mode. Unlike a search, an error here is NOT folded
    // into an empty list: an empty catalog would make every code look
    // missing, so the caller must be able to tell "no rows" from "no answer".
    // An older controller answers with a "search term" validation map, which
    // is detected here by name so the admin is told to redeploy the patch.
    async listCodeCatalog({ type } = {}) {
      const q = new URLSearchParams({ catalog: '1' });
      if (type) q.set('type', String(type).toUpperCase());
      const res = await rawRequest({ actor, method: 'GET', url: apiUrl(`codes?${q.toString()}`) });
      if (res.status === 404) {
        const e = new Error('OpenEMR has no codes route. The Phase 6B patch is not installed.');
        e.code = 'CODE_CATALOG_ROUTE_MISSING';
        throw e;
      }
      // A validation map can come back on a 200 or a 400 depending on the
      // response helper, so it is read before the status check either way.
      const v = res.data && typeof res.data === 'object' && (res.data.validationErrors || res.data.validation_errors);
      if (v && typeof v === 'object' && Object.keys(v).length) {
        const e = new Error(v.search
          ? 'The OpenEMR codes route is the older version with no catalog mode. Redeploy the 6B patch (INSTALL.md, Update 2026-10-28).'
          : `OpenEMR refused the catalog read: ${JSON.stringify(v).slice(0, 200)}`);
        e.code = v.search ? 'CODE_CATALOG_ROUTE_OUTDATED' : 'CODE_CATALOG_REFUSED';
        throw e;
      }
      const data = expectOk(res, 'read code catalog');
      logEmrAccess(actor, 'read', 'codes', null, { catalog: true, type: type || 'CPT4+HCPCS' });
      return unwrapApi(data) || [];
    },

    // Signed PDFs and received records → OpenEMR patient Documents.
    //
    // 8.4 CHANGE (verified live 2026-09-06): this route is keyed by NUMERIC pid.
    // Passing the patient uuid — which is what 4.1 did, and what worked on
    // 7.0.4 — now returns 400 {"validationErrors":{"pid":["Invalid pid"]}}. Both
    // call sites swallow the error, so on 8.4 the care-plan PDFs had simply
    // stopped filing into OpenEMR (emrDocumented:false) with nothing surfaced.
    // The Drive copy is unaffected, which is why it went unnoticed.
    //
    // The upload still answers a bare `true` rather than a document id, so
    // nothing here can address what it just filed. READ-BACK now goes through
    // the Phase 6B patch's document routes (see listPatientDocuments below);
    // upstream's own reads are all dead on this instance — FHIR
    // DocumentReference answers total 0, there is no list route, and read-by-id
    // 500s on a CSRF check. The patient-facing care-plan PDF continues to be
    // served from the Drive reference on client.carePlanDocs regardless: a
    // patient's own copy should not depend on the EMR being reachable.
    // Contact details a patient corrected in the portal (owner, 2026-10-13).
    // Read the row first and send the identity fields back unchanged, because
    // the update validates the record as a whole. A 200 carrying a
    // validationErrors map wrote nothing (the silent-200 trap), so it throws.
    async updatePatientContact(puuid, contact) {
      const read = await rawRequest({ actor, method: 'GET', url: apiUrl(`patient/${encodeURIComponent(puuid)}`) });
      const cur = unwrapApi(expectOk(read, 'read patient (contact update)')) || {};
      const body = { fname: cur.fname, mname: cur.mname, lname: cur.lname, DOB: cur.DOB, sex: cur.sex };
      Object.entries(contact || {}).forEach(([k, v]) => { if (v !== undefined) body[k] = v; });
      const res = await rawRequest({ actor, method: 'PUT', url: apiUrl(`patient/${encodeURIComponent(puuid)}`), body });
      const data = expectOk(res, 'update patient contact');
      const ve = data && data.validationErrors;
      if (ve && (Array.isArray(ve) ? ve.length : Object.keys(ve).length)) {
        throw new OpenEmrError(`OpenEMR did not accept the contact update: ${JSON.stringify(ve).slice(0, 300)}`, res.status, data);
      }
      logEmrAccess(actor, 'write', 'Patient', puuid, { op: 'update_contact' });
      return true;
    },

    async uploadPatientDocument(puuid, fileName, buffer, mimeType, categoryPath) {
      const pid = await resolvePid(puuid);
      const fd = new FormData(); // global (Node 18+)
      fd.append('document', new Blob([buffer], { type: mimeType || 'application/pdf' }), fileName);
      const path = `patient/${pid}/document?path=${encodeURIComponent(categoryPath || '/Medical Record')}`;
      const res = await rawRequest({ actor, method: 'POST', url: apiUrl(path), formData: fd });
      const data = expectOk(res, 'upload document');
      logEmrAccess(actor, 'write', 'document', puuid, { fileName });
      return unwrapApi(data);
    },

    // ── Document reads (Phase 6B patch, 8.4.0-p1) ────────────────────
    //
    // FEATURE-DETECTED, not assumed. These routes only exist once the patch is
    // rebuilt and deployed, and the app has to work either side of that: before
    // the deploy the chart shows what the app itself holds, after it the EMR's
    // own documents join the list. A 404 here therefore means "not deployed
    // yet", which is a different fact from "this patient has no documents", and
    // the two are never collapsed — `supported:false` says which.
    //
    // Keyed by NUMERIC pid, like every other document route on this instance.
    // SINGULAR `document`, not `documents`: OpenEMR derives the required OAuth
    // scope from the last path segment, so a plural path would demand
    // `user/documents.read` — a scope the server does not define, which would
    // mean a new registered scope, a new OAuth client and another credential
    // swap in the deployed environment. The singular path reuses
    // `user/document.read`, already requested here and already on the v4 client.
    async listPatientDocuments(puuid) {
      const pid = await resolvePid(puuid);
      const res = await rawRequest({ actor, method: 'GET', url: apiUrl(`patient/${pid}/document`) });
      if (res.status === 404) return { supported: false, rows: [] };
      const data = expectOk(res, 'list patient documents');
      logEmrAccess(actor, 'read', 'document', puuid, {});
      return { supported: true, rows: unwrapApi(data) || [] };
    },

    // Returns { supported, doc } — never a bare null, because "the read is not
    // deployed" and "this patient has no such document" are DIFFERENT FACTS and
    // collapsing them is the mistake that cost this repo a week over the ICD-10
    // load (an empty result read as a missing code set). The patch answers a
    // missing document with a 400 validation message, so:
    //   404 → the route does not exist  → supported:false
    //   400 → the route ran, no such doc → supported:true, doc:null
    // The bytes arrive base64 in the JSON envelope — deliberate, so the route
    // uses the same response path as every other one rather than hand-managing
    // headers for a binary stream.
    async getPatientDocument(puuid, documentId) {
      const pid = await resolvePid(puuid);
      const res = await rawRequest({ actor, method: 'GET', url: apiUrl(`patient/${pid}/document/${encodeURIComponent(documentId)}`) });
      if (res.status === 404) return { supported: false, doc: null };
      if (res.status === 400) return { supported: true, doc: null };
      const data = expectOk(res, 'read patient document');
      const row = (unwrapApi(data) || [])[0];
      if (!row || !row.data) return { supported: true, doc: null };
      logEmrAccess(actor, 'read', 'document', puuid, { documentId });
      return {
        supported: true,
        doc: {
          name: row.name || `document-${documentId}`,
          mimetype: row.mimetype || 'application/octet-stream',
          buffer: Buffer.from(row.data, 'base64')
        }
      };
    }
  };
};

// Connectivity probe for the workspace sync indicator + preflight.
// Two independent facts, reported separately because they fail separately:
//   reachable  — the EMR answers its unauthenticated CapabilityStatement
//                (server up, APIs enabled, site address right)
//   connected  — THIS app user holds a live OpenEMR token (per-user, 5.2)
// The per-user half comes from the token provider's status function; a
// server-level probe cannot mint a token any more, and must not try.
let reachCache = { at: 0, value: null };
const probeReachable = async () => {
  if (Date.now() - reachCache.at < 60000 && reachCache.value) return reachCache.value;
  let value;
  try {
    const res = await fetch(fhirUrl('metadata'), { signal: AbortSignal.timeout(15000) });
    let data = null; try { data = await res.json(); } catch { /* not JSON */ }
    value = res.status === 200 && data && data.resourceType === 'CapabilityStatement'
      ? { reachable: true, fhirVersion: data.fhirVersion || null, software: (data.software && data.software.version) || null }
      : { reachable: false, error: `metadata answered HTTP ${res.status}${data && data.resourceType ? ` (${data.resourceType})` : ''}` };
  } catch (err) {
    value = { reachable: false, error: err.message };
  }
  reachCache = { at: Date.now(), value };
  return value;
};
const getStatus = async (actor) => {
  const missing = missingConfig();
  if (missing.length) return { configured: false, connected: false, reachable: false, missing };
  const reach = await probeReachable();
  let user = { connected: false, emrUser: null, grantedScopeCount: 0, missingScopes: [] };
  if (actor && tokenProvider && tokenProvider.statusFor) {
    try { user = await tokenProvider.statusFor(actor); } catch (err) { user = { connected: false, emrUser: null, error: err.message }; }
  }
  return {
    configured: true, baseUrl: BASE_URL, ...reach,
    // `connected` keeps its name for the workspace, but it now means "this
    // user is signed in to OpenEMR", not "the server holds a token".
    connected: !!user.connected, emrUser: user.emrUser || null, connectedAt: user.connectedAt || null,
    disconnectReason: user.disconnectReason || null, tokenExpiresAt: user.expiresAt || null,
    grantedScopeCount: user.grantedScopeCount || 0, requestedScopeCount: user.requestedScopeCount || 0,
    missingScopes: user.missingScopes || [],
    appointmentScopes: user.appointmentScopes, nativeWriteScopes: user.nativeWriteScopes, billingRouteScopes: user.billingRouteScopes,
    ...(reach.reachable ? {} : { error: reach.error })
  };
};

module.exports = {
  isConfigured,
  missingConfig,
  setActivityLogger,
  setTokenProvider,
  setProviderUsernameLookup,
  forActor,
  getStatus,
  invalidateToken,
  OpenEmrError,
  // exported for unit tests
  _internal: { fhirUrl, apiUrl, bundleResources, unwrapApi }
};
