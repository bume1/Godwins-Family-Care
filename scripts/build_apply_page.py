#!/usr/bin/env python3
"""Rebuild the job application inside website/pages/careers__apply.html
(owner, 2026-12-03; every role added 2026-12-04). Keeps the site's header and footer and the form's own
look (its scoped .gfc-app styles), and replaces the form itself: it now posts
to the app (POST /api/website/apply) with an optional resume, shows the
server's own answer. Caregivers (and student caregivers) also give their date
of birth, the last 4 of their SSN, citizenship or work status and driver's
licence for onboarding (owner, 2026-12-04); clinicians and liaisons do not.
Those answers are kept private: never on the pipeline sheet or in an email.

Run once from the repo root: python3 scripts/build_apply_page.py
It is idempotent: it replaces whatever sits between <main ...> and </main>.

One form serves every role. An element carrying data-roles="a b" is shown
only while one of those roles is chosen; recruiting.js decides what the server
requires and keeps, and this page asks the same questions.
"""
import re, pathlib

PAGE = pathlib.Path('website/pages/careers__apply.html')
html = PAGE.read_text()
i = html.find('<main'); i = html.find('>', i) + 1
j = html.find('</main>')
main = html[i:j]
a = main.find('<style'); b = main.find('</style>') + len('</style>')
style = main[a:b]

EXTRA_CSS = """
<style>
  .gfc-app .err-box { display:none; background:#fdecea; border:1px solid rgba(155,38,38,.35); color:#9b2626; border-radius:6px; padding:12px 14px; font-size:14px; margin:0 40px 0; }
  .gfc-app .err-box.on { display:block; }
  .gfc-app .role-pick { display:grid; grid-template-columns:1fr 1fr; gap:12px; }
  .gfc-app .role-card { display:flex; gap:10px; align-items:flex-start; border:1.5px solid var(--border); border-radius:8px; padding:14px; cursor:pointer; background:var(--white); }
  .gfc-app .role-card:has(input:checked) { border-color:var(--navy); background:#eef4f6; }
  .gfc-app .role-card strong { display:block; color:var(--navy); font-size:15px; }
  .gfc-app .role-card span { font-size:13px; color:var(--text-muted); }
  .gfc-app .file-drop { border:1.5px dashed var(--border); border-radius:8px; padding:16px; background:var(--cream); }
  .gfc-app .file-drop input { border:0; padding:0; background:transparent; }
  .gfc-app .add-row { margin-top:12px; background:transparent; border:1px dashed var(--navy); color:var(--navy); border-radius:4px; padding:9px 14px; font:600 13px 'DM Sans',sans-serif; cursor:pointer; }
  .gfc-app .ref-line { font-size:15px; color:var(--navy); font-weight:600; margin-top:14px; }
  .gfc-app .hp { position:absolute; left:-5000px; width:1px; height:1px; overflow:hidden; }
  .gfc-app [hidden] { display:none !important; }
  .gfc-app .role-group { grid-column:1 / -1; font:600 12px 'DM Sans',sans-serif; letter-spacing:.08em; text-transform:uppercase; color:var(--text-muted); margin-top:6px; }
  @media (max-width: 680px) { .gfc-app .role-pick { grid-template-columns:1fr; } .gfc-app .err-box { margin:0 20px; } }
</style>
"""

YN = '<option value="">Select</option><option>Yes</option><option>No</option>'
def sel(id_, label, req=True, hint='', roles=None, opts=None):
    r = ' <span class="req">*</span>' if req else ''
    h = f'<p class="field-hint" id="{id_}-hint">{hint}</p>' if hint else ''
    o = opts if opts is not None else YN
    return f'<div class="field"{only(roles) if roles else ""}><label for="{id_}">{label}{r}</label><select id="{id_}" name="{id_}">{o}</select>{h}</div>'
def inp(id_, label, type_='text', req=False, extra='', roles=None):
    r = ' <span class="req">*</span>' if req else ''
    return f'<div class="field"{only(roles) if roles else ""}><label for="{id_}">{label}{r}</label><input type="{type_}" id="{id_}" name="{id_}" {extra}></div>'
ALL = 'caregiver caregiver_student lpn np_primary pmhnp collaborating_physician liaison'
CARE = 'caregiver caregiver_student'
CLIN = 'lpn np_primary pmhnp'
NP = 'np_primary pmhnp'
LIC = 'lpn np_primary pmhnp collaborating_physician'
PRESC = 'np_primary pmhnp collaborating_physician'
CP = 'np_primary pmhnp collaborating_physician'
TRANSPORT = CARE + ' ' + CLIN
NOT_MD = 'caregiver caregiver_student lpn np_primary pmhnp liaison'
EMP = CLIN + ' liaison'
def only(roles): return f' data-roles="{roles}"'


FORM = f"""
<div class="gfc-app" id="gfc-app">
<div class="page">

  <div class="header">
    <div>
      <p class="header-eyebrow">Godwins Family Care LLC</p>
      <h1 id="app-title">Caregiver Application</h1>
      <p class="header-sub">Thank you for your interest in joining our team. The application takes about ten minutes. We review every application and reply within two business days.</p>
    </div>
    <span class="header-badge">Confidential</span>
  </div>

  <div class="progress-bar" id="progress-bar"></div>
  <div class="err-box" id="err-box" role="alert"></div>

  <form class="body" id="apply-form" novalidate>
    <div class="hp" aria-hidden="true"><label>Leave this empty<input type="text" name="website" tabindex="-1" autocomplete="off"></label></div>

    <!-- PAGE 1: ABOUT YOU -->
    <div class="app-page active" id="page-0">
      <div class="privacy-notice">
        <div class="privacy-icon"><svg viewBox="0 0 24 24" fill="none" stroke="#F5CD85" stroke-width="2" width="22" height="22"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg></div>
        <div>
          <p class="privacy-title">Your information is confidential.</p>
          <p class="privacy-body">It is used only to consider your application and is seen only by the GFC hiring team. Caregivers give a few onboarding details (date of birth, the last 4 of the SSN, work status and driver&rsquo;s license). These are kept private and are never shared outside the hiring team.</p>
        </div>
      </div>

      <div class="section">
        <div class="section-head"><span class="section-num">01</span><h2>Position</h2></div>
        <div class="section-body">
          <div class="role-pick">
            <p class="role-group">Home care team</p>
            <label class="role-card"><input type="radio" name="role" value="caregiver" checked><div><strong>Caregiver</strong><span>Personal Care Assistant, Home Health Aide or Certified Nursing Assistant</span></div></label>
            <label class="role-card"><input type="radio" name="role" value="caregiver_student"><div><strong>Student Caregiver</strong><span>Nursing, LPN or health sciences student working around classes</span></div></label>
            <label class="role-card"><input type="radio" name="role" value="lpn"><div><strong>Licensed Practical Nurse</strong><span>Skilled visits and continuous shifts under FNP oversight</span></div></label>
            <p class="role-group">Clinicians</p>
            <label class="role-card"><input type="radio" name="role" value="np_primary"><div><strong>Nurse Practitioner, Primary Care</strong><span>Home-based primary care, clinic visits and C&amp;P exams</span></div></label>
            <label class="role-card"><input type="radio" name="role" value="pmhnp"><div><strong>Psychiatric Mental Health NP</strong><span>In-clinic and in-home psychiatric care</span></div></label>
            <label class="role-card"><input type="radio" name="role" value="collaborating_physician"><div><strong>Collaborating Physician</strong><span>Delegating physician for our nurse practitioners (Georgia NPA)</span></div></label>
            <p class="role-group">Outreach</p>
            <label class="role-card"><input type="radio" name="role" value="liaison"><div><strong>Community Care Liaison</strong><span>Remote, part-time referral partnerships and family consultations</span></div></label>
          </div>
        </div>
      </div>

      <div class="section">
        <div class="section-head"><span class="section-num">02</span><h2>About You</h2></div>
        <div class="section-body">
          <div class="grid-3">{inp('firstName','First Name',req=True,extra='autocomplete="given-name"')}{inp('middleName','Middle Name')}{inp('lastName','Last Name',req=True,extra='autocomplete="family-name"')}</div>
          <div class="grid-2">{inp('email','Email','email',True,'autocomplete="email"')}{inp('cell','Cell Phone','tel',True,'autocomplete="tel"')}</div>
          {inp('streetAddress','Street Address',req=True,extra='autocomplete="street-address"')}
          <div class="grid-3">{inp('city','City',req=True,extra='autocomplete="address-level2"')}{inp('state','State',extra='value="GA" autocomplete="address-level1"')}{inp('zip','ZIP Code',req=True,extra='inputmode="numeric" autocomplete="postal-code"')}</div>
          <label class="attest"><input type="checkbox" id="smsOk" name="smsOk"><span>It is OK to text me about my application, including reminders for any call we schedule.</span></label>
        </div>
      </div>

      <div class="section"{only(CARE)}>
        <div class="section-head"><span class="section-num">03</span><h2>For Onboarding</h2></div>
        <div class="section-body">
          <p class="field-hint">We need these to set up your file and background check if you are hired. Only the hiring team sees them.</p>
          <div class="grid-3">{inp('dob','Date of Birth','date',True,'autocomplete="bday"')}{inp('ssnLast4','Last 4 of SSN',req=True,extra='inputmode="numeric" maxlength="4" autocomplete="off"')}{sel('citizenship','Citizenship or work status',opts='<option value="">Select</option>')}</div>
          <div class="grid-2">{sel('hasDriversLicense','Do you have a driver&rsquo;s license?')}</div>
          <div class="grid-3" id="dl-detail" hidden>{inp('dlNumber',"Driver&rsquo;s License Number",req=True,extra='autocomplete="off"')}{inp('dlState','Issuing State',req=True,extra='maxlength="2" value="GA"')}{inp('dlExpiration','Expiration Date','date')}</div>
        </div>
      </div>

      <div class="section">
        <div class="section-head"><span class="section-num">04</span><h2>Eligibility</h2></div>
        <div class="section-body">
          <div class="grid-2">{sel('adult','Are you 18 or older?')}{sel('workEligible','Are you legally authorized to work in the United States?')}</div>
          <div class="grid-2">{sel('essentialFunctions','Can you perform the essential functions of this job, with or without reasonable accommodation?', hint='Caregiving includes standing, bending and helping clients move safely.')}{sel('reliableTransport','Do you have reliable transportation to clients&rsquo; homes?', roles=TRANSPORT)}</div>
          <div class="grid-2"><div class="field"><label for="source">How did you hear about us?</label><select id="source" name="source"><option value="">Select</option></select></div>{inp('sourceOther','If other, or who referred you')}</div>
        </div>
      </div>
    </div>

    <!-- PAGE 2: AVAILABILITY AND EXPERIENCE -->
    <div class="app-page" id="page-1">
      <div class="section">
        <div class="section-head"><span class="section-num">04</span><h2>Availability</h2></div>
        <div class="section-body">
          <div class="field"{only(NOT_MD)}><label>Days you can work</label><div class="check-group" id="days"></div></div>
          <div class="grid-3">{inp('hoursFrom','Hours from','time',roles=NOT_MD)}{inp('hoursTo','Hours to','time',roles=NOT_MD)}{inp('startDate','Earliest start date','date')}</div>
          <div class="field"{only(CARE)}><label>Positions you would accept</label><div class="check-group" id="positions"></div></div>
          <div class="field"{only(EMP)}><label>Schedule you want</label><div class="check-group" id="employmentTypes"></div></div>
          <div class="grid-2">{inp('weeklyHours','Hours per week you want',roles=EMP,extra='placeholder="For example, 20"')}{sel('payPreference','W-2 employee or 1099 contractor?',req=False,roles=NP,opts='<option value="">Select</option>')}</div>
          {inp('serviceArea','Counties or areas you can cover',roles=CLIN,extra='placeholder="For example, Cobb, Fulton and Cherokee"')}
        </div>
      </div>

      <div class="section"{only('caregiver_student')}>
        <div class="section-head"><span class="section-num">05</span><h2>Your Program</h2></div>
        <div class="section-body">
          <div class="grid-3">{inp('studentSchool','School',req=True)}{inp('studentProgram','Program (for example, BSN or LPN)')}{inp('expectedGraduation','Expected graduation (month and year)')}</div>
        </div>
      </div>

      <div class="section"{only(LIC)}>
        <div class="section-head"><span class="section-num">06</span><h2>License and Credentials</h2></div>
        <div class="section-body">
          <div class="grid-3">{sel('licenseType','License type',opts='<option value="">Select</option>')}{inp('licenseState','State that issued it',req=True,extra='value="GA" maxlength="2" autocomplete="off"')}{inp('licenseNumber','License number',req=True,extra='autocomplete="off"')}</div>
          <div class="grid-3">{inp('licenseExpiration','Expiration date','date')}{inp('otherStates','Other states where you are licensed',extra='placeholder="For example, FL, SC"')}{inp('specialty','Specialty',req=True,roles='collaborating_physician')}</div>
          <div class="grid-3">{inp('npi','NPI (10 digits)',roles=PRESC,extra='inputmode="numeric" maxlength="10" autocomplete="off"')}{sel('dea','DEA registration',req=False,roles=PRESC,opts='<option value="">Select</option>')}{inp('boardCert','Board certification',extra='placeholder="For example, AANP, ANCC or ABFM"')}</div>
          <div class="grid-2">{sel('yearsExperience','Years of experience since licensure',opts='<option value="">Select</option>')}{sel('bls','Current BLS certification?',req=False,roles=CLIN)}</div>
          {sel('licenseAction','Has any professional license or certification of yours ever been revoked, suspended, restricted or placed on probation, or have you ever been excluded from Medicare or Medicaid?', hint='A yes does not automatically disqualify you. Please explain below.')}
          <div class="field"><label for="licenseActionExplain">If yes, please explain</label><textarea id="licenseActionExplain" name="licenseActionExplain" rows="2"></textarea></div>
          <p class="field-hint">We verify licenses with the issuing board during onboarding.</p>
        </div>
      </div>

      <div class="section"{only(LIC)}>
        <div class="section-head"><span class="section-num">07</span><h2>Clinical Experience</h2></div>
        <div class="section-body">
          <div class="grid-2">{sel('homeVisits','Have you made home or house-call visits?',req=False,roles=CLIN)}{sel('cpExams','Have you performed C&amp;P, IME or disability examinations?',req=False,roles=CP)}</div>
          <div class="grid-2">{sel('privateDuty','Private duty or continuous-shift nursing experience?',req=False,roles='lpn')}{sel('npaExperience','Have you served as a delegating physician under a nurse protocol agreement?',req=False,roles='collaborating_physician')}</div>
          {inp('npaCount','Current NPA commitments (how many APRNs, and where)',roles='collaborating_physician')}
        </div>
      </div>

      <div class="section"{only('liaison')}>
        <div class="section-head"><span class="section-num">08</span><h2>Outreach Experience</h2></div>
        <div class="section-body">
          {sel('referralExperience','Have you built referral relationships with care facilities or hospital discharge teams?',req=False)}
          <div class="field"><label>Facility types you have worked with</label><div class="check-group" id="partnerTypes"></div></div>
          {inp('crmTools','CRM tools you have used',extra='placeholder="For example, HubSpot or Salesforce"')}
          <div class="field"><label for="outreachSummary">Tell us about a referral relationship you built and what came of it</label><textarea id="outreachSummary" name="outreachSummary" rows="4"></textarea></div>
        </div>
      </div>

      <div class="section"{only(CARE)}>
        <div class="section-head"><span class="section-num">09</span><h2>Certification</h2></div>
        <div class="section-body">
          <div class="grid-3"><div class="field"><label for="certType">Certification</label><select id="certType" name="certType"><option value="">Select</option></select></div>{inp('certNumber','Certificate or registry number')}{inp('certExpiration','Expiration date','date')}</div>
          <p class="field-hint">We verify registry status during onboarding.</p>
        </div>
      </div>

      <div class="section">
        <div class="section-head"><span class="section-num">10</span><h2>Skills and Education</h2></div>
        <div class="section-body">
          <div class="field"><label for="otherLicenses">Other licenses, skills or training (CPR, dementia care, languages)</label><textarea id="otherLicenses" name="otherLicenses" rows="3"></textarea></div>
          <div class="field"><label>Education</label><div id="edu-list"></div><button type="button" class="add-row" id="add-edu">+ Add a school</button></div>
        </div>
      </div>

      <div class="section">
        <div class="section-head"><span class="section-num">07</span><h2>Resume</h2></div>
        <div class="section-body">
          <div class="file-drop">
            <label for="resume" style="display:block;font-weight:600;color:var(--navy);margin-bottom:6px">Upload your resume or CV (optional)</label>
            <input type="file" id="resume" name="resume" accept=".pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document">
            <p class="field-hint" id="resume-note">PDF or Word, up to 5 MB. No resume? That is fine; your work history below is enough.</p>
          </div>
        </div>
      </div>
    </div>

    <!-- PAGE 3: WORK HISTORY AND REFERENCES -->
    <div class="app-page" id="page-2">
      <div class="section">
        <div class="section-head"><span class="section-num">08</span><h2>Work History</h2></div>
        <div class="section-body">
          <p class="field-hint" id="wh-hint">Most recent first. Include caregiving for family if it is your main experience.</p>
          <div id="wh-list"></div>
          <button type="button" class="add-row" id="add-job">+ Add another job</button>
        </div>
      </div>
      <div class="section">
        <div class="section-head"><span class="section-num">09</span><h2>References</h2></div>
        <div class="section-body"><p class="field-hint">Two people who are not family: a supervisor, coworker or instructor.</p><div id="ref-list"></div></div>
      </div>
    </div>

    <!-- PAGE 4: BACKGROUND AND SIGNATURE -->
    <div class="app-page" id="page-3">
      <div class="section">
        <div class="section-head"><span class="section-num">10</span><h2>Criminal History</h2></div>
        <div class="section-body">
          <p class="section-subhead">In the last five years, have you been convicted of, or pled guilty or no contest to:</p>
          <div id="crime-list"></div>
          <div class="field"><label for="crimeExplain">If yes to any, please explain</label><textarea id="crimeExplain" name="crimeExplain" rows="3"></textarea></div>
          <p class="field-hint">A yes does not automatically disqualify you. We consider the nature of the offense, how long ago it was, and how it relates to the job.</p>
        </div>
      </div>
      <div class="section">
        <div class="section-head"><span class="section-num">11</span><h2>Background Check Authorization</h2></div>
        <div class="section-body">
          <div class="consent-block">
            <p>I understand that if Godwins Family Care LLC offers me a position, the offer depends on a background check, which may include a Georgia fingerprint-based criminal records check, and verification of my work history, references, education and any license or certification I list, including checks of federal health care program exclusion lists. I authorize Godwins Family Care LLC to contact the employers, references and schools named in this application.</p>
          </div>
          <label class="attest"><input type="checkbox" id="bgConsent" name="bgConsent"><span>I understand and authorize the checks described above. <span class="req">*</span></span></label>
        </div>
      </div>
      <div class="section">
        <div class="section-head"><span class="section-num">12</span><h2>Certification and Signature</h2></div>
        <div class="section-body">
          <div class="consent-block"><p>I certify that the information in this application is true and complete. I understand that false or missing information may be grounds for not hiring me, or for ending my employment if I am hired.</p></div>
          <label class="attest"><input type="checkbox" id="certAck" name="certAck"><span>I certify the statement above is true. <span class="req">*</span></span></label>
          <div class="sig-block" style="margin-top:8px;">
            <input type="text" class="sig-input" id="sigName" name="sigName" placeholder="Type your full legal name to sign" autocomplete="off">
            <p class="sig-label">Typing your name is your electronic signature on this application.</p>
          </div>
          <div class="field" style="max-width:260px; margin-top:12px;"><label for="sigDate">Date</label><input type="date" id="sigDate" name="sigDate"></div>
        </div>
      </div>
    </div>

    <!-- SUCCESS -->
    <div class="app-page" id="page-success">
      <div class="success-screen">
        <div class="success-icon"><svg viewBox="0 0 24 24" fill="none" stroke="#F5CD85" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" width="30" height="30"><polyline points="20 6 9 17 4 12"/></svg></div>
        <h2>Application Received</h2>
        <p id="success-msg">Thank you for applying to Godwins Family Care. We will be in touch within two business days.</p>
        <p class="ref-line" id="success-ref"></p>
        <p>We sent a confirmation to your email.</p>
        <span class="success-contact">(404) 913-6705 &nbsp;&middot;&nbsp; info@godwinsfamilycarellc.com</span>
      </div>
    </div>
  </form>

  <div class="nav-row" id="nav-row">
    <button type="button" class="btn btn-ghost" id="btn-back">&larr; Back</button>
    <span class="page-indicator" id="page-indicator">Page 1 of 4</span>
    <button type="button" class="btn btn-primary" id="btn-next">Continue &rarr;</button>
  </div>
</div>
</div>
"""

SCRIPT = r"""
<script>
(function () {
  // Posts to the app (routes/recruiting.js). Relative, so the /site preview
  // and the live site both reach the app's own route.
  var ENDPOINT = '/api/website/apply';
  var PAGES = ['page-0', 'page-1', 'page-2', 'page-3'];
  var LABELS = ['About You', 'Experience', 'Work History', 'Sign'];
  var MAX_JOBS = 5, MAX_SCHOOLS = 2, MAX_BYTES = 5 * 1024 * 1024;
  var idx = 0, jobs = 0, schools = 0, sending = false;
  var DEFAULTS = {
    days: ['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'],
    positions: ['Companion / Sitter','Personal Care Assistant (PCA)','Certified Nursing Assistant (CNA)','Home Health Aide (HHA)'],
    certTypes: ['CNA','HHA','PCA','None','Other'],
    years: ['Less than 1 year','1 year','2 years','3 to 5 years','6 to 10 years','More than 10 years'],
    employmentTypes: ['Full-time','Part-time','PRN / as needed'],
    payPreferences: ['W-2 employee','1099 contractor','Either'],
    deaStatus: ['Yes, active','Applied','No'],
    citizenship: ['U.S. citizen','Noncitizen national of the U.S.','Lawful permanent resident','Noncitizen authorized to work'],
    partnerTypes: ['Personal care homes','Skilled nursing','Hospital discharge or case management','Assisted or independent living','Adult day programs','Continuing care communities','Physician practices'],
    roles: [
      { id: 'caregiver', title: 'Caregiver Application', family: 'caregiver', transport: true, licenseTypes: null },
      { id: 'caregiver_student', title: 'Student Caregiver Application', family: 'caregiver', transport: true, licenseTypes: null },
      { id: 'lpn', title: 'LPN Application', family: 'clinical', transport: true, licenseTypes: ['LPN'] },
      { id: 'np_primary', title: 'Nurse Practitioner Application', family: 'clinical', transport: true, licenseTypes: ['FNP','AGPCNP','AGACNP','Other NP'] },
      { id: 'pmhnp', title: 'PMHNP Application', family: 'clinical', transport: true, licenseTypes: ['PMHNP','Other NP'] },
      { id: 'collaborating_physician', title: 'Collaborating Physician Application', family: 'physician', transport: false, licenseTypes: ['MD','DO'] },
      { id: 'liaison', title: 'Community Care Liaison Application', family: 'liaison', transport: false, licenseTypes: null }
    ],
    sources: ['GFC website','Indeed','ZipRecruiter','Facebook or Instagram','School or career fair','Referred by someone at GFC','Other'],
    crimeQuestions: [
      { key: 'crimeViolence', label: 'Any crime involving violence to another person?' },
      { key: 'crimeDishonesty', label: 'Any crime involving dishonesty, theft, fraud, or embezzlement?' },
      { key: 'crimeSexual', label: 'Any sexual crime, including rape, assault, or involving minors?' },
      { key: 'crimeSubstances', label: 'Any crime involving distribution or intent to distribute controlled substances?' }
    ]
  };
  function $(id) { return document.getElementById(id); }
  function el(tag, attrs, html) { var e = document.createElement(tag); for (var k in (attrs || {})) e.setAttribute(k, attrs[k]); if (html != null) e.innerHTML = html; return e; }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function v(id) { var e = $(id); return e ? String(e.value || '').trim() : ''; }

  function fill(o) {
    $('days').innerHTML = o.days.map(function (d) { return '<label class="check-item"><input type="checkbox" name="daysAvailable" value="' + esc(d) + '">' + esc(d.slice(0, 3)) + '</label>'; }).join('');
    $('positions').innerHTML = o.positions.map(function (p) { return '<label class="check-item"><input type="checkbox" name="positions" value="' + esc(p) + '">' + esc(p) + '</label>'; }).join('');
    $('certType').innerHTML = '<option value="">Select</option>' + o.certTypes.map(function (c) { return '<option>' + esc(c) + '</option>'; }).join('');
    $('source').innerHTML = '<option value="">Select</option>' + o.sources.map(function (c) { return '<option>' + esc(c) + '</option>'; }).join('');
    function opts(id, list) { var e = $(id), keep = e.value; e.innerHTML = '<option value="">Select</option>' + list.map(function (c) { return '<option>' + esc(c) + '</option>'; }).join(''); e.value = keep; }
    function checks(id, name, list) { var keep = checkedVals(name); $(id).innerHTML = list.map(function (c) { return '<label class="check-item"><input type="checkbox" name="' + name + '" value="' + esc(c) + '"' + (keep.indexOf(c) >= 0 ? ' checked' : '') + '>' + esc(c) + '</label>'; }).join(''); }
    opts('citizenship', o.citizenship);
    opts('yearsExperience', o.years); opts('payPreference', o.payPreferences); opts('dea', o.deaStatus);
    checks('employmentTypes', 'employmentTypes', o.employmentTypes); checks('partnerTypes', 'partnerTypes', o.partnerTypes);
    $('crime-list').innerHTML = o.crimeQuestions.map(function (q) {
      return '<div class="field"><label for="' + q.key + '">' + esc(q.label) + ' <span class="req">*</span></label><select id="' + q.key + '" name="' + q.key + '"><option value="">Select</option><option>Yes</option><option>No</option></select></div>';
    }).join('');
  }
  function addJob() {
    if (jobs >= MAX_JOBS) return; jobs++;
    var n = jobs, b = el('div', { 'class': 'repeat-block', 'data-job': n });
    b.innerHTML = '<div class="repeat-label">Job ' + n + '</div>'
      + '<div class="grid-2"><div class="field"><label>Job title</label><input type="text" data-k="title"></div><div class="field"><label>Employer</label><input type="text" data-k="employer"></div></div>'
      + '<div class="grid-4" style="margin-top:12px"><div class="field"><label>From (month/year)</label><input type="text" data-k="from" placeholder="03/2023"></div><div class="field"><label>To</label><input type="text" data-k="to" placeholder="Present"></div><div class="field"><label>Hours per week</label><input type="text" data-k="hours" inputmode="numeric"></div><div class="field"><label>May we contact?</label><select data-k="mayContact"><option value="">Select</option><option>Yes</option><option>No</option></select></div></div>'
      + '<div class="grid-2" style="margin-top:12px"><div class="field"><label>Supervisor</label><input type="text" data-k="supervisor"></div><div class="field"><label>Employer phone</label><input type="tel" data-k="phone"></div></div>'
      + '<div class="field" style="margin-top:12px"><label>Main duties</label><input type="text" data-k="duties"></div>'
      + '<div class="field"><label>Reason for leaving</label><input type="text" data-k="leftBecause"></div>';
    $('wh-list').appendChild(b);
    if (jobs >= MAX_JOBS) $('add-job').style.display = 'none';
  }
  function addSchool() {
    if (schools >= MAX_SCHOOLS) return; schools++;
    var b = el('div', { 'class': 'repeat-block', 'data-edu': schools });
    b.innerHTML = '<div class="grid-3"><div class="field"><label>School</label><input type="text" data-k="school"></div><div class="field"><label>Location</label><input type="text" data-k="location"></div><div class="field"><label>Degree or diploma</label><input type="text" data-k="degree"></div></div>'
      + '<div class="grid-3" style="margin-top:12px"><div class="field"><label>From</label><input type="text" data-k="from"></div><div class="field"><label>To</label><input type="text" data-k="to"></div><div class="field"><label>Graduated?</label><select data-k="graduated"><option value="">Select</option><option>Yes</option><option>No</option></select></div></div>';
    $('edu-list').appendChild(b);
    if (schools >= MAX_SCHOOLS) $('add-edu').style.display = 'none';
  }
  function refs() {
    var h = '';
    for (var i = 1; i <= 2; i++) h += '<div class="repeat-block" data-ref="' + i + '"><div class="repeat-label">Reference ' + i + '</div><div class="grid-4"><div class="field"><label>Name</label><input type="text" data-k="name"></div><div class="field"><label>How you know them</label><input type="text" data-k="relationship"></div><div class="field"><label>Phone</label><input type="tel" data-k="phone"></div><div class="field"><label>Email</label><input type="email" data-k="email"></div></div></div>';
    $('ref-list').innerHTML = h;
  }
  function blocks(sel) {
    return Array.prototype.map.call(document.querySelectorAll(sel), function (b) {
      var o = {}; Array.prototype.forEach.call(b.querySelectorAll('[data-k]'), function (i) { o[i.getAttribute('data-k')] = String(i.value || '').trim(); }); return o;
    });
  }
  function checkedVals(name) { return Array.prototype.map.call(document.querySelectorAll('input[name="' + name + '"]:checked'), function (i) { return i.value; }); }
  function role() { var r = document.querySelector('input[name="role"]:checked'); return r ? r.value : 'caregiver'; }
  function roleInfo() { var id = role(); for (var i = 0; i < DEFAULTS.roles.length; i++) if (DEFAULTS.roles[i].id === id) return DEFAULTS.roles[i]; return DEFAULTS.roles[0]; }
  function shown(e) { return !e.closest('[hidden]'); }
  var EF_HINT = {
    caregiver: 'Caregiving includes standing, bending and helping clients move safely.',
    clinical: 'This role includes home visits, stairs and helping patients move safely.',
    physician: 'This role includes chart review and being reachable by phone or video.',
    liaison: 'This role includes extended phone and video work and logging each contact the same day.'
  };
  function syncRole() {
    var app = $('gfc-app'), id = role(), info = roleInfo();
    Array.prototype.forEach.call(app.querySelectorAll('[data-roles]'), function (e) {
      e.hidden = (' ' + e.getAttribute('data-roles') + ' ').indexOf(' ' + id + ' ') < 0;
    });
    $('app-title').textContent = info.title;
    var h = $('essentialFunctions-hint'); if (h) h.textContent = EF_HINT[info.family] || EF_HINT.caregiver;
    var lt = $('licenseType'), keep = lt.value, list = info.licenseTypes || [];
    lt.innerHTML = '<option value="">Select</option>' + list.map(function (c) { return '<option>' + esc(c) + '</option>'; }).join('');
    lt.value = list.length === 1 ? list[0] : (list.indexOf(keep) >= 0 ? keep : '');
    var wh = $('wh-hint'); if (wh) wh.textContent = info.family === 'caregiver' ? 'Most recent first. Include caregiving for family if it is your main experience.' : 'Start with your most recent position. A resume or CV can take the place of this section.';
    // Number the sections the applicant can see, so a hidden one leaves no gap.
    var n = 0;
    Array.prototype.forEach.call(app.querySelectorAll('.section'), function (sec) {
      var num = sec.querySelector('.section-num');
      if (!num || sec.hidden) return;
      n += 1; num.textContent = (n < 10 ? '0' : '') + n;
    });
  }

  function showErr(msg) { var b = $('err-box'); b.textContent = msg || ''; b.classList.toggle('on', !!msg); if (msg) b.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
  function bar() {
    $('progress-bar').innerHTML = LABELS.map(function (l, i) { return '<div class="progress-step' + (i === idx ? ' active' : '') + (i < idx ? ' done' : '') + '"><div class="step-num">' + (i + 1) + '</div> ' + l + '</div>'; }).join('');
  }
  function go(n, quiet) {
    idx = n;
    PAGES.forEach(function (p, i) { $(p).classList.toggle('active', i === n); });
    $('btn-back').style.visibility = n === 0 ? 'hidden' : 'visible';
    $('btn-next').textContent = n === PAGES.length - 1 ? 'Submit Application' : 'Continue →';
    $('page-indicator').textContent = 'Page ' + (n + 1) + ' of ' + PAGES.length;
    showErr(''); bar();
    if (!quiet) window.scrollTo({ top: $('gfc-app').getBoundingClientRect().top + window.scrollY - 20, behavior: 'smooth' });
  }
  // The server checks everything again; this only saves a round trip.
  function check(n) {
    var miss = [], info = roleInfo(), id = role();
    function need(key, label) { var e = $(key); if (e && shown(e) && !v(key)) miss.push(label); }
    if (n === 0) {
      [['firstName', 'first name'], ['lastName', 'last name'], ['email', 'email'], ['cell', 'cell phone'], ['streetAddress', 'street address'], ['city', 'city'], ['zip', 'ZIP code'],
       ['dob', 'your date of birth'], ['ssnLast4', 'the last 4 of your SSN'], ['citizenship', 'your citizenship or work status'], ['hasDriversLicense', 'whether you have a driver\'s license'],
       ['dlNumber', 'your driver\'s license number'], ['dlState', 'the state that issued your driver\'s license'],
       ['adult', 'whether you are 18 or older'], ['workEligible', 'work authorization'], ['essentialFunctions', 'the essential functions question'], ['reliableTransport', 'the transportation question']]
        .forEach(function (f) { need(f[0], f[1]); });
      if (shown($('ssnLast4')) && v('ssnLast4') && !/^\d{4}$/.test(v('ssnLast4'))) return 'Please enter the last 4 digits of your Social Security number.';
      if (shown($('dlState')) && v('dlState') && !/^[A-Za-z]{2}$/.test(v('dlState'))) return 'Please enter the two-letter state that issued your driver\'s license, for example GA.';
      if (v('email') && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v('email'))) return 'That email address does not look right.';
      if (v('cell') && v('cell').replace(/\D/g, '').length < 10) return 'Please enter a 10-digit cell phone number.';
    }
    if (n === 1) {
      if (id === 'caregiver_student') need('studentSchool', 'your school');
      if (info.licenseTypes) {
        need('licenseType', 'license type'); need('licenseState', 'the state that issued your license'); need('licenseNumber', 'license number');
        need('yearsExperience', 'years of experience'); need('licenseAction', 'the license history question'); need('specialty', 'specialty');
        if (v('licenseState') && !/^[A-Za-z]{2}$/.test(v('licenseState'))) return 'Please enter the two-letter state that issued your license, for example GA.';
        var npi = v('npi').replace(/\D/g, '');
        if (shown($('npi')) && v('npi') && npi.length !== 10) return 'An NPI is 10 digits. Please check it, or leave it blank.';
        if (v('licenseAction') === 'Yes' && !v('licenseActionExplain')) miss.push('a short explanation of the license history answer');
      }
      var f = $('resume').files && $('resume').files[0];
      if (f && f.size > MAX_BYTES) return 'The resume is over 5 MB. Please upload a smaller file.';
      if (f && !/\.(pdf|docx?)$/i.test(f.name)) return 'Please upload your resume as a PDF or Word document.';
    }
    if (n === 3) {
      DEFAULTS.crimeQuestions.forEach(function (q) { if (!v(q.key) && miss.indexOf('the criminal history questions') < 0) miss.push('the criminal history questions'); });
      if (!$('bgConsent').checked) miss.push('the background check authorization');
      if (!$('certAck').checked) miss.push('the certification statement');
      if (!v('sigName')) miss.push('your typed signature');
    }
    return miss.length ? 'Please complete: ' + miss.join(', ') + '.' : '';
  }
  function next() {
    if (sending) return;
    var e = check(idx); if (e) return showErr(e);
    if (idx < PAGES.length - 1) return go(idx + 1);
    submit();
  }
  function submit() {
    sending = true;
    var btn = $('btn-next'); btn.disabled = true; btn.textContent = 'Submitting…';
    var fd = new FormData();
    fd.append('role', role());
    ['firstName','middleName','lastName','email','cell','streetAddress','city','state','zip','dob','ssnLast4','citizenship','hasDriversLicense','dlNumber','dlState','dlExpiration','adult','workEligible','essentialFunctions','reliableTransport','source','sourceOther',
     'hoursFrom','hoursTo','startDate','studentSchool','studentProgram','expectedGraduation','certType','certNumber','certExpiration','otherLicenses','crimeExplain','sigName','sigDate',
     'weeklyHours','payPreference','serviceArea','licenseType','licenseState','licenseNumber','licenseExpiration','otherStates','specialty','npi','dea','boardCert','yearsExperience','bls',
     'licenseAction','licenseActionExplain','homeVisits','cpExams','privateDuty','npaExperience','npaCount','referralExperience','crmTools','outreachSummary']
      .forEach(function (k) { var e = $(k); if (e && shown(e)) fd.append(k, v(k)); });
    DEFAULTS.crimeQuestions.forEach(function (q) { fd.append(q.key, v(q.key)); });
    fd.append('smsOk', $('smsOk').checked ? 'true' : 'false');
    fd.append('bgConsent', $('bgConsent').checked ? 'true' : 'false');
    fd.append('certAck', $('certAck').checked ? 'true' : 'false');
    fd.append('daysAvailable', checkedVals('daysAvailable').join(','));
    fd.append('positions', checkedVals('positions').join(','));
    fd.append('employmentTypes', checkedVals('employmentTypes').join(','));
    fd.append('partnerTypes', checkedVals('partnerTypes').join(','));
    fd.append('workHistory', JSON.stringify(blocks('[data-job]')));
    fd.append('education', JSON.stringify(blocks('[data-edu]')));
    fd.append('references', JSON.stringify(blocks('[data-ref]')));
    fd.append('website', (document.querySelector('input[name="website"]') || {}).value || '');
    var f = $('resume').files && $('resume').files[0];
    if (f) fd.append('resume', f, f.name);
    fetch(ENDPOINT, { method: 'POST', body: fd })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (res) {
        if (!res.ok) throw new Error(res.j.error || 'Something went wrong. Please try again or call (404) 913-6705.');
        PAGES.forEach(function (p) { $(p).classList.remove('active'); });
        $('page-success').classList.add('active');
        $('success-ref').textContent = res.j.ref ? 'Your reference number: ' + res.j.ref : '';
        $('nav-row').style.display = 'none'; $('progress-bar').style.display = 'none'; showErr('');
        window.scrollTo({ top: $('gfc-app').getBoundingClientRect().top + window.scrollY - 20, behavior: 'smooth' });
      })
      .catch(function (err) {
        // Nothing is lost: every answer is still on the page.
        sending = false; btn.disabled = false; btn.textContent = 'Submit Application';
        showErr(err && err.message ? err.message : 'We could not send your application. Please check your connection and try again, or call (404) 913-6705.');
      });
  }

  document.addEventListener('DOMContentLoaded', function () {
    fill(DEFAULTS);
    fetch('/api/website/apply/options').then(function (r) { return r.ok ? r.json() : null; }).then(function (o) {
      if (!o) return;
      // Keep any choices already made while the list loads.
      ['days','positions','certTypes','sources','years','employmentTypes','payPreferences','deaStatus','partnerTypes','crimeQuestions','citizenship'].forEach(function (k) { if (o[k] && o[k].length) DEFAULTS[k] = o[k]; });
      if (o.roles && o.roles.length) DEFAULTS.roles = o.roles;
      fill(DEFAULTS); syncRole();
    }).catch(function () {});
    addJob(); addJob(); addSchool(); refs();
    var want = (new URLSearchParams(location.search)).get('role');
    var r = want && document.querySelector('input[name="role"][value="' + want.replace(/[^a-z_]/g, '') + '"]');
    if (r) r.checked = true;
    Array.prototype.forEach.call(document.querySelectorAll('input[name="role"]'), function (i) { i.addEventListener('change', syncRole); });
    syncRole();
    $('sigDate').value = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
    $('add-job').addEventListener('click', addJob);
    $('add-edu').addEventListener('click', addSchool);
    $('btn-next').addEventListener('click', next);
    // An error goes away once the person starts fixing it.
    $('apply-form').addEventListener('input', function () { if ($('err-box').classList.contains('on')) showErr(''); });
    $('hasDriversLicense').addEventListener('change', function () { $('dl-detail').hidden = v('hasDriversLicense') !== 'Yes'; });
    $('apply-form').addEventListener('change', function () { if ($('err-box').classList.contains('on')) showErr(''); });
    $('btn-back').addEventListener('click', function () { if (idx > 0 && !sending) go(idx - 1); });
    $('resume').addEventListener('change', function () {
      var f = this.files && this.files[0], n = $('resume-note');
      if (!f) return;
      var bad = f.size > MAX_BYTES ? 'That file is over 5 MB. Please choose a smaller one.' : (!/\.(pdf|docx?)$/i.test(f.name) ? 'Please choose a PDF or Word document.' : '');
      n.textContent = bad || (f.name + ' is ready to send.'); n.style.color = bad ? '#9b2626' : '#2a7d5a';
      if (bad) this.value = '';
    });
    go(0, true);
  });
})();
</script>
"""

new_main = '\n' + style + EXTRA_CSS + FORM + SCRIPT + '\n'
html = html[:i] + new_main + html[j:]
# The page's <title> and description stay; nothing else outside <main> changes.
PAGE.write_text(html)
print('rebuilt', PAGE, len(html))
