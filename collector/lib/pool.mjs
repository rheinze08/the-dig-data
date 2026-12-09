import {createHash} from 'node:crypto';

// The map uses straight-line miles from the city's configured reference point.
export function milesBetween(center, {lat, lng}) {
  const radians = degrees => degrees * Math.PI / 180;
  const halfChord = Math.sin(radians(lat - center.lat) / 2) ** 2
    + Math.cos(radians(center.lat)) * Math.cos(radians(lat)) * Math.sin(radians(lng - center.lng) / 2) ** 2;
  return 3958.76 * 2 * Math.asin(Math.sqrt(halfChord));
}

export function localDate(timeZone, instant) {
  const parts = new Intl.DateTimeFormat('en-US', {timeZone, year: 'numeric', month: '2-digit', day: '2-digit'})
    .formatToParts(instant);
  return ['year', 'month', 'day'].map(name => parts.find(part => part.type === name).value).join('-');
}

// The window selects listings. A qualifying listing keeps its full published schedule.
export function hasSessionInWindow(sessions, today, through) {
  return sessions.some(({date}) => date >= today && date <= through);
}

function words(value) {
  return (value ?? '').normalize('NFKD').toLowerCase().replace(/['’]/g, '')
    .replace(/[^a-z0-9#]+/g, ' ').trim();
}

const streetWords = {
  street: 'st', avenue: 'ave', court: 'ct', lane: 'ln', drive: 'dr', place: 'pl',
  road: 'rd', boulevard: 'blvd', parkway: 'pkwy', circle: 'cir', highway: 'hwy',
  north: 'n', south: 's', west: 'w', east: 'e', northwest: 'nw', southwest: 'sw',
  northeast: 'ne', southeast: 'se', apartment: 'unit', apt: 'unit', suite: 'unit', ste: 'unit',
};

export function streetKey(address) {
  return words(address?.replace(/#/g, ' unit ')).split(/\s+/).map(word => streetWords[word] ?? word).join(' ');
}

// Company names drift between sources: "Estate Greats" on one and "Estate
// Greats Estate Sales" on the other, "Rapid Estate Sales / Auctions" against
// "/ Auction", "Top Shelf Estate Sales" against "Top Shelf & Co Realty &
// Estate Sales", or "Donna Davis Estate Sales LLC, Downsizing, Senior Moves"
// against "Donna Davis Estate Sales LLC, Downsizing and Estate Appraisal
// Services". The core strips legal suffixes, punctuation, filler words and
// trailing service descriptors to keep only the words that name the business.
const companyFiller = new Set(['llc', 'inc', 'incorporated', 'co', 'company', 'corp', 'ltd', 'the', 'of', 'and',
  'estate', 'estates', 'sale', 'sales', 'auction', 'auctions', 'appraisal', 'appraisals', 'realty',
  'liquidation', 'liquidations', 'services', 'service', 'group']);
const trailingServiceWords = new Set(['downsizing', 'senior', 'seniors', 'move', 'moves', 'moving',
  'relocation', 'relocations', 'cleanout', 'cleanouts', 'staging', 'consignment', 'consignments',
  'buyout', 'buyouts', 'concierge', 'organizing', 'organization']);
const legalSuffix = /\b(?:l\.?\s*l\.?\s*c\.?|inc(?:orporated)?\.?|corp(?:oration)?\.?|ltd\.?|p\.?\s*l\.?\s*l\.?\s*c\.?|l\.?\s*l\.?\s*p\.?)\b/i;

function coreTokens(text) {
  // Strip an article before a name, but keep the initial in "A & B" or "A and B".
  const name = text?.replace(/^\s*an?\s+(?!and\b)(?=[a-z]{2})/i, '');
  const tokens = words(name).split(/\s+/).filter(word => word && !companyFiller.has(word));
  while (tokens.length > 1 && trailingServiceWords.has(tokens.at(-1))) tokens.pop();
  return tokens;
}

function companyCoreTokens(company) {
  if (!company) return [];
  let head = company;
  const legal = head.match(legalSuffix);
  if (legal && coreTokens(head.slice(0, legal.index)).length) head = head.slice(0, legal.index);
  const sep = head.match(/[,(|/]|\s+[–—-]\s+/);
  if (sep && coreTokens(head.slice(0, sep.index)).length) head = head.slice(0, sep.index);
  return coreTokens(head);
}

function hasJoinedPrefix(shortKey, longTokens) {
  let prefix = '';
  for (const token of longTokens) {
    prefix += token;
    if (prefix === shortKey) return true;
    if (prefix.length >= shortKey.length) return false;
  }
  return false;
}

// Same business: the core keys agree, or one is a whole-word prefix of the
// other ("bluemoon" / "bluemoon hill country"). A key of under four letters
// must agree exactly, so "bb" never swallows "bbcollectibles".
function sameCompany(left, right) {
  const aTokens = companyCoreTokens(left), bTokens = companyCoreTokens(right);
  const a = aTokens.join(''), b = bTokens.join('');
  if (!a || !b) return false;
  if (a === b) return true;
  const [shortKey, longTokens] = a.length <= b.length ? [a, bTokens] : [b, aTokens];
  return shortKey.length >= 4 && hasJoinedPrefix(shortKey, longTokens);
}

// One source can write a street name as two words where another writes one
// ("1713 Creek Point Dr" / "1713 Creekpoint Dr" reached the Dallas–Fort Worth
// feed as two sales on 2026-11-20). Compare street addresses with the house
// number kept apart and the rest squeezed together as well as spaced out.
function sameStreet(left, right) {
  const a = streetKey(left), b = streetKey(right);
  if (a === b) return true;
  const squeezed = key => {
    const [first, ...rest] = key.split(' ');
    return first + '|' + rest.join('');
  };
  return squeezed(a) === squeezed(b);
}

// Overlapping published ranges count, not only a day both listings share:
// one source can list Friday and Sunday where another lists only Saturday.
function datesOverlap(left, right) {
  const range = record => {
    const dates = record.sessions.map(session => session.date).sort();
    return [dates[0], dates.at(-1)];
  };
  const [aStart, aEnd] = range(left);
  const [bStart, bEnd] = range(right);
  return aStart <= bEnd && bStart <= aEnd;
}

// Sale-title filler: words that say nothing about which sale this is. The
// holiday a sale falls on is filler too: one source can call a sale its
// "Thanksgiving Estate Sale" and the other its "Black Friday Estate Sale".
const titleFiller = new Set(['estate', 'sale', 'sales', 'the', 'a', 'an', 'and', 'of', 'in', 'at', 'to', 'for',
  'from', 'with', 'day', 'days', 'huge', 'big', 'massive', 'great', 'amazing', 'beautiful', 'wonderful', 'off',
  'everything', 'must', 'go', 'goes', 'this', 'weekend', 'only', 'more', 'plus', 'lots', 'lot', 'many',
  'multi', 'family', 'moving', 'downsizing', 'liquidation', 'tag', 'thanksgiving', 'christmas', 'holiday',
  'holidays']);
const holidayPhrases = /\b(?:black friday|cyber monday|small business saturday|labor day|memorial day)\b/g;

function titleWords(title) {
  return words(title).replace(holidayPhrases, ' ').split(/\s+/).filter(word => word && !titleFiller.has(word));
}

// One title can write a word as two ("Work Bench") where the other writes it
// as one ("Workbench"). Join two neighbouring words when the other title has
// the joined word.
function joinSplitWords(list, other) {
  const out = [];
  for (let i = 0; i < list.length; i++) {
    if (i + 1 < list.length && other.has(list[i] + list[i + 1])) {
      out.push(list[i] + list[i + 1]);
      i++;
    } else out.push(list[i]);
  }
  return new Set(out);
}

// Whether two titles name the same sale in the same meaningful words, once
// filler, punctuation and split words are set aside. Needs at least two such
// words, so "Estate Sale" against "Estate Sale" is never strong.
function titlesSame(leftTitle, rightTitle) {
  const leftList = titleWords(leftTitle), rightList = titleWords(rightTitle);
  const left = joinSplitWords(leftList, new Set(rightList));
  const right = joinSplitWords(rightList, left);
  return left.size >= 2 && left.size === right.size && [...left].every(word => right.has(word));
}

// Whether two titles plausibly name the same sale: their meaningful words
// mostly agree once filler and punctuation are dropped. Two titles that are
// all filler ("Estate Sale") count as similar only when they are identical.
export function titleSimilarity(leftTitle, rightTitle) {
  const leftList = titleWords(leftTitle), rightList = titleWords(rightTitle);
  const left = joinSplitWords(leftList, new Set(rightList));
  const right = joinSplitWords(rightList, left);
  if (!left.size || !right.size) return words(leftTitle) === words(rightTitle) && !!words(leftTitle);
  const shared = [...left].filter(word => right.has(word)).length;
  const jaccard = shared / (left.size + right.size - shared);
  const containment = shared / Math.min(left.size, right.size);
  return jaccard >= 0.4 || containment >= 0.6;
}

function differentZips(left, right) {
  return left.zip && right.zip && left.zip !== right.zip;
}

function sameStreetSale(left, right) {
  if (!left.streetAddress || !right.streetAddress || differentZips(left, right)) return false;
  const sameCity = left.city && words(left.city) === words(right.city);
  const sameZip = left.zip && left.zip === right.zip;
  return (sameCity || sameZip) && sameStreet(left.streetAddress, right.streetAddress)
    && datesOverlap(left, right);
}

// The fallback for a listing whose street address is still held: same
// normalized company, overlapping dates, the same ZIP (or the same city when
// a ZIP is missing), and titles that plausibly name the same sale. A company
// match alone cannot override two differently written street addresses.
function companyMatch(left, right) {
  if (left.streetAddress && right.streetAddress) return false;
  if (!sameCompany(left.company, right.company) || !datesOverlap(left, right)) return false;
  const sameZip = left.zip && left.zip === right.zip;
  const sameCity = left.city && words(left.city) === words(right.city);
  if (differentZips(left, right)) return sameCity && heldZipCrossPost(left, right);
  // Metro city and suburb names can differ for the same ZIP and one sale.
  if (!sameZip && !sameCity) return false;
  return titleSimilarity(left.title, right.title);
}

// A source that still holds the street can show a neighbouring ZIP, so the
// held listing's ZIP may differ from the released one's ("TIME CAPSULE IN
// MARIETTA!" sat in 30064 on EstateSales.net and at a 30060 street on
// EstateSales.org, Atlanta feed 2026-11-25). Merge across the ZIPs only when
// exactly one side has released its street and the titles are the same in
// every meaningful word; the caller has already required the same company,
// the same city and overlapping dates.
//
// Both sources can hold the street and still place the sale in different
// ZIPs of one neighbourhood ("SUPER WEST MEADE ESTATE SALE!!" by Estate Sales
// By Sheila sat in 37221 on EstateSales.org and 37205 on EstateSales.net,
// Nashville feed 2026-11-26). With no street on either side, merge only when
// the titles are the same, the listings give the same contact phone and they
// list exactly the same sale days.
function heldZipCrossPost(left, right) {
  if (!titlesSame(left.title, right.title)) return false;
  if (!left.streetAddress !== !right.streetAddress) return true;
  return !left.streetAddress && !right.streetAddress && samePhone(left, right) && sameDays(left, right);
}

function phoneDigits(record) {
  const digits = String(record.contactPhone || '').replace(/\D/g, '');
  return digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
}

function samePhone(left, right) {
  const a = phoneDigits(left);
  return a.length === 10 && a === phoneDigits(right);
}

function sameDays(left, right) {
  const days = record => [...new Set(record.sessions.map(session => session.date))].sort().join(',');
  return left.sessions.length > 0 && days(left) === days(right);
}

function sameSessions(left, right) {
  if (!left.sessions.length || left.sessions.length !== right.sessions.length) return false;
  if (!left.sessions.every(({date, start, end}) => date && start && end)) return false;
  const keys = record => record.sessions.map(({date, start, end}) => JSON.stringify([date, start, end])).sort();
  const rightKeys = keys(right);
  return keys(left).every((key, i) => key === rightKeys[i]);
}

function crossPostMatch(left, right) {
  if (left.zip && left.zip === right.zip) {
    // Contact and schedule can identify a cross-post even when both streets
    // are public (e.g. a numbered address versus nearby cross streets).
    if (samePhone(left, right) && sameDays(left, right) && titleSimilarity(left.title, right.title)) return true;
    // Different source sites sharing the same ZIP, phone, exact session set
    // and leading company core identify one sale even when each site writes
    // a different title summary (Donna Davis / Margaret Boyles, Atlanta
    // 2026-12-09). Never overrides two released streets or merges same-site listings.
    if (left.source?.name && right.source?.name && left.source.name !== right.source.name
        && !(left.streetAddress && right.streetAddress)
        && samePhone(left, right) && sameSessions(left, right)
        && sameCompany(left.company, right.company)) return true;
    if ((!left.company?.trim() || !right.company?.trim()) && titlesSame(left.title, right.title)
        && sameSessions(left, right)) return true;
  }
  return companyMatch(left, right);
}

function possibleCrossPost(leftGroup, rightGroup) {
  if (leftGroup.some(left => rightGroup.some(right => left.source.name === right.source.name))) return false;
  const zipClash = leftGroup.some(left => rightGroup.some(right => differentZips(left, right)));
  if (!zipClash) return leftGroup.some(left => rightGroup.some(right => crossPostMatch(left, right)));
  // Across different ZIPs every pair must pass, which only the held-ZIP rule allows.
  return leftGroup.every(left => rightGroup.every(right => companyMatch(left, right)));
}

export function groupSales(records) {
  const seen = new Set();
  const groups = [];
  const sorted = [...records].sort((a, b) => Number(!!b.streetAddress) - Number(!!a.streetAddress));
  for (const record of sorted) {
    if (seen.has(record.source.url)) continue;
    seen.add(record.source.url);
    const exact = record.streetAddress && groups.filter(group => group.every(other => sameStreetSale(other, record)));
    if (exact && exact.length === 1) exact[0].push(record);
    else groups.push([record]);
  }

  // Evaluate all fallback candidates before merging. Greedy insertion of a hidden
  // listing can silently join two sales run by the same company on the same day.
  const candidates = groups.map(() => new Set());
  for (let i = 0; i < groups.length; i++) {
    for (let j = i + 1; j < groups.length; j++) {
      if (!possibleCrossPost(groups[i], groups[j])) continue;
      candidates[i].add(j);
      candidates[j].add(i);
    }
  }

  const pooled = [];
  const visited = new Set();
  for (let i = 0; i < groups.length; i++) {
    if (visited.has(i)) continue;
    const component = [i];
    visited.add(i);
    for (const index of component) {
      for (const neighbor of candidates[index]) {
        if (visited.has(neighbor)) continue;
        visited.add(neighbor);
        component.push(neighbor);
      }
    }
    // Every group must agree with every other one. Leave one-to-many matches
    // as separate sales and preserve all exact street matches made above.
    if (component.every(index => candidates[index].size === component.length - 1)) {
      pooled.push(component.flatMap(index => groups[index]));
    } else {
      pooled.push(...component.map(index => groups[index]));
    }
  }
  return pooled;
}

export function mergeGroup(group) {
  const anchor = group[0];
  // When one source gives cross streets, keep the numbered address from its partner.
  const address = group.find(r => /^\d+[a-z]?(?:-\d+)?\s/i.test(r.streetAddress)) ?? anchor;
  const sessions = new Map();
  for (const record of group) {
    for (const date of new Set(record.sessions.map(s => s.date))) {
      const daily = record.sessions.filter(s => s.date === date);
      if (!sessions.has(date)) {
        sessions.set(date, daily.map(s => ({date, start: s.start || null, end: s.end || null})));
        continue;
      }
      // Preserve one source's day schedule when cross-posts give conflicting hours.
      for (const previous of sessions.get(date)) {
        const same = daily.find(s => s.start && s.start === previous.start)
          ?? (daily.length === 1 && !previous.start ? daily[0] : null);
        if (same) {
          previous.start ||= same.start || null;
          previous.end ||= same.end || null;
        }
      }
    }
  }
  // Contact, photos and the listing texts pool with the sessions: the first
  // public phone or company page wins, photo URLs union without repeats, and
  // the count is the largest any one source reported (a source can report a
  // count far beyond the URLs worth storing). `description` and `photoText`
  // stay inside the collector; the feeds carry only what they support.
  const photoUrls = [...new Set(group.flatMap(record => record.photoUrls ?? []))];
  const knownCounts = group.map(record => record.photoCount
    ?? (Array.isArray(record.photoUrls) ? record.photoUrls.length : null))
    .filter(count => count !== null);
  const descriptions = group.map(record => record.description).filter(Boolean);
  return {
    title: anchor.title, company: group.find(r => r.company)?.company ?? null,
    streetAddress: address.streetAddress || null,
    city: address.city || group.find(r => r.city)?.city || null,
    zip: address.zip || group.find(r => r.zip)?.zip || null,
    addressHidden: !address.streetAddress,
    sessions: [...sessions.values()].flat().sort((a, b) => a.date.localeCompare(b.date)
      || (a.start ?? '').localeCompare(b.start ?? '')),
    sources: group.map(r => r.source).sort((a, b) => a.url.localeCompare(b.url)),
    contactPhone: group.find(r => r.contactPhone)?.contactPhone ?? null,
    contactUrl: group.find(r => r.contactUrl)?.contactUrl ?? null,
    photoUrls,
    photoCount: knownCounts.length ? Math.max(...knownCounts) : null,
    description: descriptions.sort((a, b) => b.length - a.length)[0] ?? null,
    photoText: [...new Set(group.map(record => record.photoText).filter(Boolean))].join(' ') || null,
  };
}

export function listingId(url) {
  return createHash('sha256').update(url).digest('hex').slice(0, 16);
}

// A per-source listing key that survives URL slug edits (e.g. EstateSales.org
// rewriting its title slug when a seller edits a title, or EstateSales.net
// changing a city slug for the same numeric sale ID).
export function sourceListingKey(source) {
  const url = source?.url ?? '';
  if (source?.name === 'EstateSales.org') {
    const match = url.match(/^https?:\/\/(?:www\.)?estatesales\.org\/estate-sales\/[a-z]{2}\/[^/]+\/\d{5}\/(?:[^/?#]*-)?(\d+)(?:[/?#]|$)/i);
    if (match) return 'EstateSales.org:' + match[1];
  }
  if (source?.name === 'EstateSales.net') {
    const match = url.match(/^https?:\/\/(?:www\.)?estatesales\.net\/[A-Z]{2}\/[^/]+\/\d{5}\/(\d+)(?:[/?#]|$)/i);
    if (match) return 'EstateSales.net:' + match[1];
  }
  if (source?.name === 'EstateSale.com') {
    const match = url.match(/^https?:\/\/(?:www\.)?estatesale\.com\/sales\/view\/(\d+)(?:\.html)?(?:[?#]|$)/i);
    if (match) return 'EstateSale.com:' + match[1];
  }
  if (source?.name?.startsWith('Craigslist')) {
    const match = url.match(/\/d\/[^/]+\/([A-Za-z0-9]+)(?:\.html)?(?:[/?#]|$)/i);
    if (match) return 'Craigslist:' + match[1];
  }
  return url;
}

function earliestSeen(ids, photoState) {
  let earliest = null;
  for (const id of ids) {
    const seen = photoState?.[id]?.firstSeen;
    if (typeof seen === 'string' && seen && (!earliest || seen < earliest)) earliest = seen;
  }
  return earliest;
}

function compareIdCandidates(a, b) {
  if (a.firstSeen !== b.firstSeen) {
    if (!a.firstSeen) return 1;
    if (!b.firstSeen) return -1;
    const order = a.firstSeen.localeCompare(b.firstSeen);
    if (order) return order;
  }
  if (a.hasRead !== b.hasRead) return Number(b.hasRead) - Number(a.hasRead);
  return a.id.localeCompare(b.id);
}

// Assign a deterministic, refresh-stable primary `id` and sorted `aliases`
// list to every merged sale in a city feed. Once a sale has been published,
// gaining a second source, merging with another published sale, or changing a
// source URL slug keeps the earliest-published member ID and lists every other
// member ID (past or present) under `aliases`.
export function resolveSaleIds(sales, {previousSales = [], photoState = {}, photoReads = {}} = {}) {
  const prevByUrl = new Map();
  const prevByKey = new Map();
  const prevById = new Map();
  const addIndex = (map, key, prev) => {
    if (!key) return;
    let bucket = map.get(key);
    if (!bucket) map.set(key, bucket = new Set());
    bucket.add(prev);
  };
  for (const prev of previousSales ?? []) {
    if (!prev?.id) continue;
    addIndex(prevById, prev.id, prev);
    for (const alias of prev.aliases ?? []) {
      if (typeof alias === 'string' && alias) addIndex(prevById, alias, prev);
    }
    for (const source of prev.sources ?? []) {
      addIndex(prevByUrl, source.url, prev);
      addIndex(prevByKey, sourceListingKey(source), prev);
    }
  }

  const entries = sales.map(sale => {
    const sources = sale.sources ?? [];
    const memberIds = [...new Set(sources.map(src => listingId(src.url)))];
    const memberIdSet = new Set(memberIds);
    const memberKeySet = new Set(sources.map(src => sourceListingKey(src)));
    const matched = new Set();
    for (const source of sources) {
      for (const prev of prevByUrl.get(source.url) ?? []) matched.add(prev);
      for (const prev of prevByKey.get(sourceListingKey(source)) ?? []) matched.add(prev);
      for (const prev of prevById.get(listingId(source.url)) ?? []) matched.add(prev);
    }
    return {sources, memberIds, memberIdSet, memberKeySet, matched};
  });

  // If a previously merged sale splits back into separate sales on a later
  // refresh, only the new sale that still owns the previous primary ID keeps it.
  const prevClaimants = new Map();
  for (const entry of entries) {
    for (const prev of entry.matched) {
      let list = prevClaimants.get(prev);
      if (!list) prevClaimants.set(prev, list = []);
      list.push(entry);
    }
  }
  const splitAwayIds = new Map();
  for (const [prev, claimants] of prevClaimants) {
    if (claimants.length <= 1) continue;
    const primaryPrevSource = (prev.sources ?? []).find(src => listingId(src.url) === prev.id);
    const primaryPrevKey = primaryPrevSource ? sourceListingKey(primaryPrevSource) : null;
    const ranked = [...claimants].sort((a, b) => {
      const aDirect = a.memberIdSet.has(prev.id) ? 0 : 1;
      const bDirect = b.memberIdSet.has(prev.id) ? 0 : 1;
      if (aDirect !== bDirect) return aDirect - bDirect;
      const aKey = primaryPrevKey && a.memberKeySet.has(primaryPrevKey) ? 0 : 1;
      const bKey = primaryPrevKey && b.memberKeySet.has(primaryPrevKey) ? 0 : 1;
      if (aKey !== bKey) return aKey - bKey;
      const aMin = [...a.memberIds].sort()[0] ?? '';
      const bMin = [...b.memberIds].sort()[0] ?? '';
      return aMin.localeCompare(bMin);
    });
    const owner = ranked[0];
    let excluded = splitAwayIds.get(owner);
    if (!excluded) splitAwayIds.set(owner, excluded = new Set());
    for (const loser of ranked.slice(1)) {
      loser.matched.delete(prev);
      for (const mid of loser.memberIds) excluded.add(mid);
    }
  }

  const chosen = entries.map(entry => {
    const matched = [...entry.matched];
    let id;
    if (matched.length) {
      const candidates = matched.map(prev => {
        const prevIds = [prev.id, ...(Array.isArray(prev.aliases) ? prev.aliases : [])];
        return {
          id: prev.id,
          firstSeen: earliestSeen(prevIds, photoState),
          hasRead: prev.photoRead === true || prevIds.some(candidateId => Object.hasOwn(photoReads, candidateId)),
        };
      }).sort(compareIdCandidates);
      id = candidates[0].id;
    } else {
      const known = entry.memberIds
        .filter(mid => photoState?.[mid]?.firstSeen || Object.hasOwn(photoReads, mid))
        .map(mid => ({
          id: mid,
          firstSeen: earliestSeen([mid], photoState),
          hasRead: Object.hasOwn(photoReads, mid),
        }))
        .sort(compareIdCandidates);
      id = known.length ? known[0].id : listingId(entry.sources[0].url);
    }
    return {entry, id};
  });

  const primaryIds = new Set(chosen.map(item => item.id));
  return chosen.map(({entry, id}) => {
    const aliases = new Set(entry.memberIds);
    const excluded = splitAwayIds.get(entry);
    for (const prev of entry.matched) {
      aliases.add(prev.id);
      for (const alias of prev.aliases ?? []) {
        if (typeof alias === 'string' && alias) aliases.add(alias);
      }
      for (const source of prev.sources ?? []) {
        if (source?.url) aliases.add(listingId(source.url));
      }
    }
    aliases.delete(id);
    for (const otherId of primaryIds) aliases.delete(otherId);
    if (excluded) for (const mid of excluded) aliases.delete(mid);
    return {id, aliases: [...aliases].sort()};
  });
}
