// `orca plugin test .` runs this in Node.
import { readFileSync } from 'node:fs'
import { assert, test } from 'orca/testing'
import { ENGLISH, languageOf, reasonText, t, TRANSLATIONS } from './i18n'

const markers = (text: string) => [...text.matchAll(/\{\w+\}/g)].map((m) => m[0]).sort()

test('every language has every English text, with the same values in it', () => {
  for (const [language, dictionary] of Object.entries(TRANSLATIONS)) {
    for (const english of ENGLISH) {
      const translated = dictionary[english]
      assert.ok(translated?.trim(), `${language} misses "${english}"`)
      assert.deepEqual(markers(translated), markers(english), `${language} "${english}" keeps its values`)
    }
    assert.deepEqual(Object.keys(dictionary).filter((key) => !(ENGLISH as readonly string[]).includes(key)), [], `${language} has no stray keys`)
  }
})

test('every text the code draws is listed in English', () => {
  const drawn = ['panel.tsx', 'worker.ts', 'rank.ts']
    .map((file) => readFileSync(new URL(file, import.meta.url), 'utf8'))
    .flatMap((source) => [...source.matchAll(/\bt\(\s*\w+,\s*(['"])(.+?)\1/g)].map((m) => m[2]))
  assert.ok(drawn.length >= 10, `found the calls: ${drawn.length}`)
  assert.deepEqual(drawn.filter((text) => !(ENGLISH as readonly string[]).includes(text)), [])
})

test('an unknown setting value and a missing entry read English', () => {
  for (const value of [undefined, null, '', 'xx', 'EN', 'toString', 'constructor', 7]) assert.equal(languageOf(value), 'en')
  assert.equal(languageOf('ar'), 'ar')
  assert.equal(t('de', 'a text no dictionary has'), 'a text no dictionary has')
  assert.equal(reasonText('de', 'constructor'), 'constructor')
  assert.equal(t('de', '{host}: incomplete scan', { host: 'build-box' }), 'build-box: Suche unvollständig')
  assert.equal(reasonText('es', 'ssh exit 255'), 'ssh terminó con código 255')
  assert.equal(reasonText('de', 'Orca did not list its agents'), 'Orca hat seine Agenten nicht aufgelistet')
  assert.equal(reasonText('fr', 'a reason this version does not know'), 'a reason this version does not know')
  assert.equal(reasonText('de', 'remote text {toString}'), 'remote text {toString}')
  assert.equal(reasonText('de', 255), '255')
  assert.equal(reasonText('de', undefined), '')
  assert.equal(reasonText('de', JSON.parse('{"toString":1}')), '')
  assert.equal(reasonText('de', JSON.parse('[{"toString":1}]')), '')
})
