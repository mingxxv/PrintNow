import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  FIXTURES_DIR,
  getFakeCupsState,
  getJob,
  makePdfWithPages,
  startTestApp,
  uploadFile,
  waitForJob,
} from './helpers.js';

async function makePdfBytes(dir, pages = 1) {
  const pdfPath = path.join(dir, `test-${pages}.pdf`);
  await makePdfWithPages(pdfPath, pages);
  return fs.readFile(pdfPath);
}

test('serves the app shell, manifest, and printer status', async (t) => {
  const ctx = await startTestApp();
  t.after(() => ctx.cleanup());

  const home = await fetch(`${ctx.baseUrl}/`);
  assert.equal(home.status, 200);
  const html = await home.text();
  assert.match(html, /What would you like to print\?/);
  assert.match(html, /rel="manifest"/);
  assert.match(home.headers.get('content-security-policy'), /default-src 'self'/);

  const manifest = await fetch(`${ctx.baseUrl}/manifest.webmanifest`);
  assert.equal(manifest.status, 200);
  assert.match(manifest.headers.get('content-type'), /application\/manifest\+json/);
  const manifestJson = await manifest.json();
  assert.equal(manifestJson.display, 'standalone');
  assert.equal(manifestJson.short_name, 'Print');
  assert.ok(manifestJson.icons.some((icon) => icon.sizes === '512x512'));

  const status = await (await fetch(`${ctx.baseUrl}/api/status`)).json();
  assert.equal(status.printer.state, 'ready');
  assert.equal(status.config.defaultPaper, 'A4');
  assert.deepEqual(status.config.paperSizes, ['A4', 'Letter']);
});

test('PDF upload: preview, validation, print with settings, and completion', async (t) => {
  const ctx = await startTestApp({ autoCompleteMs: 350 });
  t.after(() => ctx.cleanup());

  const pdf = await makePdfBytes(ctx.dir, 2);
  const upload = await uploadFile(ctx.baseUrl, 'my document.pdf', pdf, 'application/pdf');
  assert.equal(upload.status, 202);
  const { job: accepted } = await upload.json();
  assert.equal(accepted.state, 'preparing');

  const ready = await waitForJob(ctx.baseUrl, accepted.id, (job) => job.state === 'ready');
  assert.equal(ready.pages, 2);
  assert.ok(ready.previewUrl);

  const preview = await fetch(`${ctx.baseUrl}${ready.previewUrl}`);
  assert.equal(preview.status, 200);
  assert.match(preview.headers.get('content-type'), /image\/png/);
  assert.ok(Buffer.from(await preview.arrayBuffer()).length > 500);

  const tooManyPages = await fetch(`${ctx.baseUrl}/api/jobs/${accepted.id}/print`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ copies: 1, paper: 'A4', pages: '3' }),
  });
  assert.equal(tooManyPages.status, 400);
  const pageError = await tooManyPages.json();
  assert.match(pageError.error.message, /2 pages/);

  const printResponse = await fetch(`${ctx.baseUrl}/api/jobs/${accepted.id}/print`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ copies: 2, paper: 'Letter', pages: '1-2' }),
  });
  assert.equal(printResponse.status, 200);
  const { job: printing } = await printResponse.json();
  assert.equal(printing.state, 'printing');
  assert.equal(printing.print.state, 'printing');
  assert.equal(printing.cancelAvailable, true);

  const cupsState = await getFakeCupsState(ctx.stateDir);
  assert.equal(cupsState.jobs.length, 1);
  const args = cupsState.jobs[0].args;
  assert.ok(args.includes('-n'));
  assert.equal(args[args.indexOf('-n') + 1], '2');
  assert.ok(args.includes('media=Letter'));
  assert.ok(args.includes('print-scaling=fit'));
  assert.ok(args.includes('page-ranges=1-2'));
  assert.ok(args.at(-1).endsWith('.pdf'));

  const done = await waitForJob(ctx.baseUrl, accepted.id, (job) => job.state === 'done');
  assert.equal(done.print.state, 'done');
  assert.equal(done.state, 'done');
});

test('text paste creates a printable PDF', async (t) => {
  const ctx = await startTestApp();
  t.after(() => ctx.cleanup());

  const response = await fetch(`${ctx.baseUrl}/api/jobs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'Hello from pasted text.\nSecond line.' }),
  });
  assert.equal(response.status, 202);
  const { job } = await response.json();
  assert.equal(job.kind, 'text');

  const ready = await waitForJob(ctx.baseUrl, job.id, (item) => item.state === 'ready');
  assert.equal(ready.pages, 1);
  assert.ok(ready.previewUrl);
  const preview = await fetch(`${ctx.baseUrl}${ready.previewUrl}`);
  assert.equal(preview.status, 200);

  const empty = await fetch(`${ctx.baseUrl}/api/jobs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: '   \n ' }),
  });
  assert.equal(empty.status, 400);
});

test('DOCX upload is converted and ready for preview', async (t) => {
  const version = spawnSync('soffice', ['--version'], { encoding: 'utf8' });
  if (version.status !== 0) {
    t.skip('LibreOffice is not installed on this test machine');
    return;
  }
  const ctx = await startTestApp();
  t.after(() => ctx.cleanup());

  const bytes = await fs.readFile(path.join(FIXTURES_DIR, 'sample.docx'));
  const response = await uploadFile(
    ctx.baseUrl,
    'sample.docx',
    bytes,
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  );
  assert.equal(response.status, 202);
  const { job } = await response.json();
  assert.equal(job.kind, 'docx');

  const ready = await waitForJob(ctx.baseUrl, job.id, (item) => item.state === 'ready', {
    timeoutMs: 30_000,
    intervalMs: 150,
  });
  assert.ok(ready.pages >= 1);
  assert.ok(ready.previewUrl);
  const preview = await fetch(`${ctx.baseUrl}${ready.previewUrl}`);
  assert.equal(preview.status, 200);
});

test('rejects wrong file types and reports missing jobs', async (t) => {
  const ctx = await startTestApp();
  t.after(() => ctx.cleanup());

  const wrong = await uploadFile(ctx.baseUrl, 'notes.txt', Buffer.from('hello'), 'text/plain');
  assert.equal(wrong.status, 400);
  const wrongBody = await wrong.json();
  assert.match(wrongBody.error.message, /PDF or a Word/);

  const fakePdf = await uploadFile(ctx.baseUrl, 'fake.pdf', Buffer.from('not really a pdf'), 'application/pdf');
  assert.equal(fakePdf.status, 202);
  const { job } = await fakePdf.json();
  const failed = await waitForJob(ctx.baseUrl, job.id, (item) => item.state === 'error');
  assert.equal(failed.state, 'error');
  assert.equal(failed.error.code, 'invalid_pdf');

  const missing = await getJob(ctx.baseUrl, '00000000-0000-4000-8000-000000000000');
  assert.equal(missing.response.status, 404);
});

test('a second print request is rejected while the first is still printing, and cancel works', async (t) => {
  const ctx = await startTestApp({ autoCompleteMs: 4000 });
  t.after(() => ctx.cleanup());

  const pdf = await makePdfBytes(ctx.dir, 1);
  const upload = await uploadFile(ctx.baseUrl, 'slow.pdf', pdf, 'application/pdf');
  const { job } = await upload.json();
  await waitForJob(ctx.baseUrl, job.id, (item) => item.state === 'ready');

  const printOnce = await fetch(`${ctx.baseUrl}/api/jobs/${job.id}/print`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ copies: 1 }),
  });
  assert.equal(printOnce.status, 200);

  const printTwice = await fetch(`${ctx.baseUrl}/api/jobs/${job.id}/print`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ copies: 1 }),
  });
  assert.equal(printTwice.status, 409);
  const twiceBody = await printTwice.json();
  assert.equal(twiceBody.error.code, 'already_printing');

  const canceled = await fetch(`${ctx.baseUrl}/api/jobs/${job.id}/cancel`, { method: 'POST' });
  assert.equal(canceled.status, 200);
  const canceledBody = await canceled.json();
  assert.equal(canceledBody.job.state, 'canceled');
  assert.equal(canceledBody.job.print.state, 'canceled');
});
