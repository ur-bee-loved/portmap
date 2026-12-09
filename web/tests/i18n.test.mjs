import { test } from 'node:test';
import assert from 'node:assert/strict';
import en from '../js/i18n/en.js';
import pt from '../js/i18n/pt.js';
import hub from '../../hub/strings.js';
import { LANGUAGES, detectLanguage, t, tn, tl } from '../js/i18n.js';

const placeholders = (value) => {
  const texts = typeof value === 'string' ? [value] : Array.isArray(value) ? value : Object.values(value);
  return [...new Set(texts.flatMap((s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1])))].sort();
};
const shape = (value) => (typeof value === 'string' ? 'text' : Array.isArray(value) ? `list${value.length}` : 'plural');

test('Portuguese has exactly the keys of English, in the same shape', () => {
  assert.deepEqual(Object.keys(pt).sort(), Object.keys(en).sort());
  for (const key of Object.keys(en)) assert.equal(shape(pt[key]), shape(en[key]), key);
});

test('every {placeholder} of English is in the Portuguese text, and the reverse', () => {
  for (const key of Object.keys(en)) assert.deepEqual(placeholders(pt[key]), placeholders(en[key]), key);
});

test('plural entries have the forms a language needs', () => {
  for (const [key, value] of Object.entries(en)) {
    if (shape(value) !== 'plural') continue;
    assert.ok(value.one && value.other, `en ${key}`);
    assert.ok(pt[key].one && pt[key].other, `pt ${key}`);
  }
});

test('the landing page has the same keys in both languages', () => {
  assert.deepEqual(Object.keys(hub.pt).sort(), Object.keys(hub.en).sort());
  for (const key of Object.keys(hub.en)) assert.deepEqual(placeholders(hub.pt[key]), placeholders(hub.en[key]), key);
});

test('language is chosen by ?lang=, then the remembered choice, then the browser, then English', () => {
  assert.deepEqual(detectLanguage({ search: '?lang=pt', stored: 'en', navigatorLanguages: ['en-US'] }), { code: 'pt', persist: true });
  assert.deepEqual(detectLanguage({ search: '', stored: 'en', navigatorLanguages: ['pt-BR'] }), { code: 'en', persist: false });
  assert.deepEqual(detectLanguage({ navigatorLanguages: ['pt-BR', 'en'] }), { code: 'pt', persist: false });
  assert.deepEqual(detectLanguage({ navigatorLanguages: ['pt-PT'] }), { code: 'pt', persist: false });
  assert.deepEqual(detectLanguage({ navigatorLanguages: ['es-ES', 'pt-BR'] }), { code: 'pt', persist: false });
  assert.deepEqual(detectLanguage({ navigatorLanguages: ['de-DE'] }), { code: 'en', persist: false });
  assert.deepEqual(detectLanguage({ search: '?lang=xx', stored: 'junk', navigatorLanguages: [] }), { code: 'en', persist: false });
});

test('every language has a name and a tag for the page', () => {
  for (const [code, info] of Object.entries(LANGUAGES)) {
    assert.ok(info.name && info.tag, code);
    assert.ok(code in { en, pt }, code);
  }
});

test('t fills placeholders, leaves unknown ones and falls back to the key', () => {
  assert.equal(t('common.save'), 'Save');
  assert.equal(t('import.done', { file: 'a.json' }), 'Imported a.json');
  assert.equal(t('import.done'), 'Imported {file}');
  assert.equal(t('no.such.key'), 'no.such.key');
});

test('tn picks the plural form, and the list helper returns lists', () => {
  assert.equal(tn('devices.ports', 1), '1 PORT');
  assert.equal(tn('devices.ports', 24), '24 PORTS');
  assert.equal(tn('devices.ports', 0), '0 PORTS');
  assert.equal(tn('device.shrinkMessage', 2, { list: '3, 4' }), 'Ports 3, 4 hold data that will be deleted. Continue?');
  assert.ok(tl('connected.kinds').includes('Printer'));
  assert.deepEqual(tl('common.save'), []);
});
