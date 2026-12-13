import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import https from 'https';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const APP_ID = process.env.PCO_CLIENT_ID || process.env.PCO_APP_ID;
const SECRET = process.env.PCO_SECRET;

// Fallback card artwork when an event/group has no uploaded image (or only a
// generic PCO placeholder). Keeps every card visually consistent.
const DEFAULT_EVENT_IMAGE = 'assets/img/event-default.svg';

function api(apiPath) {
  return new Promise((resolve, reject) => {
    const auth = 'Basic ' + Buffer.from(`${APP_ID}:${SECRET}`).toString('base64');
    const req = https.request(
      { hostname: 'api.planningcenteronline.com', path: apiPath, method: 'GET', headers: { Authorization: auth, Accept: 'application/json' } },
      (res) => {
        let body = '';
        res.on('data', (c) => (body += c.toString()));
        res.on('end', () => {
          try { resolve({ status: res.statusCode, json: JSON.parse(body) }); }
          catch { reject(new Error(`bad json ${res.statusCode} for ${apiPath}`)); }
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

function nextPath(url) {
  if (!url) return null;
  const u = new URL(url, 'https://api.planningcenteronline.com');
  return `${u.pathname}${u.search}`;
}

// Follow PCO's `links.next` pagination. The events page must not silently drop
// tagged calendar events or whitelisted group events that fall beyond page 1.
async function apiAll(apiPath, label) {
  let next = apiPath;
  const data = [];
  const included = [];
  for (let page = 0; next && page < 100; page++) {
    const res = await api(next);
    if (res.status !== 200) throw new Error(`${label || 'PCO'} HTTP ${res.status} for ${next}`);
    data.push(...(res.json.data || []));
    if (res.json.included) included.push(...res.json.included);
    next = nextPath(res.json.links && res.json.links.next);
  }
  return { data, included };
}

const CHURCH_CENTER = 'https://journeyofgrace.churchcenter.com';
const GROUPS_DIR = `${CHURCH_CENTER}/groups`;

// Phoenix, AZ is UTC-7 year round (no DST).
const PHX_OFFSET_MS = 7 * 3600 * 1000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_FULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function phx(iso) {
  const d = new Date(iso);
  return new Date(d.getTime() - PHX_OFFSET_MS);
}

function pad(n, w) {
  return String(n).padStart(w || 2, '0');
}

function utcBasic(iso) {
  if (!iso) return '';
  return iso.slice(0, 19).replace(/[-:]/g, '') + 'Z';
}

function utcDateOnly(iso) {
  if (!iso) return '';
  return iso.slice(0, 10).replace(/-/g, '');
}

// Build a Google Calendar template URL. For all-day events use date-only
// params (end exclusive); otherwise UTC datetime params.
function googleCalendarLink(name, startsIso, endsIso, allDay, address) {
  const text = encodeURIComponent(name);
  let dates;
  if (allDay) {
    const startD = utcDateOnly(startsIso);
    let endD = utcDateOnly(endsIso) || startD;
    dates = `${startD}/${endD}`;
  } else {
    dates = `${utcBasic(startsIso)}/${utcBasic(endsIso)}`;
  }
  const location = address ? `&location=${encodeURIComponent(address)}` : '';
  return `http://www.google.com/calendar/event?action=TEMPLATE&text=${text}&dates=${dates}${location}`;
}

// Format a 24h hour/minute pair from a Phoenix-local Date as "H:MM AM/PM".
function fmt12(d) {
  let h = d.getUTCHours();
  const m = pad(d.getUTCMinutes());
  const ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12;
  if (h === 0) h = 12;
  return `${h}:${m} ${ap}`;
}

function fmt24(d) {
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

// Card DOM mirrors the existing events.html `.eventlist-event` structure so the
// shared CSS and js/main.js `initEventExports()` keep working.
function renderCard(ev) {
  const link = ev.link;
  const allDay = !!ev.allDay;
  const dateAttr = ev.dateLocalIso || ''; // YYYY-MM-DD (Phoenix)
  if (!dateAttr) return '';
  const month = MONTHS[ev.month];
  const day = ev.day;
  const wday = DAYS[ev.weekday];
  const monthFull = MONTHS_FULL[ev.month];
  const year = ev.year;

  // Card title = event (series) name. PCO's scheduled-event (EventTime) name
  // can differ — e.g. a "Family First Sunday" event scheduled as a breakfast.
  // Show it as a small subtitle, but only when the instance has a single
  // scheduled time (multi-block events like Setup/Teardown stay clean).
  const titleKey = String(ev.name || '').trim().toLowerCase();
  const scheduledNames = (ev.scheduledNames || []).map((n) => String(n).trim()).filter(Boolean);
  const extraNames = scheduledNames.filter((n) => n.toLowerCase() !== titleKey);
  const showScheduled = scheduledNames.length === 1 && extraNames.length === 1;

  const time12 = allDay ? 'All Day' : fmt12(ev.startLocal);
  const time24 = allDay ? '' : fmt24(ev.startLocal);
  const start12 = allDay ? 'All Day' : fmt12(ev.startLocal);
  const end12 = allDay ? 'All Day' : fmt12(ev.endLocal);
  const start24 = allDay ? '' : fmt24(ev.startLocal);
  const end24 = allDay ? '' : fmt24(ev.endLocal);

  let addressLi = '';
  if (ev.addressLines && ev.addressLines.length) {
    const lines = ev.addressLines.map((l) => `                  <span class="eventlist-meta-address-line">${esc(l)}</span>`).join('\n');
    const maplink = encodeURIComponent(ev.addressLines.join(' '));
    addressLi = `              <li class="eventlist-meta-item eventlist-meta-address event-meta-item">
${lines}
                <a href="https://maps.google.com/?q=${maplink}" class="eventlist-meta-address-maplink" target="_blank">(map)</a>
              </li>`;
  }

  const exportLi = `            <li class="eventlist-meta-item eventlist-meta-export event-meta-item">
              <a href="${ev.googleUrl}" class="eventlist-meta-export-google" target="_blank" rel="noopener">Google Calendar</a>
              <span class="eventlist-meta-export-divider"></span>
              <a href="events" class="eventlist-meta-export-ical">ICS</a>
            </li>`;

  const excerpt = ev.description
    ? `          <div class="eventlist-excerpt"><p class="">${esc(ev.description)}</p></div>`
    : (ev.groupName
      ? `          <div class="eventlist-excerpt"><p class="">Part of the ${esc(ev.groupName)} group.</p></div>`
      : '');

  const thumb = ev.imageUrl
    ? `      <a href="${link}" class="eventlist-column-thumbnail content-fill"><img src="${ev.imageUrl}" data-src="${ev.imageUrl}" data-image="${ev.imageUrl}" data-image-focal-point="0.5,0.5" alt="${esc(ev.name)}" class="eventlist-thumbnail" data-load="false"></a>
`
    : '';

  return `      <article class="eventlist-event ${allDay ? 'eventlist-event--allday ' : ''}eventlist-event--upcoming">
${thumb}
        <a href="${link}" class="eventlist-column-date">
          <div class="eventlist-datetag">
            <div class="eventlist-datetag-inner">
              <div class="eventlist-datetag-startdate eventlist-datetag-startdate--month">${month}</div>
              <div class="eventlist-datetag-startdate eventlist-datetag-startdate--day">${day}</div>
              <div class="eventlist-datetag-time"><span class="event-time-12hr">${time12}</span><span class="event-time-24hr">${time24}</span></div>
              <div class="eventlist-datetag-status"></div>
            </div>
          </div>
        </a>
        <div class="eventlist-column-info">
          <h1 class="eventlist-title"><a href="${link}" class="eventlist-title-link">${esc(ev.name)}</a></h1>
${showScheduled ? `          <p class="eventlist-subtitle">${esc(extraNames[0])}</p>\n` : ''}          <ul class="eventlist-meta event-meta">
            <li class="eventlist-meta-item eventlist-meta-date event-meta-item">
              <time class="event-date" datetime="${dateAttr}">${wday}, ${monthFull} ${day}, ${year}</time>
            </li>
            <li class="eventlist-meta-item eventlist-meta-time event-meta-item">
              <span class="event-time-12hr">
                <time class="event-time-12hr-start" datetime="${dateAttr}">${start12}</time>
                <span class="event-datetime-divider"></span>
                <time class="event-time-12hr-end" datetime="${dateAttr}">${end12}</time>
              </span>
              <span class="event-time-24hr">
                <time class="event-time-24hr-start" datetime="${dateAttr}">${start24}</time>
                <span class="event-datetime-divider"></span>
                <time class="event-time-24hr-end" datetime="${dateAttr}">${end24}</time>
              </span>
            </li>
${addressLi}
${exportLi}
          </ul>
${excerpt}
          <a href="${link}" class="eventlist-button sqs-button-element--primary">
            View Event &#8594;
          </a>
        </div>
        <div class="clear"></div>
      </article>`;
}

function esc(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// PCO still carries the former "Mesa Naz" name in some event locations.
// Normalize dynamic event content to match the site's current branding.
function brandText(s) {
  return String(s || '').replace(/Mesa\s+Naz/gi, 'Journey of Grace');
}

function cleanLocationName(raw) {
  const name = String(raw || '').trim();
  if (!/mesa\s+naz/i.test(name)) return brandText(name);
  const rest = name.replace(/^.*?mesa\s+naz\s*[-–—:]?\s*/i, '').trim();
  return rest && !/^955\s+e(ast)?\s+university/i.test(rest)
    ? `Journey of Grace - ${brandText(rest)}`
    : 'Journey of Grace';
}

function stripHtml(s) {
  return String(s || '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

function nameKey(s) {
  return brandText(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

// Build a card model from a calendar event instance. Calendar events often
// carry no description or image of their own, so fall back to matching group
// metadata (description, schedule, type, location, header image).
function calendarCard(inst, meta, group, eventTimes) {
  const a = inst.attributes;
  const info = meta || {};
  const grp = group || {};
  const startLocal = phx(a.starts_at);
  const endLocal = phx(a.ends_at || a.starts_at);
  const dateLocalIso = `${startLocal.getUTCFullYear()}-${pad(startLocal.getUTCMonth() + 1)}-${pad(startLocal.getUTCDate())}`;
  const locName = cleanLocationName(typeof a.location === 'string' ? a.location : (a.location && a.location.name) || '');
  const name = brandText(info.name || a.name || 'Church Event');
  const scheduledNames = (eventTimes || []).map((t) => brandText(String(t || '').trim())).filter(Boolean);
  const addressLines = [];
  if (locName) addressLines.push(locName);
  addressLines.push('955 East University Drive', 'Mesa, AZ, 85203');
  if (!locName) addressLines.push('United States');
  const eventId = inst.relationships && inst.relationships.event && inst.relationships.event.data && inst.relationships.event.data.id;
  return {
    eventId: eventId || '',
    name,
    scheduledNames,
    link: a.church_center_url || `${CHURCH_CENTER}/calendar`,
    allDay: !!a.all_day_event,
    startLocal,
    endLocal,
    month: startLocal.getUTCMonth(),
    day: startLocal.getUTCDate(),
    weekday: startLocal.getUTCDay(),
    year: startLocal.getUTCFullYear(),
    dateLocalIso,
    addressLines,
    description: brandText(info.description || grp.description || grp.schedule || grp.typeDescription || grp.locationName || ''),
    groupName: brandText(grp.name || ''),
    imageUrl: realHeaderImage(info.imageUrl || grp.image || '') || DEFAULT_EVENT_IMAGE,
    googleUrl: googleCalendarLink(name, a.starts_at, a.ends_at || a.starts_at, a.all_day_event, addressLines.join(', ')),
  };
}

// PCO default header images are generic placeholders (URL contains /defaults/);
// only surface genuinely uploaded group images on the card.
function realHeaderImage(url) {
  if (!url) return '';
  if (url.indexOf('/defaults/') !== -1) return '';
  return url;
}

// Build a card model from a group event. PCO group events usually have no
// description, so fall back to the group's own description/schedule/type.
function groupCard(ev, groupName, locationName, headerImage, groupLink, groupDescription, groupSchedule, groupTypeDescription) {
  const a = ev.attributes;
  const startLocal = phx(a.starts_at);
  const endLocal = phx(a.ends_at || a.starts_at);
  const dateLocalIso = `${startLocal.getUTCFullYear()}-${pad(startLocal.getUTCMonth() + 1)}-${pad(startLocal.getUTCDate())}`;
  const locName = cleanLocationName(locationName);
  const name = brandText(a.name || 'Group Event');
  const addressLines = [];
  if (locName) addressLines.push(locName);
  addressLines.push('955 East University Drive', 'Mesa, AZ, 85203');
  if (!locName) addressLines.push('United States');
  const groupId = ev.relationships && ev.relationships.group && ev.relationships.group.data && ev.relationships.group.data.id;
  return {
    name,
    link: groupLink || (groupId ? `${GROUPS_DIR}/${groupId}` : `${CHURCH_CENTER}/calendar`),
    allDay: false,
    startLocal,
    endLocal,
    month: startLocal.getUTCMonth(),
    day: startLocal.getUTCDate(),
    weekday: startLocal.getUTCDay(),
    year: startLocal.getUTCFullYear(),
    dateLocalIso,
    addressLines,
    description: brandText(stripHtml(a.description || groupDescription || groupSchedule || groupTypeDescription || '')),
    groupName: brandText(groupName || ''),
    imageUrl: realHeaderImage(headerImage || '') || DEFAULT_EVENT_IMAGE,
    googleUrl: googleCalendarLink(name, a.starts_at, a.ends_at || a.starts_at, false, addressLines.join(', ')),
  };
}

// Whitelist = GH Actions variable `PCO_GROUP_WHITELIST`:
// COMMA-separated list (spaces allowed in names) of group identifiers.
// An entry may be a group id token, a group name, or a group type name.
// Entries are matched against group names/types using the closest match,
// so friendly names (e.g. "ROC Youth Group") work even if slightly different
// from the exact name in PCO. FAIL-CLOSED: an empty/unset whitelist matches
// NOTHING (nothing shows) — a whitelist, not a blacklist.
function parseWhitelist() {
  return (process.env.PCO_GROUP_WHITELIST || '')
    .split(',')
    .map((t) => t.trim().replace(/^["']|["']$/g, ''))
    .filter(Boolean);
}

// Optional calendar filter = GH Actions variable `PCO_CALENDAR_TAG`:
// comma-separated tag names. Only calendar events carrying at least one of
// these tags are shown. FAIL-CLOSED: empty/unset = no calendar events shown.
function parseCalendarTags() {
  return (process.env.PCO_CALENDAR_TAG || '')
    .split(',')
    .map((t) => t.trim().toLowerCase().replace(/^["']|["']$/g, ''))
    .filter(Boolean);
}

// Collapse a string to lowercase alphanumeric words for fuzzy comparison.
function norm(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ');
}

function bigrams(s) {
  const out = new Set();
  for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
  return out;
}

// 0..1 similarity: exact = 1, containment = 0.85, else bigram Dice overlap.
function similarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.includes(b) || b.includes(a)) return 0.85;
  const A = bigrams(a);
  const B = bigrams(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const g of A) if (B.has(g)) inter++;
  return (2 * inter) / (A.size + B.size);
}

// Resolve the whitelist to the set of matching group ids.
// Order: exact id -> exact name/type -> closest fuzzy name/type match.
function buildMatchedGroupIds(groupsById, whitelist) {
  const matched = new Set();
  if (!whitelist || !whitelist.length) return matched; // fail closed: nothing
  for (const token of whitelist) {
    const t = norm(token);
    const entries = Object.values(groupsById);
    // 1. exact id
    let hit = false;
    for (const g of entries) {
      if (String(g.id) === token.trim()) { matched.add(g.id); hit = true; }
    }
    if (hit) continue;
    // 2. exact name or type
    for (const g of entries) {
      if (norm(g.name) === t || norm(g.typeName) === t) { matched.add(g.id); hit = true; }
    }
    if (hit) continue;
    // 3. closest fuzzy match on name/type
    let bestScore = 0;
    const bestIds = [];
    for (const g of entries) {
      const s = Math.max(similarity(t, norm(g.name)), similarity(t, norm(g.typeName)));
      if (s > bestScore) { bestScore = s; bestIds.length = 0; bestIds.push(g.id); }
      else if (s === bestScore && s > 0) bestIds.push(g.id);
    }
    if (bestScore >= 0.5) bestIds.forEach((id) => matched.add(id));
  }
  return matched;
}

// Does a card's tag set match any configured calendar tag? Empty filter = no.
function inCalendarTag(cardTags, tags) {
  if (!tags || !tags.length) return false; // fail closed
  const card = (cardTags || []).map((t) => t.toLowerCase());
  return tags.some((t) => card.includes(t));
}

async function fetchAll() {
  const today = new Date().toISOString().slice(0, 10);

  // Local verifiability: allow mock data via MOCK=1 (no PCO creds needed).
  if (process.env.MOCK === '1') {
    const mkAllDay = {
      attributes: {
        name: 'Mock All-Day Retreat',
        starts_at: '2026-08-15T07:00:00Z',
        ends_at: '2026-08-16T06:59:59Z',
        all_day_event: true,
        location: '',
        church_center_url: `${CHURCH_CENTER}/calendar/event/998`,
      },
      relationships: { event: { data: { id: 'ev-998' } } },
    };
    const calCards = [
      calendarCard({ attributes: { name: 'Mock Website Sunday', starts_at: '2026-08-10T18:00:00Z', ends_at: null, all_day_event: false, location: 'Fireplace Hall', church_center_url: `${CHURCH_CENTER}/calendar/event/999` }, relationships: { event: { data: { id: 'ev-999' } } } }),
      calendarCard(mkAllDay),
    ];
    const calTagMap = { 'ev-999': ['website'], 'ev-998': ['unlisted'] };
    const tagFilteredCal = calCards.filter((c) => inCalendarTag(calTagMap[c.eventId], parseCalendarTags()));

    // Mock real PCO group names so closest-match can be exercised (e.g. a
    // fuzzy entry like "ROC Youth Club" still resolves to "ROC Youth Group").
    const mockGroups = {
      '1998843': { id: '1998843', name: 'ROC Youth Group', typeName: 'Youth' },
      '1691333': { id: '1691333', name: 'Men\u2019s Breakfast', typeName: 'Fellowship' },
      '734809': { id: '734809', name: 'Sunday Morning Life Group', typeName: 'Life Group' },
    };
    const mkGrp = (starts, groupId, locId, locName, img) => (
      Object.assign(
        groupCard(
          { attributes: { name: mockGroups[groupId].name, starts_at: starts, ends_at: null, description: 'All are welcome!' }, relationships: { group: { data: { id: groupId } }, location: { data: { id: locId } } } },
          mockGroups[groupId].name,
          locName || '',
          img || ''
        ),
        { groupId }
      )
    );
    const grpCards = [
      mkGrp('2026-11-29T18:00:00Z', '1998843', null, '', 'https://groups-production.s3.amazonaws.com/uploads/group/header_image/1998843/medium_real.png'),
      mkGrp('2026-11-29T16:00:00Z', '1691333', '1080835', 'Fireplace Hall', 'https://groups-production.s3.amazonaws.com/defaults/thumbnail_8.png'),
      mkGrp('2026-12-01T02:00:00Z', '734809', null, '', 'https://groups-production.s3.amazonaws.com/uploads/group/header_image/734809/medium_RESTORE.jpg'),
    ];
    const matchedMock = buildMatchedGroupIds(mockGroups, parseWhitelist());
    const whitelistedGrp = grpCards.filter((c) => matchedMock.has(c.groupId));
    if (parseWhitelist().length) {
      console.log(`Group whitelist active (${parseWhitelist().join(', ')}): kept ${whitelistedGrp.length}, dropped ${grpCards.length - whitelistedGrp.length}`);
    }
    return { calCards: tagFilteredCal, grpCards: whitelistedGrp, today };
  }

  // Load all groups once so whitelist matching sees every group, and calendar
  // cards can borrow group images/descriptions when the event lacks them.
  const groupsRes = await apiAll('/groups/v2/groups?per_page=100&include=group_type,location', 'groups');
  const groupTypes = {};
  for (const t of groupsRes.included) {
    if (t.type === 'GroupType') {
      groupTypes[t.id] = {
        name: (t.attributes && t.attributes.name) || '',
        description: stripHtml(t.attributes && t.attributes.description),
      };
    }
  }
  const groupLocNames = {};
  for (const l of groupsRes.included) {
    if (l.type === 'Location') groupLocNames[l.id] = (l.attributes && l.attributes.name) || '';
  }
  const groupsById = {};
  for (const g of groupsRes.data) {
    const a = g.attributes || {};
    const gt = g.relationships && g.relationships.group_type && g.relationships.group_type.data;
    const gl = g.relationships && g.relationships.location && g.relationships.location.data;
    const typeInfo = gt ? groupTypes[gt.id] : null;
    const hi = a.header_image || {};
    groupsById[g.id] = {
      id: g.id,
      name: a.name,
      typeName: typeInfo ? typeInfo.name : '',
      typeDescription: typeInfo ? typeInfo.description : '',
      description: stripHtml(a.description_as_plain_text || a.description || ''),
      schedule: (a.schedule || '').trim(),
      locationName: gl ? groupLocNames[gl.id] : '',
      eventsVisibility: a.events_visibility,
      image: hi.original || hi.medium || '',
      publicUrl: a.public_church_center_web_url || '',
    };
  }
  const groupByName = new Map();
  for (const g of Object.values(groupsById)) {
    const key = nameKey(g.name);
    if (key && !groupByName.has(key)) groupByName.set(key, g);
  }

  const calInstances = await apiAll(
    `/calendar/v2/event_instances?where[starts_at][gt]=${today}&order=starts_at&per_page=100&include=event,event_times`,
    'calendar event_instances'
  );

  // Calendar events must be both tagged for the website and public in Church
  // Center. Paginate so events later in the calendar are not skipped.
  const calTags = parseCalendarTags();
  let filteredCal = [];
  if (calTags.length) {
    const evRes = await apiAll('/calendar/v2/events?per_page=100&include=tags', 'calendar events');
    const tagNames = {};
    for (const t of evRes.included) {
      if (t.type === 'Tag') tagNames[t.id] = (t.attributes && t.attributes.name) || '';
    }
    const calEventMeta = {};
    const eventTimeNames = {};
    for (const inc of calInstances.included || []) {
      if (inc.type === 'EventTime') eventTimeNames[inc.id] = (inc.attributes && inc.attributes.name) || '';
    }
    for (const ev of evRes.data) {
      const a = ev.attributes || {};
      const tagIds = ((ev.relationships && ev.relationships.tags && ev.relationships.tags.data) || []).map((r) => r.id);
      calEventMeta[ev.id] = {
        name: a.name || '',
        tags: tagIds.map((id) => tagNames[id]).filter(Boolean),
        visible: !!a.visible_in_church_center,
        description: stripHtml(a.description || a.summary || ''),
        imageUrl: a.image_url || '',
      };
    }
    const calCards = calInstances.data.map((inst) => {
      const eventId = inst.relationships && inst.relationships.event && inst.relationships.event.data && inst.relationships.event.data.id;
      const meta = calEventMeta[eventId] || {};
      const group = groupByName.get(nameKey(meta.name || (inst.attributes && inst.attributes.name)));
      const timeIds = ((inst.relationships && inst.relationships.event_times && inst.relationships.event_times.data) || []).map((r) => r.id);
      const times = timeIds.map((id) => eventTimeNames[id]).filter(Boolean);
      return calendarCard(inst, meta, group, times);
    });
    // Calendar events must be tagged for the website. The tag is authoritative:
    // a tagged event is listed even when it is not published in Church Center
    // (staff often tag an event before publishing it there).
    filteredCal = calCards.filter((c) => {
      const meta = calEventMeta[c.eventId];
      return meta && inCalendarTag(meta.tags, calTags);
    });
    // A monthly event produces an instance per month. Show the next
    // occurrence of each event series instead of 20+ duplicate cards.
    const seenSeries = new Set();
    const beforeDedupe = filteredCal.length;
    filteredCal = filteredCal.filter((c) => {
      if (!c.eventId || seenSeries.has(c.eventId)) return false;
      seenSeries.add(c.eventId);
      return true;
    });
    const unpublished = filteredCal.filter((c) => {
      const meta = calEventMeta[c.eventId];
      return meta && !meta.visible;
    }).length;
    console.log(`Calendar tag filter active (${calTags.join(', ')}): kept ${filteredCal.length}, dropped ${calCards.length - beforeDedupe} (not tagged), collapsed ${beforeDedupe - filteredCal.length} recurring instances${unpublished ? ` (${unpublished} not published in Church Center)` : ''}`);
  } else {
    console.log('Calendar tag filter not configured — no calendar events shown (fail closed).');
  }

  // Keep only public group events. `PCO_GROUP_WHITELIST=*` opts into every
  // public group; otherwise the whitelist remains fail-closed.
  const whitelist = parseWhitelist();
  const showAllGroups = whitelist.includes('*');
  let grpCards = [];
  let dropped = 0;
  let hidden = 0;
  if (whitelist.length) {
    const matchedGroupIds = showAllGroups
      ? new Set(Object.keys(groupsById))
      : buildMatchedGroupIds(groupsById, whitelist);

    const grpEvents = await apiAll(
      `/groups/v2/events?where[starts_at][gt]=${today}&order=starts_at&per_page=100&include=group,location`,
      'group events'
    );
    const locNames = {};
    for (const l of grpEvents.included) {
      if (l.type === 'Location') locNames[l.id] = (l.attributes && l.attributes.name) || '';
    }

    const groupsWithUpcoming = new Set();
    const seenSeries = new Set();
    const noPublicNames = new Set();
    let collapsed = 0;
    grpCards = grpEvents.data.map((ev) => {
      const gId = ev.relationships && ev.relationships.group && ev.relationships.group.data && ev.relationships.group.data.id;
      const group = groupsById[gId];
      if (!group || !matchedGroupIds.has(gId)) {
        dropped++;
        return null;
      }
      groupsWithUpcoming.add(gId);
      if (group.eventsVisibility !== 'public') {
        hidden++;
        return null;
      }
      // Only list groups that have a public Church Center page: the card's
      // "View Event" button links there, and PCO returns a null
      // public_church_center_web_url for groups not listed in Church Center
      // (so /groups/<id> would 404). Not public = not listed.
      if (!group.publicUrl) {
        noPublicNames.add(group.name);
        return null;
      }
      const repeat = ev.relationships && ev.relationships.repeating_event && ev.relationships.repeating_event.data;
      const seriesKey = repeat && repeat.id ? `r:${repeat.id}` : `e:${ev.id}`;
      if (seenSeries.has(seriesKey)) {
        collapsed++;
        return null;
      }
      seenSeries.add(seriesKey);
      const lId = ev.relationships && ev.relationships.location && ev.relationships.location.data && ev.relationships.location.data.id;
      return groupCard(
        ev,
        group.name,
        lId ? locNames[lId] : '',
        group.image,
        group.publicUrl || `${GROUPS_DIR}/${gId}`,
        group.description,
        group.schedule,
        group.typeDescription
      );
    }).filter(Boolean);

    if (noPublicNames.size) {
      console.log(`Groups without a public Church Center page (not listed): ${[...noPublicNames].join(', ')}`);
    }
    const emptyGroups = [...matchedGroupIds]
      .filter((gId) => !groupsWithUpcoming.has(gId))
      .map((gId) => groupsById[gId] && groupsById[gId].name)
      .filter(Boolean);
    if (emptyGroups.length) {
      console.log(`Groups with no upcoming events: ${emptyGroups.join(', ')}`);
    }
    const filterLabel = showAllGroups ? 'all groups' : whitelist.join(', ');
    console.log(`Group filter active (${filterLabel}): kept ${grpCards.length}, dropped ${dropped}, hidden ${hidden} (non-public events), collapsed ${collapsed} recurring instances`);
  } else {
    console.log('Group whitelist not configured — no group events shown (fail closed).');
  }

  return { calCards: filteredCal, grpCards, today };
}

async function regenerate() {
  if (process.env.MOCK !== '1' && (!APP_ID || !SECRET)) {
    throw new Error('Missing PCO_CLIENT_ID / PCO_SECRET environment variables');
  }
  console.log('Fetching upcoming events from Planning Center...');
  const { calCards, grpCards } = await fetchAll();
  console.log(`Calendar events: ${calCards.length}, Group events: ${grpCards.length}`);

  const calHtml = calCards && calCards.length
    ? `    <!-- Upcoming Events -->
    <h2 class="eventlist-section-heading">Upcoming Events</h2>
    <div class="eventlist eventlist--upcoming">
${calCards.map((c) => renderCard(c)).join('\n')}
    </div>`
    : `    <!-- Upcoming Events -->
    <h2 class="eventlist-section-heading">Upcoming Events</h2>
    <div class="eventlist eventlist--upcoming">
      <p class="eventlist-empty">No upcoming calendar events right now. Check back soon!</p>
    </div>`;

  const grpHtml = grpCards && grpCards.length
    ? `    <!-- Group Events -->
    <h2 class="eventlist-section-heading">Small Group &amp; Life Group Events</h2>
    <div class="eventlist eventlist--groups">
${grpCards.map((c) => renderCard(c)).join('\n')}
    </div>`
    : `    <!-- Group Events -->
    <h2 class="eventlist-section-heading">Small Group &amp; Life Group Events</h2>
    <div class="eventlist eventlist--groups">
      <p class="eventlist-empty">Join us on Sundays and we can help you find a <a href="discipleship">life group</a> in your area.</p>
    </div>`;

  const newRegion = `${calHtml}\n${grpHtml}`;

  const eventsFilePath = path.join(__dirname, '../events.html');
  let content = fs.readFileSync(eventsFilePath, 'utf8');

  const upMarker = '<!-- Upcoming Events -->';
  const pastMarker = '<!-- Past Events -->';
  let start = content.indexOf(upMarker);
  const end = content.indexOf(pastMarker);
  if (start < 0 || end < 0 || end < start) {
    throw new Error('Could not find Upcoming/Past Events markers in events.html');
  }

  content = content.slice(0, start) + newRegion + '\n' + content.slice(end);
  fs.writeFileSync(eventsFilePath, content, 'utf8');
  console.log('Successfully updated events.html with latest PCO events!');
}

regenerate().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
