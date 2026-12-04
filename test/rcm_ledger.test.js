// The claim ledger after release and the clearinghouse file reader
// (RCM build, owner, 2026-12-04). Pure modules, no server.
const test = require('node:test');
const assert = require('node:assert');
const x12 = require('../x12Responses');
const rcm = require('../rcmLedger');

// A real-shaped ISA: exactly 106 characters, * element, : component, ~ segment.
const isa = (ctl = '000000001') =>
  `ISA*00*          *00*          *ZZ*AVAILITY       *ZZ*GODWINSFC      *261203*1200*^*00501*${ctl}*0*P*:~`;
const wrap = (st, body) => `${isa()}\nGS*HP*AVAILITY*GFC*20261203*1200*1*X*005010X221A1~\nST*${st}*0001~\n${body}\nSE*10*0001~\nGE*1*1~\nIEA*1*000000001~`;

const ERA_PAID = wrap('835', [
  'BPR*I*86.12*C*ACH*CCP*01*061000104*DA*123456*1234567890**01*061000104*DA*999*20261201~',
  'TRN*1*EFT0001*1234567890~',
  'N1*PR*UNITEDHEALTHCARE~',
  'N1*PE*GODWINS FAMILY CARE LLC*XX*1538078357~',
  'LX*1~',
  'CLP*101-555*1*150.00*86.12*21.53*MB*PAYERCLM1*12*1~',
  'CAS*CO*45*42.35~',
  'NM1*QC*1*DOE*JANE****MI*1EG4TE5MK72~',
  'DTM*232*20261110~',
  'SVC*HC:99349*150.00*86.12**1~',
  'DTM*472*20261110~',
  'CAS*PR*2*21.53~',
  'AMT*B6*107.65~'
].join('\n'));

const ERA_DENIED = wrap('835', [
  'BPR*H*0*C*NON************20261201~',
  'TRN*1*NOPAY01*1234567890~',
  'N1*PR*UNITEDHEALTHCARE~',
  'LX*1~',
  'CLP*102-556*4*200.00*0*0*MB*PAYERCLM2*12*1~',
  'CAS*CO*50*200.00~',
  'SVC*HC:99350:25*200.00*0**1~',
  'LQ*HE*N130~'
].join('\n'));

const ACK_277 = wrap('277', [
  'HL*1**20*1~', 'NM1*PR*2*UNITEDHEALTHCARE*****PI*87726~',
  'HL*2*1*21*1~', 'HL*3*2*19*1~', 'HL*4*3*PT~',
  'NM1*QC*1*ROE*RICHARD~',
  'TRN*2*103-557~', 'STC*A7:21*20261202*U*90.00~', 'REF*D9*TRACE1~', 'DTP*472*D8*20261111~',
  'HL*5*3*PT~', 'NM1*QC*1*DOE*JANE~',
  'TRN*2*101-555~', 'STC*A2:20*20261202*WQ*150.00~', 'REF*1K*PAYERCLM1~'
].join('\n'));

const ACK_999_REJ = wrap('999', ['AK1*HC*1*005010X222A1~', 'AK2*837*0001*005010X222A1~', 'IK3*NM1*12*2010*8~', 'IK5*R*5~', 'AK9*R*1*1*0~'].join('\n'));

const claimRow = (id, eid, extra = {}) => ({
  ...rcm.buildClaimRow({
    id, at: '2026-11-15T15:00:00Z', by: { name: 'Biller' },
    record: { encounterUuid: `u-${id}`, encounterEid: eid, clientId: `c-${id}`, date: '2026-11-10', renderingProvider: { name: 'Bethel Godwins' },
      claimRelease: { at: '2026-11-15T15:00:00Z', lines: [{ code: '99349', modifiers: [], fee: '150.00' }] } },
    payer: { kind: 'medicare_advantage', payerName: 'UHC Medicare Advantage' }
  }), ...extra
});

test('ISA delimiters are read from the header, and a non-X12 file is refused', () => {
  assert.strictEqual(isa().length, 106); // the ISA is fixed width, its terminator included
  const t = x12.tokenize(ERA_PAID);
  assert.deepStrictEqual(t.delimiters, { element: '*', component: ':', segment: '~' });
  assert.strictEqual(x12.parseResponseFile('hello').code, 'X12_NO_ISA');
  assert.strictEqual(x12.parseResponseFile('ISA*00*short').code, 'X12_SHORT_ISA');
  const alt = ERA_PAID.split('*').join('|').split('~').join('\n');
  // Alternate delimiters: element |, segment newline. Component stays ':' at 104.
  const parsed = x12.parseResponseFile(alt);
  assert.strictEqual(parsed.type, '835');
  assert.strictEqual(parsed.claims[0].paidCents, 8612);
});

test('money is kept in cents with no floating point drift', () => {
  assert.strictEqual(x12.toCents('86.12'), 8612);
  assert.strictEqual(x12.toCents('0.1'), 10);
  assert.strictEqual(x12.toCents('-21.53'), -2153);
  assert.strictEqual(x12.toCents('.07'), 7);
  assert.strictEqual(x12.toCents(''), 0);
  assert.ok(Number.isNaN(x12.toCents('12a')));
});

test('an 835 reads payment, claim, adjustments, line and remarks', () => {
  const p = x12.parseResponseFile(ERA_PAID);
  assert.strictEqual(p.type, '835');
  assert.strictEqual(p.paymentCents, 8612);
  assert.strictEqual(p.paymentMethod, 'ACH');
  assert.strictEqual(p.paymentDate, '2026-12-01');
  assert.strictEqual(p.traceNumber, 'EFT0001');
  assert.strictEqual(p.payerName, 'UNITEDHEALTHCARE');
  assert.strictEqual(p.payeeNpi, '1538078357');
  const c = p.claims[0];
  assert.strictEqual(c.controlNumber, '101-555');
  assert.strictEqual(c.chargeCents, 15000);
  assert.strictEqual(c.patientRespCents, 2153);
  assert.deepStrictEqual(c.adjustments, [{ group: 'CO', reason: '45', amountCents: 4235, quantity: null }]);
  assert.strictEqual(c.lines[0].code, '99349');
  assert.strictEqual(c.lines[0].allowedCents, 10765);
  assert.strictEqual(c.lines[0].adjustments[0].reason, '2');
  assert.strictEqual(c.serviceFrom, '2026-11-10');
  assert.strictEqual(c.lines[0].serviceDate, '2026-11-10');
  const d = x12.parseResponseFile(ERA_DENIED).claims[0];
  assert.deepStrictEqual(d.lines[0].modifiers, ['25']);
  assert.deepStrictEqual(d.lines[0].remarks, ['N130']);
});

test('a 277CA marks each claim accepted or rejected by its category code', () => {
  const p = x12.parseResponseFile(ACK_277);
  assert.strictEqual(p.type, '277CA');
  const [rej, ok] = p.claims;
  assert.strictEqual(rej.controlNumber, '103-557');
  assert.strictEqual(rej.rejected, true);
  assert.strictEqual(rej.accepted, false);
  assert.strictEqual(rej.serviceDate, '2026-11-11');
  assert.strictEqual(ok.accepted, true);
  assert.strictEqual(ok.payerClaimNumber, 'PAYERCLM1');
});

test('a rejected 999 is read as a rejected file, with its errors', () => {
  const p = x12.parseResponseFile(ACK_999_REJ);
  assert.strictEqual(p.type, '999');
  assert.strictEqual(p.rejected, true);
  assert.strictEqual(p.sets[0].accepted, false);
  assert.strictEqual(p.sets[0].errors[0].segment, 'NM1');
});

test('an 837 uploaded by mistake is refused with a reason', () => {
  const p = x12.parseResponseFile(wrap('837', 'BHT*0019*00*1*20261203*1200*CH~'));
  assert.strictEqual(p.code, 'X12_IS_837');
});

test('a claim is matched on the encounter number in OpenEMR\'s CLM01, never guessed', () => {
  const rows = [claimRow('a', 555), claimRow('b', 556)];
  assert.strictEqual(rcm.matchClaim(rows, '101-555').id, 'a');
  assert.strictEqual(rcm.matchClaim(rows, '999-999'), null);
  assert.strictEqual(rcm.matchClaim(rows, 'ABC'), null);
  // Two rows on one encounter number is a conflict, not a pick.
  assert.strictEqual(rcm.matchClaim([claimRow('a', 555), claimRow('z', 555)], '101-555'), null);
});

test('released → uploaded → accepted → paid, with the patient share from the ERA only', () => {
  let rows = [claimRow('a', 555)];
  let d = rcm.deriveClaim(rows[0], '2026-11-16');
  assert.strictEqual(d.status, 'released');
  assert.strictEqual(d.patientRespCents, null, 'no ERA, no patient balance');
  assert.strictEqual(d.insuranceOpenCents, 15000);
  rows[0].submissions = [{ at: '2026-11-16T10:00:00Z', by: { name: 'B' } }];
  assert.strictEqual(rcm.deriveClaim(rows[0], '2026-11-16').status, 'submitted');
  rows = rcm.applyResponse(rows, x12.parseResponseFile(ACK_277), { fileId: 'f1', at: '2026-12-02T10:00:00Z' }).claims;
  assert.strictEqual(rcm.deriveClaim(rows[0], '2026-12-02').status, 'accepted');
  const applied = rcm.applyResponse(rows, x12.parseResponseFile(ERA_PAID), { fileId: 'f2', at: '2026-12-03T10:00:00Z' });
  assert.strictEqual(applied.matched.length, 1);
  d = rcm.deriveClaim(applied.claims[0], '2026-12-03');
  assert.strictEqual(d.status, 'paid');
  assert.strictEqual(d.paidCents, 8612);
  assert.strictEqual(d.patientRespCents, 2153);
  assert.strictEqual(d.insuranceOpenCents, 0);
  assert.strictEqual(d.denials.length, 0, 'CO-45 and PR-2 are routine, not denials');
  assert.strictEqual(d.payerClaimNumber, 'PAYERCLM1');
});

test('reading the same file twice adds no second event', () => {
  let rows = [claimRow('a', 555)];
  const parsed = x12.parseResponseFile(ERA_PAID);
  rows = rcm.applyResponse(rows, parsed, { fileId: 'f2', at: '2026-12-03T10:00:00Z' }).claims;
  rows = rcm.applyResponse(rows, parsed, { fileId: 'f2', at: '2026-12-03T10:00:00Z' }).claims;
  assert.strictEqual(rows[0].events.length, 1);
  assert.strictEqual(rcm.deriveClaim(rows[0], '2026-12-03').paidCents, 8612);
});

test('a denial lands in the work queue with the reason in words and stays owed until worked', () => {
  let rows = [claimRow('b', 556)];
  rows[0].submissions = [{ at: '2026-11-16T10:00:00Z' }];
  rows = rcm.applyResponse(rows, x12.parseResponseFile(ERA_DENIED), { fileId: 'f3', at: '2026-12-03T10:00:00Z' }).claims;
  let d = rcm.deriveClaim(rows[0], '2026-12-03');
  assert.strictEqual(d.status, 'denied');
  assert.strictEqual(d.needsWork, true);
  assert.strictEqual(d.denials[0].key, 'CO-50');
  assert.match(d.denials[0].text, /medically necessary/);
  assert.strictEqual(d.denials[0].kind, 'appeal');
  assert.strictEqual(d.insuranceOpenCents, 20000);
  assert.deepStrictEqual(d.remarks, ['N130']);
  // A note is required to appeal; then it is appealed and no longer "needs work".
  assert.strictEqual(rcm.checkWork(rows[0], { action: 'appeal' }).code, 'RCM_NOTE_REQUIRED');
  const w = rcm.checkWork(rows[0], { action: 'appeal', note: 'Redetermination sent with visit note' });
  rows[0].work = [{ at: '2026-12-04T10:00:00Z', action: w.action, label: w.label, note: w.note }];
  d = rcm.deriveClaim(rows[0], '2026-12-04');
  assert.strictEqual(d.status, 'appealed');
  assert.strictEqual(d.needsWork, false);
  assert.strictEqual(d.insuranceOpenCents, 20000, 'an appeal is still money owed');
  rows[0].work.push({ at: '2026-12-05T10:00:00Z', action: 'write_off', note: 'Appeal lost' });
  d = rcm.deriveClaim(rows[0], '2026-12-05');
  assert.strictEqual(d.status, 'written_off');
  assert.strictEqual(d.insuranceOpenCents, 0);
});

test('an unknown CARC is shown as its number, never given invented words', () => {
  const a = rcm.describeAdjustment('CO', '999');
  assert.strictEqual(a.kind, 'unknown');
  assert.match(a.text, /Reason code 999/);
});

test('a 277CA rejection needs work; resubmitting is only for a rejected, denied or reversed claim', () => {
  let rows = [claimRow('c', 557)];
  assert.strictEqual(rcm.checkWork(rows[0], { action: 'resubmit', note: 'x' }).code, 'RCM_NOT_RESENDABLE');
  rows[0].submissions = [{ at: '2026-11-16T10:00:00Z' }];
  rows = rcm.applyResponse(rows, x12.parseResponseFile(ACK_277), { fileId: 'f1', at: '2026-12-02T10:00:00Z' }).claims;
  const d = rcm.deriveClaim(rows[0], '2026-12-02');
  assert.strictEqual(d.status, 'rejected');
  assert.strictEqual(d.needsWork, true);
  assert.strictEqual(d.rejection[0].category, 'A7');
  assert.ok(!rcm.checkWork(rows[0], { action: 'resubmit', note: 'Fixed member ID' }).error);
});

test('the Medicare filing limit is 12 months from the visit, and only until a payer has the claim', () => {
  const row = claimRow('a', 555, { serviceDate: '2025-12-20' });
  let d = rcm.deriveClaim(row, '2026-12-04');
  assert.strictEqual(d.filingDeadline, '2026-12-20');
  assert.strictEqual(d.filingRisk, 'due_soon');
  assert.strictEqual(rcm.deriveClaim(row, '2026-12-21').filingRisk, 'missed');
  const accepted = rcm.applyResponse([{ ...row, submissions: [{ at: '2026-12-01T00:00:00Z' }] }],
    x12.parseResponseFile(ACK_277.replace('101-555', '9-555')), { fileId: 'f', at: '2026-12-02T00:00:00Z' }).claims[0];
  assert.strictEqual(rcm.deriveClaim(accepted, '2026-12-04').filingRisk, null);
  // A payer GFC has no limit for: none is invented.
  const commercial = rcm.buildClaimRow({ id: 'x', at: 'a', record: { encounterUuid: 'u', date: '2026-01-01', claimRelease: { lines: [] } }, payer: { kind: 'commercial' } });
  assert.strictEqual(commercial.filingLimitDays, null);
  assert.strictEqual(rcm.deriveClaim(commercial, '2026-12-04').filingDeadline, null);
});

test('a reversal reopens the money and needs work', () => {
  let rows = [claimRow('a', 555)];
  rows = rcm.applyResponse(rows, x12.parseResponseFile(ERA_PAID), { fileId: 'f2', at: '2026-12-03T10:00:00Z' }).claims;
  const rev = x12.parseResponseFile(ERA_PAID.replace('CLP*101-555*1*150.00*86.12', 'CLP*101-555*22*-150.00*-86.12'));
  rows = rcm.applyResponse(rows, rev, { fileId: 'f9', at: '2026-12-10T10:00:00Z' }).claims;
  const d = rcm.deriveClaim(rows[0], '2026-12-10');
  assert.strictEqual(d.status, 'reversed');
  assert.strictEqual(d.paidCents, 0);
  assert.strictEqual(d.insuranceOpenCents, 15000);
  assert.strictEqual(d.needsWork, true);
});

test('A/R ages open insurance money by days since the visit', () => {
  const a = rcm.deriveClaim(claimRow('a', 555, { serviceDate: '2026-11-20' }), '2026-12-04');
  const b = rcm.deriveClaim(claimRow('b', 556, { serviceDate: '2026-08-01' }), '2026-12-04');
  const s = rcm.summarize([a, b]);
  assert.strictEqual(s.insuranceOpenCents, 30000);
  assert.strictEqual(s.aging.find(x => x.key === '0_30').cents, 15000);
  assert.strictEqual(s.aging.find(x => x.key === '120_plus').cents, 15000);
  assert.strictEqual(s.patientRespCents, 0);
});

test('marking a batch uploaded refuses a claim already uploaded', () => {
  const rows = [claimRow('a', 555), claimRow('b', 556, { submissions: [{ at: 'x' }] })];
  assert.strictEqual(rcm.checkSubmission(rows, []).code, 'RCM_NONE_CHOSEN');
  assert.strictEqual(rcm.checkSubmission(rows, ['nope']).code, 'RCM_CLAIM_NOT_FOUND');
  assert.strictEqual(rcm.checkSubmission(rows, ['a', 'b']).code, 'RCM_ALREADY_SUBMITTED');
  assert.strictEqual(rcm.checkSubmission(rows, ['a']).rows.length, 1);
});

test('a charge is the released lines\' fees, in cents', () => {
  const r = rcm.buildClaimRow({ id: 'x', at: 'a', record: { encounterUuid: 'u', encounterEid: 9, date: '2026-11-10',
    claimRelease: { lines: [{ code: '99350', modifiers: ['25'], fee: '212.10' }, { code: 'G2211', fee: 32.4 }] } } });
  assert.strictEqual(r.chargeCents, 24450);
  assert.deepStrictEqual(r.codes, ['99350-25', 'G2211']);
  assert.strictEqual(r.encounterEid, '9');
});

test('a reversed claim carries no patient share until it is paid again', () => {
  let rows = [claimRow('a', 555)];
  rows = rcm.applyResponse(rows, x12.parseResponseFile(ERA_PAID), { fileId: 'f2', at: '2026-12-03T10:00:00Z' }).claims;
  const rev = x12.parseResponseFile(ERA_PAID.replace('CLP*101-555*1*150.00*86.12', 'CLP*101-555*22*-150.00*-86.12'));
  rows = rcm.applyResponse(rows, rev, { fileId: 'f9', at: '2026-12-10T10:00:00Z' }).claims;
  assert.strictEqual(rcm.deriveClaim(rows[0], '2026-12-10').patientRespCents, null);
});

test('the component separator is read from ISA16, not assumed', () => {
  const alt = ERA_DENIED.replace('*^*00501*000000001*0*P*:~', '*^*00501*000000001*0*P*>~').replace('HC:99350:25', 'HC>99350>25');
  const line = x12.parseResponseFile(alt).claims[0].lines[0];
  assert.strictEqual(line.code, '99350');
  assert.deepStrictEqual(line.modifiers, ['25']);
});

test('a paid claim with one line denied keeps that line owed and in the work queue', () => {
  const era = wrap('835', [
    'BPR*I*80.00*C*ACH************20261201~', 'TRN*1*EFT2*1~', 'N1*PR*UHC~', 'LX*1~',
    'CLP*101-555*1*182.40*80.00*0*MB*PC3*12*1~',
    'SVC*HC:99349*150.00*80.00**1~', 'CAS*CO*45*70.00~',
    'SVC*HC:G2211*32.40*0**1~', 'CAS*CO*97*32.40~'
  ].join('\n'));
  const rows = rcm.applyResponse([claimRow('a', 555)], x12.parseResponseFile(era), { fileId: 'f', at: '2026-12-03T00:00:00Z' }).claims;
  const d = rcm.deriveClaim(rows[0], '2026-12-03');
  assert.strictEqual(d.status, 'paid');
  assert.strictEqual(d.lineDenials, true);
  assert.strictEqual(d.needsWork, true);
  assert.strictEqual(d.insuranceOpenCents, 3240);
  assert.strictEqual(d.denials[0].key, 'CO-97');
  assert.strictEqual(d.denials[0].code, 'G2211');
});
