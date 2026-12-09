// The refresh path end to end, with a stand-in collector and a temporary home.
// node --test collector/test/*.test.mjs
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {dirUrl} from '../lib/config.mjs';
import {refresh} from '../lib/refresh.mjs';

const city = (slug, status) => ({
  slug, name: slug[0].toUpperCase() + slug.slice(1), state: {code: 'TX', name: 'Texas'},
  center: {lat: 30, lng: -97, label: 'downtown'}, radiusMiles: 25, timeZone: 'America/Chicago', status,
  sources: {estateSalesNet: {directory: 'https://www.estatesales.net/TX/Austin/78701'}},
});

async function makeHome(cities) {
  const dir = await mkdtemp(join(tmpdir(), 'dig-refresh-'));
  await mkdir(join(dir, 'collector/config'), {recursive: true});
  await mkdir(join(dir, 'collector/state'), {recursive: true});
  await writeFile(join(dir, 'collector/config/cities.json'), JSON.stringify({
    defaultCity: 'houston', publicFeedBase: 'https://raw.githubusercontent.com/rheinze08/the-dig-data/main', cities,
  }, null, 2) + '\n');
  await writeFile(join(dir, 'collector/config/discovery-zips.json'), JSON.stringify({
    cities: Object.fromEntries(cities.map(entry => [entry.slug, {zips: ['77001']}])),
  }));
  return dir;
}

const json = async (dir, path) => JSON.parse(await readFile(join(dir, path), 'utf8'));
const offsetDate = (date, days) => new Date(Date.parse(date + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);
const sale = (slug, n, date) => ({
  id: `${slug}-${n}`, title: n === 0 ? 'Tools & Furniture' : 'Estate Sale', company: n % 2 ? 'Acme Estate Sales' : null,
  streetAddress: null, city: 'Somewhere', state: 'TX', zip: '77001', addressHidden: true,
  sessions: [1, -1].map(days => ({date: offsetDate(date, days), start: '09:00', end: '15:00'})),
  sources: [{name: 'EstateSales.net', url: `https://www.estatesales.net/TX/X/77001/${n}`}],
  categories: n === 0 ? ['tools', 'furniture'] : [], lat: 30, lng: -97, approximate: true,
});

// Stands in for collect.mjs: `plan[slug]` is the sale count to write, or false to fail.
let tick = 0;
function collector(dir, date, plan) {
  return async entry => {
    if (plan[entry.slug] === false) return false;
    await mkdir(join(dir, 'cities', entry.slug), {recursive: true});
    const feed = {asOf: date, collectedAt: `${date}T11:00:00.${String(tick++).padStart(3, '0')}Z`,
      window: {start: date, end: date, timeZone: 'America/Chicago'},
      sales: Array.from({length: plan[entry.slug]}, (_, n) => sale(entry.slug, n, date))};
    await writeFile(join(dir, 'cities', entry.slug, 'sales.json'), JSON.stringify(feed, null, 2) + '\n');
    return true;
  };
}

const quiet = () => {};
const day = (dir, date, plan) => refresh({home: dirUrl(dir), collect: collector(dir, date, plan), log: quiet,
  now: () => new Date(date + 'T17:00:00Z')});

test('proving cities publish, earn their way on, and Houston never regresses', async () => {
  const dir = await makeHome([city('houston', 'live'), city('austin', 'proving'), city('waco', 'proving')]);
  try {
    // Day 1: all three collect. Proving feeds are published and marked proving.
    let outcome = await day(dir, '2026-11-20', {houston: 28, austin: 26, waco: 12});
    assert.deepEqual(outcome.failed, []);
    assert.deepEqual(outcome.promoted, []);
    let index = await json(dir, 'cities.json');
    assert.deepEqual(index.cities.map(c => [c.slug, c.status, c.enabled, c.sales, c.cleanRuns]),
      [['houston', 'live', true, 28, 1], ['austin', 'proving', false, 26, 1], ['waco', 'proving', false, 12, 1]]);
    assert.equal(index.cities[1].feedUrl, 'https://raw.githubusercontent.com/rheinze08/the-dig-data/main/cities/austin/sales.json');
    assert.equal(index.cities[1].collectedAt, (await json(dir, 'cities/austin/sales.json')).collectedAt);
    // The root feed is Houston's feed, byte for byte.
    assert.deepEqual(await readFile(join(dir, 'sales.json')), await readFile(join(dir, 'cities/houston/sales.json')));

    // search.json carries every sale from live and proving cities.
    let search = await json(dir, 'search.json');
    assert.equal(search.sales.length, 28 + 26 + 12);
    assert.deepEqual(Object.keys(search.sales[0]), ['id', 'citySlug', 'cityName', 'status', 'title', 'company',
      'categories', 'firstDate', 'lastDate', 'lat', 'lng', 'approximate', 'sources']);
    const first = search.sales.find(entry => entry.id === 'austin-0');
    assert.deepEqual([first.citySlug, first.cityName, first.status, first.firstDate, first.lastDate, first.categories],
      ['austin', 'Austin', 'proving', '2026-11-19', '2026-11-21', ['tools', 'furniture']]);
    assert.equal(first.sources[0].url, 'https://www.estatesales.net/TX/X/77001/0');

    // A second run the same day changes no streak.
    await day(dir, '2026-11-20', {houston: 28, austin: 26, waco: 12});
    assert.equal((await json(dir, 'cities.json')).cities[1].cleanRuns, 1);

    // Day 2: Houston fails. Its feed and status stay; its streak resets; the others publish.
    const houstonBefore = await readFile(join(dir, 'cities/houston/sales.json'));
    outcome = await day(dir, '2026-11-21', {houston: false, austin: 27, waco: 30});
    assert.deepEqual(outcome.failed, ['houston']);
    index = await json(dir, 'cities.json');
    assert.deepEqual(index.cities.map(c => [c.slug, c.status, c.enabled, c.sales, c.cleanRuns]),
      [['houston', 'live', true, 28, 0], ['austin', 'proving', false, 27, 2], ['waco', 'proving', false, 30, 2]]);
    assert.deepEqual(await readFile(join(dir, 'cities/houston/sales.json')), houstonBefore);
    assert.deepEqual(await readFile(join(dir, 'sales.json')), houstonBefore);
    assert.equal((await json(dir, 'search.json')).sales.length, 28 + 27 + 30);

    // Day 3: Austin has 3 clean runs and 26 sales, so it goes live. Waco has 3 clean runs
    // but only 24 sales, so it stays proving.
    outcome = await day(dir, '2026-11-22', {houston: 29, austin: 26, waco: 24});
    assert.deepEqual(outcome.promoted, ['austin']);
    index = await json(dir, 'cities.json');
    assert.deepEqual(index.cities.map(c => [c.slug, c.status, c.enabled, c.cleanRuns]),
      [['houston', 'live', true, 1], ['austin', 'live', true, 3], ['waco', 'proving', false, 3]]);
    let config = await json(dir, 'collector/config/cities.json');
    assert.deepEqual(config.cities.map(c => c.status), ['live', 'live', 'proving']);
    assert.equal(config.cities[1].discoveryZips, undefined);
    assert.equal((await json(dir, 'collector/state/runs.json')).cities.austin.promotedOn, '2026-11-22');
    search = await json(dir, 'search.json');
    assert.equal(search.sales.find(entry => entry.citySlug === 'austin').status, 'live');

    // Day 4: Waco fails. Its streak resets to 0, so 25 sales tomorrow will not promote it.
    await day(dir, '2026-11-23', {houston: 29, austin: 26, waco: false});
    outcome = await day(dir, '2026-11-24', {houston: 29, austin: 26, waco: 40});
    assert.deepEqual(outcome.promoted, []);
    index = await json(dir, 'cities.json');
    assert.deepEqual(index.cities[2].cleanRuns, 1);
    assert.equal(index.cities[2].status, 'proving');

    // A live city that fails stays live, whatever its streak or count.
    await day(dir, '2026-11-25', {houston: 29, austin: false, waco: 40});
    config = await json(dir, 'collector/config/cities.json');
    assert.deepEqual(config.cities.map(c => c.status), ['live', 'live', 'proving']);
  } finally {
    await rm(dir, {recursive: true});
  }
});

test('a city that has never collected is listed without a feed', async () => {
  const dir = await makeHome([city('houston', 'live'), city('austin', 'proving')]);
  try {
    const outcome = await day(dir, '2026-11-20', {houston: 28, austin: false});
    assert.deepEqual(outcome.failed, ['austin']);
    const entry = (await json(dir, 'cities.json')).cities[1];
    assert.deepEqual([entry.status, entry.feedUrl, entry.sales, entry.collectedAt, entry.cleanRuns], ['proving', null, null, null, 0]);
    assert.equal((await json(dir, 'search.json')).sales.length, 28);
  } finally {
    await rm(dir, {recursive: true});
  }
});

test('a city dropped from the config loses its feed', async () => {
  const dir = await makeHome([city('houston', 'live'), city('austin', 'proving')]);
  try {
    await day(dir, '2026-11-20', {houston: 28, austin: 26});
    const config = await json(dir, 'collector/config/cities.json');
    config.cities.pop();
    await writeFile(join(dir, 'collector/config/cities.json'), JSON.stringify(config, null, 2));
    await day(dir, '2026-11-21', {houston: 28});
    await assert.rejects(readFile(join(dir, 'cities/austin/sales.json')), {code: 'ENOENT'});
    assert.deepEqual((await json(dir, 'cities.json')).cities.map(c => c.slug), ['houston']);
    assert.equal((await json(dir, 'collector/state/runs.json')).cities.austin, undefined);
  } finally {
    await rm(dir, {recursive: true});
  }
});

test('index-only rebuilds the public files without moving a streak', async () => {
  const dir = await makeHome([city('houston', 'live'), city('austin', 'proving')]);
  try {
    await day(dir, '2026-11-20', {houston: 28, austin: 26});
    const runs = await readFile(join(dir, 'collector/state/runs.json'), 'utf8');
    await rm(join(dir, 'cities.json'));
    await rm(join(dir, 'search.json'));
    await refresh({home: dirUrl(dir), log: quiet, now: () => new Date('2026-11-25T17:00:00Z')});
    assert.equal(await readFile(join(dir, 'collector/state/runs.json'), 'utf8'), runs);
    assert.deepEqual((await json(dir, 'cities.json')).cities.map(c => [c.cleanRuns, c.sales]), [[1, 0], [1, 0]]);
    assert.equal((await json(dir, 'search.json')).sales.length, 0);
  } finally {
    await rm(dir, {recursive: true});
  }
});

test('publication drops ended sales at local midnight, including from failed-city feeds', async t => {
  const cities = [['houston', 'America/Chicago'], ['phoenix', 'America/Phoenix'], ['atlanta', 'America/New_York']]
    .map(([slug, timeZone]) => ({...city(slug, 'live'), timeZone}));
  const dir = await makeHome(cities);
  t.after(() => rm(dir, {recursive: true}));
  const date = '2026-12-06';
  const writeFixtures = async entry => {
    await collector(dir, date, {[entry.slug]: 3})(entry);
    const path = join(dir, 'cities', entry.slug, 'sales.json');
    const feed = JSON.parse(await readFile(path));
    // Yesterday, today with posted hours already over, and an in-progress sale with unsorted sessions.
    feed.sales[0].sessions = [{date: '2026-12-05'}];
    feed.sales[1].sessions = [{date, end: '09:00'}];
    feed.sales[2].sessions = [{date: '2026-12-08'}, {date: '2026-12-05'}];
    feed.counts = {sales: 3, listings: 3, duplicates: 0, candidates: 4};
    feed.coverage = {'EstateSales.net': {included: 3, candidates: 4}};
    await writeFile(path, JSON.stringify(feed));
    return true;
  };
  const home = dirUrl(dir);
  await refresh({home, collect: writeFixtures, log: quiet, now: () => new Date('2026-12-07T04:59:59Z')});
  const result = await refresh({home, collect: async () => false, log: quiet, now: () => new Date('2026-12-07T05:00:00Z')});
  assert.deepEqual(result.report.map(city => [city.slug, city.ok, city.sales]),
    [['houston', false, 2], ['phoenix', false, 2], ['atlanta', false, 1]]);
  const search = await json(dir, 'search.json');
  assert.deepEqual(search.sales.map(s => s.id), ['houston-1', 'houston-2', 'phoenix-1', 'phoenix-2', 'atlanta-2']);
  assert.deepEqual(search.cities.map(c => c.sales), [2, 2, 1]);
  assert.deepEqual(search.cities.map(c => c.timeZone), cities.map(c => c.timeZone));
  assert.deepEqual((await json(dir, 'cities.json')).cities.map(c => c.sales), [2, 2, 1]);
  const atlanta = await json(dir, 'cities/atlanta/sales.json');
  assert.deepEqual(atlanta.sales[0].sessions, [{date: '2026-12-08'}, {date: '2026-12-05'}]);
  assert.deepEqual(atlanta.counts, {sales: 1, listings: 1, duplicates: 0, candidates: 4});
  assert.deepEqual(atlanta.coverage['EstateSales.net'], {included: 1, candidates: 4});
  assert.equal(atlanta.asOf, date);
  assert.deepEqual((await json(dir, 'sales.json')).sales.map(s => s.id), ['houston-1', 'houston-2']);
});

test('photo reads override all published copies, survive a failed city and expire with its sale', async () => {
  const dir = await makeHome([city('houston', 'live'), city('austin', 'proving')]);
  try {
    const home = dirUrl(dir);
    const date = '2026-11-20';
    const read = {keywords: ['chairs', 'cabinets', 'lamps'], contentsLine: 'Chairs, cabinets and lamps.', readAt: date + 'T17:00:00Z'};
    const setReads = reads => writeFile(join(dir, 'photo-reads.json'), JSON.stringify(reads));
    const text = ['crystal'];
    const id = 'houston-0';
    const collect = async entry => {
      await collector(dir, date, {houston: 2, austin: 1})(entry);
      const file = 'cities/' + entry.slug + '/sales.json';
      const feed = await json(dir, file);
      for (const sale of feed.sales) Object.assign(sale, {photoUrls: ['https://photos.example/' + sale.id], photoKeywords: text});
      await writeFile(join(dir, file), JSON.stringify(feed));
      return true;
    };
    await setReads({[id]: read, 'expired-id': read});
    await refresh({home, collect, log: quiet, now: () => new Date(date + 'T17:00:00Z')});
    const assertRead = async expected => {
      for (const file of ['cities/houston/sales.json', 'sales.json', 'search.json']) {
        const sale = (await json(dir, file)).sales.find(sale => sale.id === id);
        assert.deepEqual(sale.photoKeywords, expected.keywords);
        assert.equal(sale.contentsLine, expected.contentsLine);
        assert.equal(sale.photoRead, expected.contentsLine ? true : undefined);
      }
    };
    await assertRead(read);
    assert.deepEqual(await json(dir, 'photo-reads.json'), {[id]: read});
    const queue = () => json(dir, 'collector/state/photo-queue.json');
    assert.deepEqual((await queue()).map(sale => sale.id), ['austin-0', 'houston-1']);

    const revised = {...read, contentsLine: 'Lamps and cabinets stand beside the chairs.'};
    await setReads({[id]: revised});
    await day(dir, '2026-11-21', {houston: false, austin: 0});
    await assertRead(revised);
    assert.deepEqual(await json(dir, 'photo-reads.json'), {[id]: revised});

    // Undo a read on retained/index-only data: the exact original contents
    // line was absent, and the keywords originally came from a source caption.
    await setReads({});
    await refresh({home, log: quiet, now: () => new Date('2026-11-21T17:00:00Z')});
    await assertRead({keywords: text});
    assert.ok((await queue()).some(sale => sale.id === id));
    await setReads({[id]: read});
    await day(dir, '2026-11-22', {houston: 0, austin: 0});
    assert.deepEqual(await json(dir, 'photo-reads.json'), {});
    assert.deepEqual(await queue(), []);
    assert.deepEqual(await json(dir, 'collector/state/photo-state.json'), {});
  } finally {
    await rm(dir, {recursive: true});
  }
});

test('photo read re-keys and carries over when an alias merges into an earlier primary ID', async () => {
  const dir = await makeHome([city('houston', 'live')]);
  try {
    const home = dirUrl(dir);
    const read = {
      keywords: ['Barbie dolls', 'Christmas ornaments', 'scarves'],
      contentsLine: 'Boxed Barbie dolls share the room with Christmas ornaments and scarves.',
      readAt: '2026-12-08T14:00:00.000Z',
    };
    const writeFeed = async (date, sales) => {
      await mkdir(join(dir, 'cities/houston'), {recursive: true});
      await writeFile(join(dir, 'cities/houston/sales.json'), JSON.stringify({
        asOf: date, collectedAt: `${date}T11:00:00.000Z`,
        window: {start: date, end: date, timeZone: 'America/Chicago'}, sales,
      }, null, 2) + '\n');
      return true;
    };
    // Day 1: two separate listings, photo read exists on the .net member (alias on Day 2).
    const base = {
      title: "Hunter's Creek Lane Estate Sale", company: 'K. Hester Estate Sales',
      streetAddress: "6719 Hunter's Creek Lane", city: 'Baytown', state: 'TX', zip: '77521', addressHidden: false,
      sessions: [{date: '2026-12-10', start: '08:00', end: '17:00'}], categories: [],
      photoUrls: ['https://photos.example/baytown.jpg'], photoKeywords: ['furniture', 'antiques', 'lamps'],
      contentsLine: 'Furniture, antiques and lamps.', lat: 29.8, lng: -94.9, approximate: false,
    };
    await writeFile(join(dir, 'photo-reads.json'), JSON.stringify({'6110487998d2b3e8': read}));
    await refresh({
      home, log: quiet, now: () => new Date('2026-12-08T17:00:00Z'),
      collect: () => writeFeed('2026-12-08', [
        {...base, id: '73bcb5f50d091fa0', sources: [{name: 'EstateSales.org', url: 'https://estatesales.org/estate-sales/tx/baytown/77521/very-large-estate-sale-2476569'}]},
        {...base, id: '6110487998d2b3e8', sources: [{name: 'EstateSales.net', url: 'https://www.estatesales.net/TX/Baytown/77521/5180571'}]},
      ]),
    });

    // Day 2: they merge under primary ID 73bcb5f50d091fa0 with alias 6110487998d2b3e8;
    // photo-reads.json key count stays 1, so refresh must detect the re-key and write it.
    await refresh({
      home, log: quiet, now: () => new Date('2026-12-09T17:00:00Z'),
      collect: () => writeFeed('2026-12-09', [
        {
          ...base, id: '73bcb5f50d091fa0', aliases: ['6110487998d2b3e8', 'f0e9ddbc9e189764'],
          sources: [
            {name: 'EstateSales.org', url: 'https://estatesales.org/estate-sales/tx/baytown/77521/very-large-4-day-estate-2476569'},
            {name: 'EstateSales.net', url: 'https://www.estatesales.net/TX/Baytown/77521/5180571'},
          ],
        },
      ]),
    });

    for (const file of ['cities/houston/sales.json', 'sales.json', 'search.json']) {
      const [published] = (await json(dir, file)).sales;
      assert.equal(published.id, '73bcb5f50d091fa0');
      assert.deepEqual(published.aliases, ['6110487998d2b3e8', 'f0e9ddbc9e189764']);
      assert.equal(published.photoRead, true);
      assert.deepEqual(published.photoKeywords, read.keywords);
      assert.equal(published.contentsLine, read.contentsLine);
    }
    assert.deepEqual(await json(dir, 'photo-reads.json'), {'73bcb5f50d091fa0': read});
    assert.deepEqual(await json(dir, 'collector/state/photo-queue.json'), []);
  } finally {
    await rm(dir, {recursive: true});
  }
});
