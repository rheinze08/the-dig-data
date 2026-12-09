import assert from 'node:assert/strict';
import {test} from 'node:test';
import {reconcilePhotos} from '../lib/photo-pass.mjs';

const photos = Array.from({length: 8}, (_, i) => 'https://photos.example/' + i);
const sale = (id, date) => ({id, title: 'Estate sale ' + id, sessions: [{date}], photoUrls: photos});
const read = {keywords: ['desks', 'chairs', 'lamps'], contentsLine: 'Desks with chairs and lamps.', readAt: '2026-11-20T01:02:03Z'};

test('queue uses first observation, stable opening-date/id ties, distinct IDs and actual source URLs', () => {
  const original = Array.from({length: 62}, (_, i) => sale('old-' + String(i).padStart(2, '0'), '2026-12-01'));
  const initial = reconcilePhotos({houston: {sales: original}}, {}, {}, '2026-11-20T01:00:00.000Z');
  const latest = {...sale('new', '2026-11-22'), photoUrls: [null, 'data:image/png,xxx', 'https://', photos[0], photos[0]]};
  const fresh = [
    ...original, latest, sale('z', '2026-11-21'), sale('a', '2026-11-21'), {...sale('no-photo', '2026-12-05'), photoUrls: []},
  ];
  const result = reconcilePhotos({houston: {sales: fresh}, austin: {sales: [sale('new', '2026-11-22')]}},
    {'old-00': read}, initial.state, '2026-11-21T01:00:00.000Z');
  assert.equal(result.queue.length, 60);
  assert.deepEqual(result.queue.slice(0, 4).map(entry => entry.id), ['new', 'a', 'z', 'old-01']);
  assert.deepEqual(result.queue[0], {id: 'new', title: latest.title, city: 'houston', photoUrls: photos.slice(0, 6)});
  assert.equal(new Set(result.queue.map(entry => entry.id)).size, 60);
  assert.ok(result.queue.every(entry => entry.photoUrls.length <= 6 && entry.photoUrls.length > 0));
  assert.ok(result.queue.every(entry => entry.id !== 'no-photo' && entry.id !== 'old-00'));
  assert.equal(result.state['old-00'].firstSeen, initial.state['old-00'].firstSeen);
});

test('merged sale carries over photo read and earliest firstSeen from any member alias', () => {
  const baytownRead = {
    keywords: ['Barbie dolls', 'Christmas ornaments', 'scarves'],
    contentsLine: 'Boxed Barbie dolls share the room with Christmas ornaments and scarves.',
    readAt: '2026-12-03T14:19:04.587Z',
  };
  const mergedSale = {
    id: 'f0e9ddbc9e189764',
    aliases: ['6110487998d2b3e8', '73bcb5f50d091fa0'],
    title: "Hunter's Creek Lane Estate Sale",
    sessions: [{date: '2026-12-09'}],
    photoUrls: photos,
    photoKeywords: ['furniture', 'antiques', 'lamps'],
    contentsLine: 'Furniture, antiques and lamps.',
  };
  const previous = {
    '6110487998d2b3e8': {firstSeen: '2026-12-03T04:45:39.448Z', originals: {houston: {photoKeywords: []}}},
    '73bcb5f50d091fa0': {firstSeen: '2026-12-04T04:45:39.448Z'},
  };
  const result = reconcilePhotos({houston: {sales: [mergedSale]}}, {'6110487998d2b3e8': baytownRead},
    previous, '2026-12-08T22:20:45.507Z');
  assert.equal(mergedSale.photoRead, true);
  assert.deepEqual(mergedSale.photoKeywords, baytownRead.keywords);
  assert.equal(mergedSale.contentsLine, baytownRead.contentsLine);
  assert.deepEqual(result.reads, {f0e9ddbc9e189764: baytownRead});
  assert.equal(result.state.f0e9ddbc9e189764.firstSeen, '2026-12-03T04:45:39.448Z');
  assert.deepEqual(result.state.f0e9ddbc9e189764.originals.houston, {
    photoKeywords: ['furniture', 'antiques', 'lamps'],
    contentsLine: 'Furniture, antiques and lamps.',
  });
  assert.deepEqual(result.queue, []);
  assert.ok(result.changedCities.has('houston'));

  // Undoing the re-keyed read restores the merged sale's saved source signals.
  const undone = reconcilePhotos({houston: {sales: [mergedSale]}}, {}, result.state, '2026-12-09T15:00:00.000Z');
  assert.equal(mergedSale.photoRead, undefined);
  assert.deepEqual(mergedSale.photoKeywords, ['furniture', 'antiques', 'lamps']);
  assert.equal(mergedSale.contentsLine, 'Furniture, antiques and lamps.');
  assert.equal(undone.queue.length, 1);
});

test('reconcilePhotos keeps primary read when both members were read and prefers newest read among aliases', () => {
  const olderRead = {keywords: ['desks', 'chairs', 'lamps'], contentsLine: 'Desks, chairs and lamps.', readAt: '2026-11-30T14:00:00Z'};
  const newerRead = {keywords: ['books', 'art', 'rugs'], contentsLine: 'Books, art and rugs.', readAt: '2026-12-05T14:00:00Z'};

  const primaryBoth = {...sale('primary', '2026-12-11'), aliases: ['alias-1']};
  const bothResult = reconcilePhotos({atlanta: {sales: [primaryBoth]}},
    {primary: olderRead, 'alias-1': newerRead}, {}, '2026-12-09T15:00:00Z');
  assert.equal(primaryBoth.contentsLine, olderRead.contentsLine);
  assert.deepEqual(bothResult.reads, {primary: olderRead});

  const onlyAliases = {...sale('merged', '2026-12-11'), aliases: ['alias-a', 'alias-b']};
  const aliasResult = reconcilePhotos({atlanta: {sales: [onlyAliases]}},
    {'alias-a': olderRead, 'alias-b': newerRead}, {}, '2026-12-09T15:00:00Z');
  assert.equal(onlyAliases.contentsLine, newerRead.contentsLine);
  assert.deepEqual(aliasResult.reads, {merged: newerRead});
});
