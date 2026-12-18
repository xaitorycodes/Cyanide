import assert from 'node:assert/strict';
import { romanizeLine, hasNonLatinScript } from '../src/utils/romanizer';
import {
  normalizeKuGouLrc,
  rankLyricsCandidates,
  ttmlToEnhancedLrc,
} from '../server/lyricsProviders';
import {
  extractGoogleTranslateText,
  mapLanguageToIsoCode,
  parseTranslatedBatch,
} from '../server/lyricsTranslator';
import { fallbackArtworkPalette } from '../src/utils/artworkPalette';

function testRomanizer() {
  // Hangul decomposition
  assert.equal(romanizeLine('안녕하세요'), 'annyeonghaseyo');
  assert.equal(romanizeLine('사랑해'), 'saranghae');
  assert.equal(hasNonLatinScript('안녕하세요'), true);

  // Hiragana + Katakana + sokuon + prolonged vowel mark
  assert.equal(romanizeLine('ありがとう'), 'arigatou');
  assert.equal(romanizeLine('サクラ'), 'sakura');
  assert.equal(romanizeLine('ずっと'), 'zutto');
  assert.equal(romanizeLine('スター'), 'sutaa');

  // Cyrillic & Greek
  assert.equal(romanizeLine('Привет мир'), 'Privet mir');
  assert.equal(romanizeLine('Αθήνα'), 'Athina');

  // Latin returns undefined (no redundant romanization lines)
  assert.equal(hasNonLatinScript('Hello world'), false);
  assert.equal(romanizeLine('Hello world'), undefined);
}

function testLyricsProvidersHelpers() {
  // TTML parsing into Enhanced LRC
  const ttml = `
    <tt><body><div>
      <p begin="00:12.500"><span begin="00:12.500">Hello </span><span begin="00:13.100">world</span></p>
      <p begin="00:15.000"><span begin="00:15.000">Second </span><span begin="00:15.600">line</span></p>
    </div></body></tt>
  `;
  const parsed = ttmlToEnhancedLrc(ttml);
  assert.ok(parsed);
  assert.equal(parsed.wordTimed, true);
  assert.ok(parsed.syncedLyrics.includes('[00:12.500]<00:12.500>Hello <00:13.100>world'));
  assert.ok(parsed.plainLyrics.includes('Second line'));

  // KuGou normalization strips credit header/footer lines
  const rawKugou = [
    '[00:00.00]作词：Someone',
    '[00:01.00]作曲：Someone Else',
    '[00:10.00]Real lyric line one',
    '[00:14.00]Real lyric line two',
    '[03:20.00]制作人：Producer',
  ].join('\n');
  const normKugou = normalizeKuGouLrc(rawKugou);
  assert.equal(normKugou, '[00:10.00]Real lyric line one\n[00:14.00]Real lyric line two');

  // Ranking prioritizes wordTimed > synced > plain and deduplicates providers
  const ranked = rankLyricsCandidates(
    [
      { provider: 'plain-one', synced: false, wordTimed: false, syncedLyrics: '', plainLyrics: 'a', durationSec: 200 },
      { provider: 'lrclib-search', synced: true, wordTimed: false, syncedLyrics: '[00:01.00]a', plainLyrics: 'a', durationSec: 200 },
      { provider: 'lyricsplus-apple', synced: true, wordTimed: true, syncedLyrics: '[00:01.00]<00:01.00>a', plainLyrics: 'a', durationSec: 200 },
      { provider: 'lrclib-search', synced: true, wordTimed: false, syncedLyrics: '[00:02.00]dup', plainLyrics: 'dup', durationSec: 200 },
    ],
    200,
  );
  assert.equal(ranked.length, 3);
  assert.equal(ranked[0].provider, 'lyricsplus-apple');
  assert.equal(ranked[1].provider, 'lrclib-search');
  assert.equal(ranked[2].provider, 'plain-one');
}

function testTranslatorHelpers() {
  assert.equal(mapLanguageToIsoCode('Japanese'), 'ja');
  assert.equal(mapLanguageToIsoCode('Korean'), 'ko');
  assert.equal(mapLanguageToIsoCode('Spanish'), 'es');
  assert.equal(mapLanguageToIsoCode('pt'), 'pt');

  const gtxSample = [
    [
      ['Line one translated\n|||\n', 'Original 1', null, null, 1],
      ['Line two translated', 'Original 2', null, null, 1],
    ],
    null,
    'es',
  ];
  const joined = extractGoogleTranslateText(gtxSample);
  assert.deepEqual(parseTranslatedBatch(joined, 2), ['Line one translated', 'Line two translated']);
}

function testArtworkFallback() {
  const pal = fallbackArtworkPalette('track-123');
  assert.match(pal.primary, /^#[0-9a-f]{6}$/i);
  assert.match(pal.secondary, /^#[0-9a-f]{6}$/i);
}

testRomanizer();
testLyricsProvidersHelpers();
testTranslatorHelpers();
testArtworkFallback();

console.log('Stage 1 unit checks passed.');
