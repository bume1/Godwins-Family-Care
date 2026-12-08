// ============================================================
// GODWINS FAMILY CARE — caregiver visit logs for a date range
//
// Owner, 2026-12-07: "export all of the visit logs from the app for a certain
// pay period ... pdf & spreadsheet in the caregiver oversight area. Right now
// the logs are visible day by day." Home Care Oversight could read one log at
// a time and download one PDF at a time; nothing produced a period's worth.
//
// This module is the pure half: which logs fall in the range, what each row of
// the spreadsheet says, and a dependency-free .xlsx writer. The routes in
// routes/caregiver.js read the collections, audit the export and serve it.
//
// What a row carries is what the log SAYS, plus the clock times of the shift
// the log was filed against (so a period's documentation can be read beside
// its hours). No pay rate, no geofence verdict: the same rule the single-log
// PDF follows, because this file travels.
// ============================================================

'use strict';

const { createZip } = require('./zipWriter');
const sched = require('./schedulingRepository');

const isIsoDate = (v) => sched.isIsoDate(v);

// A log's day is the day the caregiver documented (visit_date, YYYY-MM-DD),
// never the UTC slice of when it reached the server.
const logDay = (r) => (r && isIsoDate(r.visit_date) ? r.visit_date : sched.csvLocalDate(r && r.submitted_at));

function rangeError(from, to) {
  if (!isIsoDate(from) || !isIsoDate(to)) {
    return { status: 400, error: 'Choose a From and To date.', code: 'DATE_RANGE_REQUIRED' };
  }
  if (to < from) return { status: 400, error: 'The To date is before the From date.', code: 'DATE_RANGE_INVERTED' };
  return null;
}

// Oldest first, then client, then caregiver: a period reads as a calendar.
function inPeriod(logs, { from, to, status, caregiverId, clientId } = {}) {
  return (Array.isArray(logs) ? logs : [])
    .filter(r => r && r.id)
    .filter(r => { const d = logDay(r); return !!d && (!from || d >= from) && (!to || d <= to); })
    .filter(r => !status || r.status === status)
    .filter(r => !caregiverId || String(r.caregiver_id) === String(caregiverId))
    .filter(r => !clientId || String(r.client_id) === String(clientId))
    .sort((a, b) => logDay(a).localeCompare(logDay(b))
      || String(a.client_name || '').localeCompare(String(b.client_name || ''))
      || String(a.caregiver_name || '').localeCompare(String(b.caregiver_name || ''))
      || String(a.submitted_at || '').localeCompare(String(b.submitted_at || '')));
}

const EXPORT_COLUMNS = Object.freeze([
  { key: 'visitDate', header: 'Visit Date', width: 12, type: 'date' },
  { key: 'clientName', header: 'Client', width: 24 },
  { key: 'caregiverName', header: 'Caregiver', width: 22 },
  { key: 'licenseLevel', header: 'License Level', width: 12 },
  { key: 'visitType', header: 'Visit Type', width: 16 },
  { key: 'clockIn', header: 'Clock In', width: 10 },
  { key: 'clockOut', header: 'Clock Out', width: 10 },
  { key: 'hours', header: 'Hours', width: 8 },
  { key: 'status', header: 'Status', width: 14 },
  { key: 'filedAt', header: 'Filed', width: 20 },
  { key: 'filedOffline', header: 'Filed Offline', width: 11 },
  { key: 'tasksDone', header: 'Care Provided', width: 50 },
  { key: 'tasksNotDone', header: 'Not Done (Reason)', width: 36 },
  { key: 'measurements', header: 'Measurements', width: 30 },
  { key: 'condition', header: 'Client Condition', width: 24 },
  { key: 'satisfaction', header: 'Client Satisfaction', width: 14 },
  { key: 'safetyConcerns', header: 'Safety Concerns', width: 24 },
  { key: 'instructions', header: 'Standing Instructions Acknowledged', width: 30 },
  { key: 'notes', header: 'Notes', width: 50 },
  { key: 'reviewNotes', header: 'Review Notes', width: 40 }
]);

const STATUS_LABEL = { pending_review: 'Pending review', submitted: 'Submitted', reviewed: 'Reviewed' };

// `entry` is publicVisitLog(row) plus clientName and reviews, the same shape
// the screen and the single-log PDF read. `timeLog` is the clock row for the
// shift the log was filed against, or null.
function exportRow(entry, timeLog, fmt = {}) {
  const d = (entry && entry.detail) || {};
  const tasks = Array.isArray(d.tasks) ? d.tasks : [];
  const fmtDateTime = fmt.dateTime || (v => String(v || ''));
  const onDay = entry.visitDate;
  const mins = timeLog && timeLog.clock_out_at ? Number(timeLog.total_minutes) : NaN;
  return {
    visitDate: entry.visitDate || '',
    clientName: entry.clientName || '',
    caregiverName: entry.caregiverName || '',
    licenseLevel: entry.licenseLevel ? String(entry.licenseLevel).toUpperCase() : '',
    visitType: entry.visitType || '',
    clockIn: timeLog && timeLog.clock_in_at ? sched.csvTime(timeLog.clock_in_at, onDay) : '',
    clockOut: timeLog && timeLog.clock_out_at ? sched.csvTime(timeLog.clock_out_at, onDay) : '',
    // A number, so the column sums in Excel. Blank when there is no completed
    // clock row: "not clocked" is not "zero hours".
    hours: Number.isFinite(mins) ? Math.round((mins / 60) * 100) / 100 : '',
    // Not a spreadsheet column: the PDF prints "4.87 hrs (4 hr 52 min)".
    minutes: Number.isFinite(mins) ? Math.round(mins) : null,
    status: STATUS_LABEL[entry.status] || String(entry.status || '').replace(/_/g, ' '),
    filedAt: entry.submittedAt ? fmtDateTime(entry.submittedAt) : '',
    filedOffline: entry.submittedOffline ? 'Yes' : '',
    tasksDone: tasks.filter(t => t.done).map(t => t.label + (t.note ? ` (${t.note})` : '')).join('; '),
    tasksNotDone: tasks.filter(t => !t.done).map(t => t.label + (t.note ? `: ${t.note}` : '')).join('; '),
    measurements: (d.measurements || []).map(m => `${m.label} ${m.value}`).join('; '),
    condition: (d.patientCondition || []).join(', '),
    satisfaction: d.satisfaction || '',
    safetyConcerns: (d.safetyConcerns || []).join(', '),
    instructions: (d.standingInstructionsAcknowledged || []).join('; '),
    notes: (d.narratives || []).map(n => `${n.label}: ${n.value}`).join('\n'),
    reviewNotes: (entry.reviews || []).map(r => `${r.byName || ''} (${fmtDateTime(r.at)}): ${r.note || ''}`).join('\n')
  };
}

// ---- A minimal .xlsx writer -------------------------------------------------
// One sheet, inline strings, numbers as numbers, a bold frozen header row and
// column widths. Built on zipWriter for the same reason that module exists: a
// PHI-bearing download is not where a new dependency tree belongs.
const xmlEscape = (s) => String(s)
  // Characters XML 1.0 cannot carry at all are dropped, not escaped.
  // eslint-disable-next-line no-control-regex
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const colName = (i) => { let n = i + 1, s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };

// An ISO day as an Excel serial date, so the column sorts and filters as dates.
const excelDate = (ymd) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
  return m ? (Date.UTC(+m[1], +m[2] - 1, +m[3]) - Date.UTC(1899, 11, 30)) / 86400000 : null;
};

function cellXml(ref, value, style) {
  const s = style ? ` s="${style}"` : '';
  if (typeof value === 'number' && Number.isFinite(value)) return `<c r="${ref}"${s}><v>${value}</v></c>`;
  if (value === null || value === undefined || value === '') return '';
  // Inline strings never evaluate, so a note starting with "=" stays text.
  return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${xmlEscape(value)}</t></is></c>`;
}

function toXlsx(columns, rows, { sheetName = 'Visit Logs', title, sumKeys = [] } = {}) {
  const lines = [];
  let r = 0;
  if (title) {
    r += 1;
    lines.push(`<row r="${r}">${cellXml(`A${r}`, title, 1)}</row>`);
    r += 1;   // a blank row under the title
  }
  r += 1;
  const headerRow = r;
  lines.push(`<row r="${r}">${columns.map((c, i) => cellXml(`${colName(i)}${r}`, c.header, 1)).join('')}</row>`);
  for (const row of rows || []) {
    r += 1;
    lines.push(`<row r="${r}">${columns.map((c, i) => {
      const serial = c.type === 'date' ? excelDate(row[c.key]) : null;
      return serial !== null ? cellXml(`${colName(i)}${r}`, serial, 3) : cellXml(`${colName(i)}${r}`, row[c.key], 2);
    }).join('')}</row>`);
  }
  // A totals line under the data (owner's pay-period use): blank row, then
  // the label in the first column and each summed column's total.
  const dataRows = (rows || []).length;
  if (sumKeys.length && dataRows) {
    r += 2;
    lines.push(`<row r="${r}">${columns.map((c, i) => {
      if (i === 0) return cellXml(`A${r}`, 'Total', 1);
      if (!sumKeys.includes(c.key)) return '';
      const total = rows.reduce((t, row) => t + (typeof row[c.key] === 'number' ? row[c.key] : 0), 0);
      return cellXml(`${colName(i)}${r}`, Math.round(total * 100) / 100, 1);
    }).join('')}</row>`);
  }
  const lastCol = colName(columns.length - 1);
  const sheet = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
    + `<sheetViews><sheetView workbookViewId="0"><pane ySplit="${headerRow}" topLeftCell="A${headerRow + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`
    + `<cols>${columns.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.width || 14}" customWidth="1"/>`).join('')}</cols>`
    + `<sheetData>${lines.join('')}</sheetData>`
    + (dataRows ? `<autoFilter ref="A${headerRow}:${lastCol}${headerRow + dataRows}"/>` : '')
    + '</worksheet>';
  const safeName = xmlEscape(String(sheetName).replace(/[\\/?*[\]:]/g, ' ').slice(0, 31));
  const files = {
    '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
      + '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
      + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
      + '</Types>',
    '_rels/.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
      + '</Relationships>',
    'xl/workbook.xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
      + `<sheets><sheet name="${safeName}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
      + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
      + '</Relationships>',
    // Style 1 = bold header; 2 = wrapped, top-aligned body text; 3 = a date.
    'xl/styles.xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
      + '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>'
      + '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
      + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
      + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
      + '<cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
      + '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>'
      + '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>'
      + '<xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top"/></xf></cellXfs>'
      + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
      + '</styleSheet>',
    'xl/worksheets/sheet1.xml': sheet
  };
  return createZip(Object.entries(files).map(([name, data]) => ({ name, data: Buffer.from(data, 'utf8') })));
}

module.exports = { EXPORT_COLUMNS, rangeError, inPeriod, logDay, exportRow, toXlsx, xmlEscape, excelDate };
