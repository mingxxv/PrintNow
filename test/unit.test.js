import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCopies, parsePageRange, validatePrintOptions, cleanDisplayName } from '../src/lib/validate.js';
import { parsePrinterState } from '../src/printer.js';
import { normalizePaper, loadConfig } from '../src/config.js';
import { AppError } from '../src/errors.js';

test('parsePageRange returns null for all pages', () => {
  assert.equal(parsePageRange('', 5), null);
  assert.equal(parsePageRange('all', 5), null);
  assert.equal(parsePageRange(null, 5), null);
});

test('parsePageRange normalizes ranges and lists', () => {
  assert.equal(parsePageRange('1', 10), '1');
  assert.equal(parsePageRange(' 1 - 3 , 5 ', 10), '1-3,5');
  assert.equal(parsePageRange('2-2', 10), '2');
  assert.equal(parsePageRange('1,1,2-3', 3), '1,1,2-3');
});

test('parsePageRange rejects bad values', () => {
  for (const value of ['0', '4', '5-3', '1-', 'abc', '1,,2']) {
    assert.throws(() => parsePageRange(value, 3), (error) => error instanceof AppError && error.status === 400);
  }
  assert.throws(() => parsePageRange('4', 3), /3 pages/);
});

test('parseCopies enforces bounds', () => {
  assert.equal(parseCopies(undefined), 1);
  assert.equal(parseCopies('3'), 3);
  assert.throws(() => parseCopies(0), /at least 1/);
  assert.throws(() => parseCopies(4, 3), /up to 3/);
  assert.throws(() => parseCopies(1.5), /whole number/);
});

test('validatePrintOptions picks sane defaults', () => {
  assert.deepEqual(
    validatePrintOptions({}, { pageCount: 5, defaultPaper: 'A4' }),
    { copies: 1, paper: 'A4', pageRanges: null },
  );
  assert.deepEqual(
    validatePrintOptions({ copies: '2', paper: 'letter', pages: '1-2' }, { pageCount: 5 }),
    { copies: 2, paper: 'Letter', pageRanges: '1-2' },
  );
  assert.throws(() => validatePrintOptions({ paper: 'A3' }, { pageCount: 1 }), /A4 or Letter/);
});

test('normalizePaper handles common spellings', () => {
  assert.equal(normalizePaper('A4'), 'A4');
  assert.equal(normalizePaper('letter'), 'Letter');
  assert.equal(normalizePaper('US-Letter'), 'Letter');
  assert.equal(normalizePaper('A3'), null);
});

test('cleanDisplayName keeps only a safe basename', () => {
  assert.equal(cleanDisplayName('../../etc/passwd'), 'passwd');
  assert.equal(cleanDisplayName('C:\\Users\\me\\My File.pdf'), 'My File.pdf');
  assert.equal(cleanDisplayName('  \n\t  '), 'Document');
  assert.equal(cleanDisplayName('a'.repeat(200)).length, 120);
});

test('parsePrinterState handles CUPS lpstat lines', () => {
  assert.equal(parsePrinterState('printer HP_M28w is idle.  enabled since Mon').state, 'ready');
  assert.equal(parsePrinterState('printer HP_M28w is printing.  enabled since Mon').state, 'printing');
  assert.equal(parsePrinterState('printer HP_M28w is idle.  disabled since Mon').state, 'disabled');
  assert.equal(parsePrinterState('printer HP_M28w is paused.  enabled since Mon').state, 'paused');
  assert.equal(parsePrinterState('printer HP_M28w is stopped.  enabled since Mon').state, 'stopped');
  assert.equal(parsePrinterState('printer HP_M28w is idle.  enabled since Mon', {}).state, 'ready');
  assert.equal(parsePrinterState('lpstat: Unknown printer').state, 'unknown');
});

test('loadConfig requires TLS key and cert together', () => {
  assert.throws(() => loadConfig({ TLS_KEY_PATH: '/tmp/key' }), /set together/);
  assert.throws(() => loadConfig({ DEFAULT_PAPER: 'A3' }), /DEFAULT_PAPER/);
  const config = loadConfig({ PORT: '9000' });
  assert.equal(config.port, 9000);
  assert.equal(config.tls, false);
  const tlsConfig = loadConfig({
    TLS_KEY_PATH: '/tmp/key.pem',
    TLS_CERT_PATH: '/tmp/cert.pem',
  });
  assert.equal(tlsConfig.port, 443);
  assert.equal(tlsConfig.httpPort, 80);
  assert.equal(tlsConfig.tls, true);
});
