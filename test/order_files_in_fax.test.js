'use strict';
// 2026-12-08 (owner): a referral faxes with the files attached to its order
// (the F2F note). Mutations each confirmed to fail a test here:
//   M1 order files are not added to the requisition
//   M2 an unreadable file is dropped quietly instead of reported
//   M3 the fax route sends despite an unreadable file
//   M4 an image file is passed through unconverted
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { PDFDocument } = require('pdf-lib');
const ofp = require('../orderFilePages');

const pdfBuf = async (pages = 1) => { const d = await PDFDocument.create(); for (let i = 0; i < pages; i++) d.addPage(); return Buffer.from(await d.save()); };
// 1x1 PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

test('PDF and image files become PDF pages, in attach order', async () => {
  const a = await pdfBuf(2);
  const order = { orderFiles: [
    { id: '1', label: 'F2F note 9/24', driveFileId: 'd1' },
    { id: '2', fileName: 'scan.png', driveFileId: 'd2' }
  ] };
  const store = { d1: a, d2: PNG };
  const r = await ofp.collectOrderFiles(order, (f) => store[f.driveFileId]);
  assert.deepStrictEqual(r.included, ['F2F note 9/24', 'scan.png']);
  assert.strictEqual(r.failed.length, 0);
  assert.strictEqual((await PDFDocument.load(r.buffers[0])).getPageCount(), 2);
  const img = await PDFDocument.load(r.buffers[1]);
  assert.strictEqual(img.getPageCount(), 1);
  assert.ok(r.buffers[1].slice(0, 4).toString() === '%PDF');
});

test('an unreadable or missing file is reported by name, not dropped', async () => {
  const order = { orderFiles: [
    { id: '1', label: 'F2F', driveFileId: 'd1' },
    { id: '2', label: 'Gone', driveFileId: null },
    { id: '3', label: 'Down', driveFileId: 'd3' }
  ] };
  const r = await ofp.collectOrderFiles(order, (f) => { if (f.driveFileId === 'd3') throw new Error('Drive unavailable'); return Buffer.from('hello world'); });
  assert.deepStrictEqual(r.failed.map(f => f.name), ['F2F', 'Gone', 'Down']);
  assert.strictEqual(r.buffers.length, 0);
});

test('the requisition carries the order files and the fax refuses on a failure', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8').replace(/^\s*\/\/[^\n]*$/gm, '');
  const render = src.slice(src.indexOf('const renderOrderRequisition ='), src.indexOf('const fileAndStampRequisition ='));
  assert.match(render, /orderFilePages\.collectOrderFiles\(order,/);
  assert.match(render, /attachments\.push\(\.\.\.ofs\.buffers\)/);
  assert.match(render, /orderFilesFailed: ofs\.failed/);
  const fax = src.slice(src.indexOf("app.post('/api/clinical/orders/:orderId/fax'"));
  const refuse = fax.indexOf("code: 'ORDER_FILE_UNREADABLE'");
  const send = fax.indexOf('ringrx.sendFax(');
  assert.ok(refuse > 0 && send > refuse, 'the refusal must come before the send');
  assert.match(fax, /if \(built\.orderFilesFailed && built\.orderFilesFailed\.length\)/);
});
