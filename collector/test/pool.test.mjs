// Dedupe fixtures: one sale record per real sale.
// node --test collector/test/*.test.mjs
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {groupSales, listingId, mergeGroup, resolveSaleIds, sourceListingKey, titleSimilarity} from '../lib/pool.mjs';

let seq = 0;
const listing = (over = {}) => ({
  title: 'Estate Sale',
  company: null,
  streetAddress: null,
  city: 'Houston',
  zip: '77005',
  sessions: [{date: '2026-11-21', start: '09:00', end: '15:00'}],
  source: {name: 'Source' + (++seq), url: 'https://example.org/sale/' + seq},
  ...over,
});
const titlesOf = groups => groups.map(group => group.map(record => record.title));

test('the same sale on two sources with variant titles merges into one record', () => {
  // One source still holds the street address, the other has released it.
  // Same company, same ZIP, overlapping dates, and titles that clearly name
  // the same contents in different words.
  const records = [
    listing({title: 'Huge Estate Sale - Tools, Furniture & Vinyl Records', company: 'Acme Estate Sales LLC',
      streetAddress: '1210 W Gray St', sessions: [{date: '2026-11-21', start: '09:00', end: '15:00'}]}),
    listing({title: 'Estate Sale: Vinyl Records, Furniture and Tools Galore', company: 'Acme Estate Sales',
      sessions: [{date: '2026-11-21', start: '09:00', end: '16:00'}]}),
  ];
  const groups = groupSales(records);
  assert.equal(groups.length, 1, JSON.stringify(titlesOf(groups)));
  const sale = mergeGroup(groups[0]);
  assert.equal(sale.sources.length, 2);
  assert.equal(sale.streetAddress, '1210 W Gray St');
});

test('the real Creek Point / Creekpoint cross-post merges (the-dig-data, 2026-11-20)', () => {
  // The same Lewisville sale reached the published Dallas–Fort Worth feed
  // twice: one source wrote the street as two words, the other as one.
  const records = [
    listing({title: 'Relocating Everything must go', company: 'Bright Ridge Estate Sales',
      streetAddress: '1713 Creek Point Dr', city: 'Lewisville', zip: '75067',
      sessions: [{date: '2026-11-20', start: '10:00', end: '16:00'}, {date: '2026-11-21', start: '10:00', end: '16:00'}],
      source: {name: 'EstateSales.net', url: 'https://www.estatesales.net/TX/Lewisville/75067/5154030'}}),
    listing({title: 'Relocating everything must go!', company: 'Bright Ridge Estate Sales',
      streetAddress: '1713 Creekpoint Dr', city: 'Lewisville', zip: '75067',
      sessions: [{date: '2026-11-20', start: '10:00', end: '15:30'}, {date: '2026-11-21', start: '10:00', end: '15:30'}],
      source: {name: 'EstateSales.org', url: 'https://estatesales.org/estate-sales/tx/lewisville/75067/relocating-everything-must-go-2472890'}}),
  ];
  const groups = groupSales(records);
  assert.equal(groups.length, 1, JSON.stringify(titlesOf(groups)));
  const sale = mergeGroup(groups[0]);
  assert.deepEqual(sale.sources.map(source => source.name), ['EstateSales.org', 'EstateSales.net']);
  assert.deepEqual(sale.sessions.map(session => session.date), ['2026-11-20', '2026-11-21']);
});

test('a multi-day sale listed with different day sets keeps every session', () => {
  const records = [
    listing({title: 'Three Day Estate Sale', company: 'Acme Estate Sales', streetAddress: '44 Palm Court',
      sessions: [{date: '2026-11-20', start: '09:00', end: '15:00'}, {date: '2026-11-21', start: '09:00', end: '15:00'},
        {date: '2026-11-22', start: '10:00', end: '14:00'}]}),
    listing({title: 'Three Day Estate Sale!', company: 'Acme Estate Sales', streetAddress: '44 Palm Ct',
      sessions: [{date: '2026-11-21', start: '09:00', end: '15:00'}, {date: '2026-11-22', start: '10:00', end: '14:00'}]}),
  ];
  const groups = groupSales(records);
  assert.equal(groups.length, 1, JSON.stringify(titlesOf(groups)));
  assert.deepEqual(mergeGroup(groups[0]).sessions.map(session => session.date),
    ['2026-11-20', '2026-11-21', '2026-11-22']);
});

test('overlapping ranges at the same address merge even without a shared day', () => {
  // One source lists Friday and Sunday, the other only Saturday: the ranges
  // overlap, but no single date is shared.
  const records = [
    listing({title: 'Weekend Estate Sale', streetAddress: '9 Birch Lane',
      sessions: [{date: '2026-11-20', start: '09:00', end: null}, {date: '2026-11-22', start: '09:00', end: null}]}),
    listing({title: 'Weekend Estate Sale', streetAddress: '9 Birch Ln',
      sessions: [{date: '2026-11-21', start: '09:00', end: null}]}),
  ];
  assert.equal(groupSales(records).length, 1);
});

test('two same-company sales at different addresses the same weekend stay separate', () => {
  const records = [
    listing({title: 'Estate Sale - Tools & Furniture', company: 'Acme Estate Sales', streetAddress: '100 Oak Street'}),
    listing({title: 'Estate Sale - Tools & Furniture', company: 'Acme Estate Sales', streetAddress: '250 Pine Avenue'}),
  ];
  assert.equal(groupSales(records).length, 2);
});

test('the same address on different weekends is not one sale', () => {
  const records = [
    listing({streetAddress: '9 Birch Lane', sessions: [{date: '2026-11-21', start: '09:00', end: null}]}),
    listing({streetAddress: '9 Birch Ln', sessions: [{date: '2026-11-28', start: '09:00', end: null}]}),
  ];
  assert.equal(groupSales(records).length, 2);
});

test('same company and ZIP with unrelated contents in the titles stay separate', () => {
  const records = [
    listing({title: 'Estate Sale - Furniture & Home Decor', company: 'Acme Estate Sales'}),
    listing({title: 'Estate Sale - Tools, Garage & Workshop', company: 'Acme Estate Sales'}),
  ];
  assert.equal(groupSales(records).length, 2);
});

test('different ZIPs never merge on the company path', () => {
  const records = [
    listing({title: 'Estate Sale - Tools & Furniture', company: 'Acme Estate Sales', zip: '77005'}),
    listing({title: 'Estate Sale - Tools & Furniture', company: 'Acme Estate Sales', zip: '77006'}),
  ];
  assert.equal(groupSales(records).length, 2);
});

test('title similarity reads through filler words and punctuation', () => {
  assert.equal(titleSimilarity('Huge Estate Sale - Tools, Furniture & Vinyl Records',
    'Estate Sale: Vinyl Records, Furniture and Tools Galore'), true);
  assert.equal(titleSimilarity('Relocating Everything must go', 'Relocating everything must go!'), true);
  assert.equal(titleSimilarity('Estate Sale - Furniture & Home Decor', 'Estate Sale - Tools, Garage & Workshop'), false);
  assert.equal(titleSimilarity('Estate Sale', 'Estate Sale'), true);
  assert.equal(titleSimilarity('Estate Sale', 'Moving Sale - Everything Goes'), false);
});

test('mergeGroup pools contact, photos and descriptions from every listing', () => {
  const group = [
    listing({title: 'Tools & Furniture Estate Sale', company: 'Acme Estate Sales',
      photoUrls: ['https://photos.example/a.jpg', 'https://photos.example/b.jpg'], photoCount: 40,
      description: 'Tools, furniture and vinyl records throughout the house.'}),
    listing({title: 'Tools & Furniture Estate Sale', company: 'Acme Estate Sales',
      contactPhone: '(713) 555-0100', contactUrl: 'https://acme.example/', photoCount: 12,
      photoUrls: ['https://photos.example/b.jpg', 'https://photos.example/c.jpg'],
      description: 'Tools and furniture.'}),
  ];
  const sale = mergeGroup(group);
  assert.equal(sale.contactPhone, '(713) 555-0100');
  assert.equal(sale.contactUrl, 'https://acme.example/');
  assert.equal(sale.photoCount, 40);
  assert.deepEqual(sale.photoUrls,
    ['https://photos.example/a.jpg', 'https://photos.example/b.jpg', 'https://photos.example/c.jpg']);
  assert.equal(sale.description, 'Tools, furniture and vinyl records throughout the house.');
  assert.equal(sale.sources.length, 2);
});

test('a sale with no contact or photo signals merges without inventing them', () => {
  const sale = mergeGroup([listing({title: 'Plain Estate Sale'})]);
  assert.equal(sale.contactPhone, null);
  assert.equal(sale.contactUrl, null);
  assert.equal(sale.photoCount, null);
  assert.deepEqual(sale.photoUrls, []);
});

// The Dig MCP test of 2026-11-26 found these cross-posts published twice.
// Each pair is one sale on EstateSales.net and EstateSales.org with the
// company or the title written a little differently.
const net = (url, over) => listing({source: {name: 'EstateSales.net', url: 'https://www.estatesales.net/' + url}, ...over});
const org = (url, over) => listing({source: {name: 'EstateSales.org', url: 'https://estatesales.org/' + url}, ...over});
const days = (...dates) => dates.map(date => ({date, start: '09:00', end: '15:00'}));

test('real cross-posts whose company names differ merge (feeds 2026-11-25)', () => {
  const pairs = [
    ['Berry Hill Black Friday Sale - Phase 2', 'Estate Greats Estate Sales', 'Estate Greats', 'Nashville', '37204'],
    ['Plano Remodeling Spectacular Black Friday Weekend', 'Treasures Once More, LLC',
      'Treasures Once More Estate Sales', 'Plano', '75023'],
    ['FULL HOUSE - PICKER’S DREAM ESTATE SALE! Vintage and Collectibles', 'Rapid Estate Sales / Auctions',
      'Rapid Estate Sales / Auction', 'Conyers', '30094'],
    ['Snellville Estate Sale | Antique Oak, Victorian Bedroom, Grandfather Clock & So Much More!',
      'Top Shelf Estate Sales', 'Top Shelf & Co Realty & Estate Sales', 'Snellville', '30039'],
  ];
  for (const [title, orgCompany, netCompany, city, zip] of pairs) {
    const sessions = days('2026-11-27', '2026-11-28', '2026-11-29');
    const groups = groupSales([
      org('a-' + zip, {title: '🏡 ' + title, company: orgCompany, city, zip, sessions}),
      net('b-' + zip, {title, company: netCompany, city, zip, sessions}),
    ]);
    assert.equal(groups.length, 1, title);
    assert.equal(mergeGroup(groups[0]).sources.length, 2, title);
  }
});

test('the Denver Workbench to Wardrobe cross-post merges across holiday names and a split word', () => {
  const sessions = days('2026-11-27', '2026-11-28');
  const groups = groupSales([
    net('denver-1', {title: 'Workbench to Wardrobe Thanksgiving Estate Sale', company: 'Front Porch Estate Sales',
      city: 'Brighton', zip: '80601', sessions}),
    org('denver-2', {title: 'From Work Bench To Wardrobe Black Friday Estate Sale', company: 'Front Porch Estate Sales',
      city: 'Brighton', zip: '80601', sessions}),
  ]);
  assert.equal(groups.length, 1);
});

test('the Marietta cross-post merges when only the held listing shows a neighbouring ZIP', () => {
  const sessions = days('2026-11-28', '2026-11-29');
  const groups = groupSales([
    net('marietta-1', {title: 'TIME CAPSULE IN MARIETTA!', company: 'B & B Estate Sales & Appraisals',
      city: 'Marietta', zip: '30064', sessions}),
    org('marietta-2', {title: 'TIME CAPSULE IN MARIETTA!!', company: 'B&B Estate Sales and Appraisals',
      streetAddress: '690 Etowah Dr NE', city: 'Marietta', zip: '30060', sessions}),
  ]);
  assert.equal(groups.length, 1);
  assert.equal(mergeGroup(groups[0]).streetAddress, '690 Etowah Dr NE');
});

test('across different ZIPs a title that only resembles the other stays a separate sale', () => {
  const sessions = days('2026-11-28', '2026-11-29');
  const groups = groupSales([
    net('zip-1', {title: 'Time Capsule in Marietta - Tools', company: 'B & B Estate Sales', city: 'Marietta',
      zip: '30064', sessions}),
    org('zip-2', {title: 'Time Capsule in Marietta', company: 'B&B Estate Sales', streetAddress: '690 Etowah Dr NE',
      city: 'Marietta', zip: '30060', sessions}),
  ]);
  assert.equal(groups.length, 2);
});

test('a cross-post with both streets held merges across ZIPs on the same phone and days (Sheila, Nashville, 2026-11-26)', () => {
  const sessions = days('2026-12-05', '2026-12-06');
  const groups = groupSales([
    org('sheila-1', {title: 'SUPER WEST MEADE ESTATE SALE!!', company: 'ESTATE SALES BY SHEILA', city: 'Nashville',
      zip: '37221', contactPhone: '(615) 202-8401', sessions}),
    net('sheila-2', {title: 'SUPER WEST MEADE ESTATE SALE!!!', company: 'Estate Sales By Sheila', city: 'Nashville',
      zip: '37205', contactPhone: '615-202-8401', sessions}),
  ]);
  assert.equal(groups.length, 1);
});

test('both streets held across ZIPs stay separate without the same phone or the same days', () => {
  const sessions = days('2026-12-05', '2026-12-06');
  const base = {title: 'Super West Meade Estate Sale', company: 'Estate Sales By Sheila', city: 'Nashville'};
  const noPhone = groupSales([
    org('wm-1', {...base, zip: '37221', sessions}),
    net('wm-2', {...base, zip: '37205', sessions}),
  ]);
  assert.equal(noPhone.length, 2);
  const otherPhone = groupSales([
    org('wm-3', {...base, zip: '37221', contactPhone: '615 202 8401', sessions}),
    net('wm-4', {...base, zip: '37205', contactPhone: '615 555 0100', sessions}),
  ]);
  assert.equal(otherPhone.length, 2);
  const otherDays = groupSales([
    org('wm-5', {...base, zip: '37221', contactPhone: '615 202 8401', sessions}),
    net('wm-6', {...base, zip: '37205', contactPhone: '615 202 8401', sessions: days('2026-12-05', '2026-12-07')}),
  ]);
  assert.equal(otherDays.length, 2);
});

test('the two Blue Moon Spicewood listings stay separate before and after their streets are released', () => {
  const base = {company: 'Blue Moon Estate Sales', city: 'Austin', zip: '78750', contactPhone: '(512) 676-5834',
    sessions: [{date: '2026-12-05', start: '09:00', end: '15:00'}, {date: '2026-12-06', start: '12:00', end: '15:00'}]};
  const pair = [
    net('5171430', {...base, title: 'Blue Moon Estate Sale in Spicewood at Balcones Village with MCM, fashion, art, furniture, and more!'}),
    net('5171445', {...base, title: 'Blue Moon Estate Sale in Spicewood Estates'}),
  ];
  assert.equal(groupSales(pair).length, 2);
  assert.equal(groupSales([{...pair[0], streetAddress: '11003 Plumewood Dr.'},
    {...pair[1], streetAddress: '9005 Scotland Well Cove'}]).length, 2);
  // A third listing with the shared phone and a title that fits either sale cannot choose between them.
  assert.equal(groupSales([...pair, org('ambiguous', {...base, title: 'Blue Moon Spicewood'})]).length, 3);
});

test('a short company key must match exactly, never as a prefix', () => {
  const groups = groupSales([
    net('bb-1', {title: 'Vintage Toys and Comics', company: 'B & B Estate Sales'}),
    org('bb-2', {title: 'Vintage Toys and Comics', company: 'BB Collectibles'}),
  ]);
  assert.equal(groups.length, 2);
});

test('different businesses that share only filler words stay separate', () => {
  const groups = groupSales([
    net('co-1', {title: 'Vintage Toys and Comics', company: 'Estate Sales Co'}),
    org('co-2', {title: 'Vintage Toys and Comics', company: 'Estate Sales LLC'}),
  ]);
  assert.equal(groups.length, 2);
});

const december = (dates, start, end) => dates.map(day => ({date: '2026-12-' + day, start, end}));

test('Atlanta Tinkerer Extraordinaire pools the full gallery with the company missing on both sources', () => {
  const sale = {title: 'Vintage appliances, gadgets and tools - Home liquidation of Tinkerer Extraordinaire',
    city: 'Atlanta', zip: '30316', sessions: december(['11', '12', '13'], '10:00', '16:00')};
  const groups = groupSales([org('2470658', {...sale, photoCount: 1}), net('5136564', {...sale, photoCount: 50})]);
  assert.equal(groups.length, 1);
  assert.equal(mergeGroup(groups[0]).photoCount, 50);
});

const decemberPairs = [
  {
    sale: {title: '2-DAY SALE – CLEARNACE SALE – EVERYTHING MUST GO', city: 'Arvada', zip: '80003',
      contactPhone: '(720) 253-6911', sessions: december(['04', '05'], '10:00', '16:00')},
    netId: '5177763', netFields: {company: 'Caring Transitions of Northwest Denver'},
    orgId: '2476150', orgFields: {company: 'Caring Transitions North West Denver', streetAddress: '5812 W 80th Cir'},
  },
  {
    sale: {title: 'WONDERFUL AND FULL HOME WITH A 2008 PRISTINE HONDA ACCORD EXL COUPE IN PHX. THIS WEEKEND!',
      city: 'Phoenix', zip: '85044', sessions: december(['03', '04', '05'], '08:00', '11:30')},
    netId: '5177676', netFields: {company: 'Trinity Sales Of Az', contactPhone: '(480) 604-9546'},
    orgId: '2476136', orgFields: {company: 'Trinity AZ Estate Sales LLC'},
  },
  {
    sale: {title: 'Blue Moon Estate Sale - Houston, TX', city: 'Houston', zip: '77089',
      contactPhone: '(979) 446-6844', sessions: december(['04', '05'], '09:00', '15:00')},
    netId: '5175600', netFields: {company: 'Blue Moon Estate Sales Central Houston'},
    orgId: '2475906', orgFields: {company: 'Blue Moon Estate Sales Brazos Valley', title: 'Blue Moon Estate Sales - Houston, TX'},
  },
  {
    sale: {title: 'Sun City Sale Estate Sale by Anchor Point Estates', city: 'Sun City', zip: '85351',
      company: 'Anchor Point Estates', contactPhone: '(480) 978-7213', sessions: december(['04', '05'], '08:00', '13:00')},
    netId: '5180220', netFields: {streetAddress: 'Thunderbird Blvd & Del Webb Blvd'},
    orgId: '2476492', orgFields: {streetAddress: '13643 N 107th Ln'}, expectedStreet: '13643 N 107th Ln',
  },
  {
    sale: {title: 'Sun City Sale Estate Sale #2 by Anchor Point Estates', city: 'Sun City', zip: '85373',
      company: 'Anchor Point Estates', contactPhone: '(480) 978-7213', sessions: december(['05'], '08:00', '13:00')},
    netId: '5181534', netFields: {streetAddress: '99th Ave & Union Hills'},
    orgId: '2476697', orgFields: {streetAddress: '19214 N Concho Cir'}, expectedStreet: '19214 N Concho Cir',
  },
  {
    sale: {title: '50% OFF! BEES KNEES IS IN SANDY SPRINGS', city: 'Atlanta', zip: '30342',
      company: "Bee's Knees Estate Sales LLC", contactPhone: '(404) 974-7090', sessions: december(['03', '04', '05'], '10:00', '15:00')},
    netId: '5173260', netFields: {streetAddress: '4684 LAKE FOREST DRIVE'},
    orgId: '2475641', orgFields: {streetAddress: '4684 Lake Forrest Dr NW'},
  },
  {
    sale: {title: 'ESTATE IN TIME® - NORTH SCOTTSDALE ESTATE SALE| EXTRAORDINARY ART & RARE TREASURES',
      city: 'Scottsdale', zip: '85255', contactPhone: '(480) 276-8045',
      sessions: [...december(['10'], '09:00', '14:00'), ...december(['11'], '09:00', '13:00'), ...december(['12'], '09:00', '12:00')]},
    netId: '5136303', netFields: {company: 'An Estate In Time, LLC'},
    orgId: '2476770', orgFields: {company: 'Estate In Time'},
  },
];

for (const {sale, netId, netFields, orgId, orgFields, expectedStreet} of decemberPairs) {
  test('December cross-post merges: ' + sale.title, () => {
    const pair = [net(netId, {...sale, ...netFields}), org(orgId, {...sale, ...orgFields})];
    for (const records of [pair, pair.toReversed()]) {
      const groups = groupSales(records);
      assert.equal(groups.length, 1);
      if (expectedStreet) assert.equal(mergeGroup(groups[0]).streetAddress, expectedStreet);
    }
  });
}

test('leading articles normalize even without a contact phone', () => {
  const sale = {title: 'North Scottsdale Art & Rare Treasures', zip: '85255'};
  for (const company of ['A Sale In Time', 'An Estate In Time, LLC', 'The Estate In Time']) {
    assert.equal(groupSales([net('scottsdale-1', {...sale, company}),
      org('scottsdale-2', {...sale, company: 'Estate In Time'})]).length, 1, company);
  }
});

test('company initials and state suffixes can distinguish two businesses', () => {
  const sale = {title: 'Vintage Workshop Tools'};
  for (const [left, right] of [['A & B Estate Sales', 'B Estate Sales'], ['A and B Estate Sales', 'B Estate Sales'],
    ['Trinity AZ Estate Sales', 'Trinity TX Estate Sales']]) {
    assert.equal(groupSales([net('business-net', {...sale, company: left}),
      org('business-org', {...sale, company: right})]).length, 2, left);
  }
});

test('phone fallback requires the full phone, ZIP, identical days and similar titles', () => {
  const sale = {title: 'Blue Moon Houston', contactPhone: '+1 979-446-6844', sessions: days('2026-12-04', '2026-12-05')};
  const left = net('phone-net', {...sale, company: 'Central Houston'});
  const right = org('phone-org', {...sale, company: 'Brazos Valley', contactPhone: '(979) 446-6844',
    title: 'Blue Moon Houston Antiques', sessions: december(['05', '04'], '10:00', '14:00')});
  assert.equal(groupSales([left, right]).length, 1);
  for (const change of [{zip: null}, {zip: '77006'}, {title: 'Vintage Workshop'},
    {contactPhone: '979-446-6845'}, {sessions: days('2026-12-05')}]) {
    assert.equal(groupSales([left, {...right, ...change}]).length, 2, JSON.stringify(change));
  }
  assert.equal(groupSales([{...left, contactPhone: '4466844'}, {...right, contactPhone: '4466844'}]).length, 2);
});

test('a missing company needs a distinctive matching title, ZIP and every session including both times', () => {
  const sessions = [...december(['11', '12'], '10:00', '12:00'), ...december(['12'], '13:00', '16:00')];
  const left = net('sessions-net', {title: 'Vintage Workshop Tools', company: 'Local Auctions', sessions});
  const right = org('sessions-org', {title: 'Vintage Workshop Tools!', company: ' ', sessions: sessions.toReversed()});
  assert.equal(groupSales([left, right]).length, 1);
  for (const change of [{zip: null}, {zip: '77006'}, {title: 'Vintage Workshop'}, {sessions: sessions.slice(0, 2)}]) {
    assert.equal(groupSales([left, {...right, ...change}]).length, 2, JSON.stringify(change));
  }
  for (const edit of [{start: '11:00'}, {end: '16:30'}, {end: null}, sessions[1]]) {
    const changed = [sessions[0], sessions[1], {...sessions[2], ...edit}];
    assert.equal(groupSales([left, {...right, sessions: changed}]).length, 2, JSON.stringify(edit));
  }
  assert.equal(groupSales([{...left, title: 'Estate Sale'}, {...right, title: 'Estate Sale'}]).length, 2);
  const unknownHours = december(['11'], null, null);
  assert.equal(groupSales([{...left, sessions: unknownHours}, {...right, sessions: unknownHours}]).length, 2);
});

test('the Blue Moon Atlanta Craigslist copy has only a city location and unparsed hours', () => {
  const sale = {title: 'Huge Blue Moon Estate Sales Treasure Hunt in Atlanta-PRICED TO SELL!',
    city: 'Atlanta', company: 'Blue Moon Estate Sales Buckhead', zip: '30327', streetAddress: '1054 Swathmore Dr NW',
    contactPhone: '(770) 710-7513', sessions: [...december(['05'], '10:00', '16:00'), ...december(['06'], '12:00', '16:00')]};
  const craigslist = listing({title: sale.title, city: 'ATLANTA', zip: null, photoCount: 14,
    source: {name: 'Craigslist Atlanta', url: 'https://www.craigslist.org/view/d/atlanta-huge-blue-moon-estate-sales/6VZzm3s2iDNbG5mjopz7vQ'},
    sessions: december(['05', '06'], '10AM SAT/12N SUN', null)});
  const groups = groupSales([net('5174880', sale), org('2475822', sale), craigslist]);
  assert.deepEqual(groups.map(group => group.map(record => record.source.name)),
    [['EstateSales.net', 'EstateSales.org'], ['Craigslist Atlanta']]);
});

test('Atlanta Donna Davis cross-post merges across different titles and trailing company descriptors (eff8f10)', () => {
  const sessions = december(['11', '12', '13'], '10:00', '16:00');
  const orgListing = org('estate-sales/ga/atlanta/30350/donna-davis-estate-sales-llc-2475846', {
    title: 'Donna Davis Estate Sales LLC presents the estate of famous author Margaret Boyles. Furniture, original art , vintage and antiques',
    company: 'Donna Davis Estate Sales LLC, Downsizing, Senior Moves',
    city: 'Atlanta', zip: '30350', contactPhone: '(770) 235-7638', photoCount: 15, sessions,
  });
  const netListing = net('GA/Atlanta/30350/5172864', {
    title: 'Donna Davis LLC - Estate of Margaret Boyles, Paintings, Furniture, Books, Lrg Perfume Btl Coll.',
    company: 'Donna Davis Estate Sales LLC, Downsizing and Estate Appraisal Services',
    city: 'Atlanta', zip: '30350', contactPhone: '(770) 235-7638', photoCount: 242, sessions,
  });
  for (const pair of [[orgListing, netListing], [netListing, orgListing]]) {
    const groups = groupSales(pair);
    assert.equal(groups.length, 1);
    const merged = mergeGroup(groups[0]);
    assert.equal(merged.sources.length, 2);
    assert.equal(merged.photoCount, 242);
  }
});

test('company core strips LLC/Inc/punctuation and trailing service descriptors without collapsing distinct businesses', () => {
  const base = {city: 'Atlanta', zip: '30350', contactPhone: '(770) 235-7638',
    sessions: december(['11', '12', '13'], '10:00', '16:00')};
  for (const [leftCo, rightCo] of [
    ['Donna Davis Estate Sales LLC, Senior Moves', 'Donna Davis Estate Sales LLC, Estate Cleanouts'],
    ['Donna Davis Estate Sales, Downsizing & Senior Moves', 'Donna Davis Estate Sales, Appraisals & Cleanouts'],
    ['Donna Davis LLC', 'Donna Davis Estate Sales LLC, Downsizing, Senior Moves'],
    ['Not Your Mama\'s Estate Liquidators L.l.c.', 'Not Your Mama\'s Estate Liquidators'],
    ['Mary Monroe Ltd (moving On Estate Sale)', 'Mary Monroe Estate Sales'],
  ]) {
    const groups = groupSales([
      org('core-org', {...base, title: 'Paintings, Books & Perfume Collection', company: leftCo}),
      net('core-net', {...base, title: 'Famous Author Estate Furniture & Antiques', company: rightCo}),
    ]);
    assert.equal(groups.length, 1, `${leftCo} vs ${rightCo}`);
  }
  for (const [leftCo, rightCo] of [
    ['Busy Bee Moving Sales', 'Busy Bees Concierge & Home Services of AZ, LLC'],
    ['DFW Estate Liquidators', 'Estate Sales Dfw'],
    ['Estate Liquidators Dallas - Ruth McLeod', 'Triguytreasures'],
  ]) {
    const groups = groupSales([
      org('diff-org', {...base, title: 'Paintings & Books', company: leftCo}),
      net('diff-net', {...base, title: 'Tools & Garage Workshop', company: rightCo}),
    ]);
    assert.equal(groups.length, 2, `${leftCo} vs ${rightCo}`);
  }
});

test('Dec 9 must-stay-separate pairs remain separate', () => {
  // Phoenix Sun City Amazing Finds: same site (EstateSales.net), same phone, same ZIP, identical sessions.
  const sunCity = {title: 'Amazing Finds Estate Sales', company: 'Amazing Finds Estate Sales',
    city: 'Sun City', zip: '85373', contactPhone: '(623) 256-4976',
    sessions: december(['10', '11', '12'], '07:00', '12:00')};
  assert.equal(groupSales([net('AZ/Sun-City/85373/5178798', sunCity), net('AZ/Sun-City/85373/5169489', sunCity)]).length, 2);

  // Chandler The Selling Sisters: same company/phone/ZIP, different sales & sessions.
  const sistersBase = {company: 'The Selling Sisters Estate Experts', city: 'Sun Lakes', zip: '85248',
    contactPhone: '(480) 582-8085'};
  const sistersA = net('AZ/Chandler/85248/5186421', {...sistersBase,
    title: 'Designer Furniture + Brand New Kitchenaid Mixer + Sleep Number Beds + Patio Decor & more.....',
    sessions: [{date: '2026-12-18', start: '08:30', end: '12:30'}, {date: '2026-12-19', start: '08:00', end: '12:00'}]});
  const sistersB = net('AZ/Chandler/85248/5186409', {...sistersBase,
    title: 'Talavera Patio Decor + Gorgeous Dining Room Furniture + Clothing & Jewelry + Collectibles',
    sessions: [{date: '2026-12-18', start: '08:30', end: '12:30'}, {date: '2026-12-19', start: '08:30', end: null}]});
  assert.equal(groupSales([sistersA, sistersB]).length, 2);
  // Even across different sites, differing sessions keep them separate.
  assert.equal(groupSales([sistersA, {...sistersB, source: {name: 'EstateSales.org', url: 'https://estatesales.org/sisters-b'}}]).length, 2);

  // Southlake: different companies, phones and sessions.
  const southlakeA = net('TX/Southlake/76092/5180856', {title: 'Southlake Estate Sale',
    company: 'Estate Liquidators Dallas - Ruth McLeod', city: 'Southlake', zip: '76092',
    contactPhone: '(972) 818-3000', sessions: december(['10', '11', '12'], '10:00', '17:00')});
  const southlakeB = net('TX/Southlake/76092/5186523', {title: 'Packed Estate Sale!',
    company: 'Triguytreasures', city: 'Southlake', zip: '76092',
    contactPhone: '(817) 500-5831', sessions: december(['11', '12', '13', '14'], '09:00', '17:00')});
  assert.equal(groupSales([southlakeA, southlakeB]).length, 2);
});

test('cross-site phone+sessions+company rule requires different sites, exact sessions, same ZIP and at most one released street', () => {
  const sessions = december(['11', '12', '13'], '10:00', '16:00');
  const left = org('rule-org', {title: 'Mid-Century Living Room & Art', company: 'Donna Davis Estate Sales LLC, Senior Moves',
    city: 'Atlanta', zip: '30350', contactPhone: '(770) 235-7638', sessions});
  const right = net('rule-net', {title: 'Garage Workshop, Tools & Lawn Equipment', company: 'Donna Davis Estate Sales LLC, Appraisals',
    city: 'Atlanta', zip: '30350', contactPhone: '(770) 235-7638', sessions});
  assert.equal(groupSales([left, right]).length, 1);
  // One street released + one held still merges.
  assert.equal(groupSales([left, {...right, streetAddress: '100 Peachtree Rd'}]).length, 1);
  // Two different released streets must not merge without title similarity.
  assert.equal(groupSales([{...left, streetAddress: '100 Peachtree Rd'}, {...right, streetAddress: '200 Roswell Rd'}]).length, 2);
  // Same site must not merge.
  assert.equal(groupSales([left, {...right, source: {name: 'EstateSales.org', url: 'https://estatesales.org/rule-org-2'}}]).length, 2);
  // Different session times, different ZIP, or different phone keep them separate.
  assert.equal(groupSales([left, {...right, sessions: december(['11', '12', '13'], '10:00', '15:00')}]).length, 2);
  assert.equal(groupSales([left, {...right, zip: '30328'}]).length, 2);
  assert.equal(groupSales([left, {...right, contactPhone: '(770) 555-0199'}]).length, 2);
});

test('resolveSaleIds keeps the Baytown ID stable across merge, slug rename and later refreshes', () => {
  const netUrl = 'https://www.estatesales.net/TX/Baytown/77521/5180571';
  const oldOrgUrl = 'https://estatesales.org/estate-sales/tx/baytown/77521/very-large-estate-sale-2476569';
  const newOrgUrl = 'https://estatesales.org/estate-sales/tx/baytown/77521/very-large-4-day-estate-2476569';
  assert.equal(listingId(netUrl), '6110487998d2b3e8');
  assert.equal(listingId(oldOrgUrl), '73bcb5f50d091fa0');
  assert.equal(listingId(newOrgUrl), 'f0e9ddbc9e189764');
  assert.equal(sourceListingKey({name: 'EstateSales.org', url: oldOrgUrl}),
    sourceListingKey({name: 'EstateSales.org', url: newOrgUrl}));

  const prevSales = [
    {id: '6110487998d2b3e8', photoRead: true, sources: [{name: 'EstateSales.net', url: netUrl}]},
    {id: '73bcb5f50d091fa0', sources: [{name: 'EstateSales.org', url: oldOrgUrl}]},
  ];
  const photoState = {
    '6110487998d2b3e8': {firstSeen: '2026-12-03T04:45:39.448Z'},
    '73bcb5f50d091fa0': {firstSeen: '2026-12-03T04:45:39.448Z'},
  };
  const merged = {sources: [{name: 'EstateSales.org', url: newOrgUrl}, {name: 'EstateSales.net', url: netUrl}]};
  const [first] = resolveSaleIds([merged], {previousSales: prevSales, photoState});
  assert.equal(first.id, '6110487998d2b3e8');
  assert.deepEqual(first.aliases, ['73bcb5f50d091fa0', 'f0e9ddbc9e189764']);

  // Subsequent refresh keeps the exact same ID and aliases, even if one source drops.
  const published = {...merged, id: first.id, aliases: first.aliases};
  const [second] = resolveSaleIds([merged], {previousSales: [published], photoState});
  assert.deepEqual(second, first);
  const [orgOnly] = resolveSaleIds([{sources: [{name: 'EstateSales.org', url: newOrgUrl}]}],
    {previousSales: [published], photoState});
  assert.deepEqual(orgOnly, first);
});

test('resolveSaleIds keeps earliest-published ID when a second source joins or two sales merge', () => {
  const netUrl = 'https://www.estatesales.net/GA/Lawrenceville/30044/5185776';
  const orgUrl = 'https://estatesales.org/estate-sales/ga/lawrenceville/30044/lawrenceville-sale-2477001';
  const netId = listingId(netUrl), orgId = listingId(orgUrl);
  // Even though orgUrl sorts before netUrl, the previously published netId stays primary.
  const [gained] = resolveSaleIds(
    [{sources: [{name: 'EstateSales.org', url: orgUrl}, {name: 'EstateSales.net', url: netUrl}]}],
    {previousSales: [{id: netId, sources: [{name: 'EstateSales.net', url: netUrl}]}]},
  );
  assert.equal(gained.id, netId);
  assert.deepEqual(gained.aliases, [orgId]);

  // Merging two previously separate sales picks the earliest firstSeen regardless of order.
  const donnaOrg = 'https://estatesales.org/estate-sales/ga/atlanta/30350/donna-davis-estate-sales-llc-2475846';
  const donnaNet = 'https://www.estatesales.net/GA/Atlanta/30350/5172864';
  const prev = [
    {id: listingId(donnaNet), sources: [{name: 'EstateSales.net', url: donnaNet}]},
    {id: listingId(donnaOrg), sources: [{name: 'EstateSales.org', url: donnaOrg}]},
  ];
  const state = {
    [listingId(donnaOrg)]: {firstSeen: '2026-11-29T19:08:37.710Z'},
    [listingId(donnaNet)]: {firstSeen: '2026-12-04T19:46:44.213Z'},
  };
  const [donna] = resolveSaleIds(
    [{sources: [{name: 'EstateSales.org', url: donnaOrg}, {name: 'EstateSales.net', url: donnaNet}]}],
    {previousSales: prev, photoState: state},
  );
  assert.equal(donna.id, 'ee7e77beda36efcc');
  assert.deepEqual(donna.aliases, ['8d54f40e3c82961f']);
});

test('resolveSaleIds keeps single-source sales alias-free and avoids collisions on splits', () => {
  const urlA = 'https://estatesales.org/estate-sales/tx/houston/77005/sale-a-1001';
  const urlB = 'https://www.estatesales.net/TX/Houston/77005/2002';
  const [fresh] = resolveSaleIds([{sources: [{name: 'EstateSales.net', url: urlB}]}]);
  assert.equal(fresh.id, listingId(urlB));
  assert.deepEqual(fresh.aliases, []);

  // Previously merged sale splits back into two separate sales: no duplicate IDs or stolen aliases.
  const prevMerged = {
    id: listingId(urlA),
    aliases: [listingId(urlB)],
    sources: [{name: 'EstateSales.org', url: urlA}, {name: 'EstateSales.net', url: urlB}],
  };
  const split = resolveSaleIds(
    [{sources: [{name: 'EstateSales.org', url: urlA}]}, {sources: [{name: 'EstateSales.net', url: urlB}]}],
    {previousSales: [prevMerged]},
  );
  assert.deepEqual(split, [{id: listingId(urlA), aliases: []}, {id: listingId(urlB), aliases: []}]);
});
