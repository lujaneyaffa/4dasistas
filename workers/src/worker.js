/**
 * 4DASISTAS Tab Editor Cloudflare Worker
 * 
 * Secure admin panel with session-based authentication.
 * No passwords are ever embedded in served HTML or client-side JS.
 * 
 * Endpoints:
 *   GET  /editor           - Admin editor (requires session cookie)
 *   POST /login            - Authenticate with password
 *   GET  /logout           - Destroy session
 *   GET  /api/data/:key    - Fetch data by key (public read)
 *   POST /api/data/:key    - Update data by key (requires session)
 *
 *   -- Club Members Schedule (global identity — one username can belong to several clubs) --
 *   POST   /api/login                                       - Sign in with username+PIN (no club needed), returns { ...user, clubs:[clubId,...], token }
 *   POST   /api/signup                                     - Public self-signup from the Sign Up form: {name, username, pin (4 digits), clubId}. Creates the member,
 *                                                                adds them to that ONE club (their #1 pick), and returns the same shape as /api/login (incl. token) so
 *                                                                they're signed in immediately. Optional waitlist:[clubId,...] (their 2nd/3rd picks) is stored on the user
 *                                                                and returned by /api/login + /api/signup as waitlist (auto-hidden once they're added to that club). Limits: 10/hour per IP, 100/day total; clubId must be in SIGNUP_CLUB_IDS.
 *   GET    /api/clubs/:clubId/members                       - This club's roster (name, username, photo — no PINs)
 *   GET    /api/users/:id                                   - One member's public profile
 *   PUT    /api/users/:id                                   - Update own profile photo (Bearer session token required)
 *   (Public self-signup is disabled — only the admin panel creates members, see below)
 *   GET    /api/clubs/:clubId/events                        - This club's admin-created events
 *   GET    /api/clubs/:clubId/events/:eventId/responses     - Every member's availability for one event + aggregate counts
 *   PUT    /api/clubs/:clubId/events/:eventId/responses/:userId - Save own availability for one event (Bearer session token required)
 *   GET    /api/clubs/:clubId/ideas                         - Event-idea board: [{id,title,mapUrl,date,votes,voters:[names],by,voted,mine}] (public; identity headers optional)
 *   POST   /api/clubs/:clubId/ideas                         - Add an option ({title required, mapUrl = Google Maps link optional; club-cuisine also requires cuisine}). Acting identity = signed-in member (Bearer) OR a
 *                                                                guest with just a name (X-Guest-Id + X-Guest-Name headers, no password). Creator auto-votes; max 3 per person, 40 per club
 *   POST   /api/clubs/:clubId/ideas/:ideaId/vote            - Toggle your vote (member or guest)
 *   DELETE /api/clubs/:clubId/ideas/:ideaId                 - Remove an option you added
 *   PUT    /api/admin/club-ideas/:clubId/:ideaId            - Admin edits title / mapUrl / date (YYYY-MM-DD) / votes (sets the displayed total via an adjustment)
 *   DELETE /api/admin/club-ideas/:clubId/:ideaId            - Admin removes any option (session cookie)
 *   GET    /api/members                                     - Signed-in members only (Bearer token): every profile as {id, name, hasPhoto, clubs:[clubId]} (no usernames/PINs)
 *   GET    /api/members/:id                                 - Signed-in members only: one profile {id, name, photo, clubs}
 *
 *   -- Admin (session-cookie gated) --
 *   POST   /api/admin/login                                 - JSON password login for the in-site admin panel (sets the same session cookie as /login)
 *   POST   /api/admin/logout                                - JSON logout
 *   GET    /api/admin/session                                - { loggedIn }
 *   GET    /api/admin/club-members                          - All clubs' rosters (a person in several clubs appears under each)
 *   POST   /api/admin/club-members/:clubId                   - Add a member to this club — reuses an existing global username if it
 *                                                                already exists (so the same person can join another club), else
 *                                                                creates a new global identity (name, username, optional exact 4-digit pin)
 *   PUT    /api/admin/club-members/:clubId/:id                - Edit a member's name/username/pin (any subset) — edits the global identity
 *   PUT    /api/admin/users/:id/clubs                        - Set a member's full club list ({clubs:[clubId,...]}) — adds/removes as needed
 *   POST   /api/admin/club-members/:clubId/:id/reset-pin     - Issue a member a fresh random PIN
 *   DELETE /api/admin/club-members/:clubId/:id               - Remove a member from this club only (their identity/other memberships stay;
 *                                                                the global identity + username are only deleted once they're in zero clubs)
 *   GET    /api/admin/club-events/:clubId                    - This club's events (admin view)
 *   POST   /api/admin/club-events/:clubId                    - Create an event (title, desc, startDate, endDate, startHour, endHour)
 *   DELETE /api/admin/club-events/:clubId/:eventId            - Remove an event and its responses
 *
 *   -- In-site calendar event editor (session-cookie gated, commits straight to GitHub like Decap CMS) --
 *   POST   /api/admin/calendar-event                        - Create a new event ({ fields:{...} }) — derives a unique id/filename
 *                                                                from the title (mirrors Decap's slug: '{{title}}'), commits
 *                                                                data/calendar/:id.json as a new file
 *   GET    /api/admin/calendar-event/:id                     - Read one event's full source JSON from data/calendar/:id.json
 *   PUT    /api/admin/calendar-event/:id                     - Merge { fields:{...} } into that source file and commit to GitHub (main),
 *   DELETE /api/admin/calendar-event/:id                     - Delete that source JSON file from GitHub (main). The repo's rebuild
 *                                                              workflow then regenerates the aggregate data + calendar.ics without it.
 *                                                              Used by the "Needs details" review flow to drop a junk/duplicate event.
 *                                                                which triggers the existing regenerate-calendar.yml Action to rebuild
 *                                                                the aggregate data/*.json files and calendar.ics, then Cloudflare
 *                                                                auto-deploys — same pipeline Decap/DecapBridge already use.
 *   POST   /api/admin/resource                              - Create a new Resources/Small-Business listing, same pattern as above
 *                                                                but writing data/resources/:id.json
 *   GET    /api/admin/resource/:id                          - Read one listing's full source JSON
 *   PUT    /api/admin/resource/:id                          - Merge fields and commit
 *   GET    /api/admin/sitetext                              - Read data/sitetext.json (page copy, home-tile text, About page content)
 *   PUT    /api/admin/sitetext                               - Merge fields and commit
 *   GET    /api/clubs                                        - Public: the live club roster ({clubs:[...]}) - mirrored into KV on every admin write, source of
 *                                                                truth for the frontend, idea-board access, and the /clubs/:slug link-preview page below
 *   GET    /api/admin/clubs                                  - Read data/clubs.json ({items:[...]}, one file, unlike calendar/resources' per-entry files)
 *   POST   /api/admin/clubs                                  - Add a club ({fields:{title,desc,logo,signup,emoji,colour}}) - derives a unique "club-slug"
 *                                                                id + slug, appends, commits to GitHub, and mirrors the result into KV
 *   PUT    /api/admin/clubs/:id                               - Merge fields into that one club and commit. logo is only touched when the submitted
 *                                                                value is a genuinely new data: URL upload - an unchanged plain-path logo is left alone
 *   DELETE /api/admin/clubs/:id                               - Remove that club from the array and commit
 *
 * Required secrets (wrangler secret put <name>):
 *   ADMIN_PASSWORD    - admin login for /editor and the in-site Club Events / calendar-event admin panels
 *   GITHUB_TOKEN      - fine-grained GitHub PAT, Contents: Read and write, scoped to just this repo —
 *                       used only by the calendar-event editor above to commit edits
 *
 * Deploy:
 *   wrangler deploy
 */
import { financeApi, financeBackup } from "./finance.js";
import { regMail, rmTicket, rmBox, rmList, rmBtn, rmLink } from "./regmail.js";
import { cohostNotify, cohostApi, cohostAdmin, cohostDrop, cohostPage } from "./cohost.js";
import { remindersApi, remindersCron } from "./reminders.js";
import { potluckApi, potluckOn, potluckDrop, potluckForget, potluckMove } from "./potluck.js";
import { receiptRead, receiptSave, receiptMove, receiptDrop, receiptFiles, receiptResponse } from "./receipts.js";


const SESSION_TTL = 7 * 24 * 60 * 60; // 7 days in seconds
const MEMBER_SESSION_TTL = 180 * 24 * 60 * 60; // 180 days — club members stay signed in on their own device
const SUBSCRIBER_INDEX_KEY = "daily-list-subscribers";
const EVENT_FILES = ["sports", "gatherings", "dayactivities", "mosquegatherings", "trips"];

// ---- Club Members Schedule helpers ----
const CM_MAX_PHOTO_LEN = 300000; // ~225KB of raw bytes once base64-decoded
const CM_HALF_HOURS = Array.from({ length: 48 }, (_, i) => i); // 0..47, each = a 30-min slot in a day

const sha256Hex = async (input) => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, "0")).join("");
};

const randomPin = () => String(Math.floor(1000 + Math.random() * 9000));

const PHOTO_DATA_URL_RE = /^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/]+=*$/;

const sanitizePhoto = (photo) => {
  if (!photo) return null;
  if (typeof photo !== "string" || photo.length > CM_MAX_PHOTO_LEN || !PHOTO_DATA_URL_RE.test(photo)) return null;
  return photo;
};

// New accounts get an auto-generated "firstname.initial" username (see
// generateUniqueUsername below) - but this function is also used to validate
// a *login* attempt and an admin's manual edit, and both of those have to
// keep working for accounts created under this site's older username rules
// (free-text handles, then briefly phone numbers) - changing their structure
// retroactively would just lock people out. So this stays permissive: accept
// whatever shape a username already is, only normalize case/whitespace.
const sanitizeUsername = (input) => {
  const u = String(input || "").trim().toLowerCase();
  return /^[a-z0-9._-]{2,40}$/.test(u) ? u : null;
};
const usernameBaseFromName = (name) => {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return null;
  const first = parts[0].toLowerCase().replace(/[^a-z]/g, "");
  if (!first) return null;
  const lastWord = parts.length > 1 ? parts[parts.length - 1] : "";
  const initial = lastWord.replace(/[^a-zA-Z]/g, "").slice(0, 1).toLowerCase();
  return initial ? `${first}.${initial}` : null;
};
const generateUniqueUsername = async (env, name) => {
  const base = usernameBaseFromName(name);
  if (!base) return null;
  let candidate = base;
  for (let n = 2; await findUserIdByUsername(env, candidate); n++) candidate = `${base}${n}`;
  return candidate;
};

// ---- Club roster: ONE source of truth (data/clubs.json, committed via the admin editor below),
// mirrored into KV on every write so the rest of the site can check "is this a real club?" or look up
// a club's title/slug/colour instantly, without a slow GitHub fetch and without waiting for the site's
// static index.html/worker.js to redeploy. This replaces what used to be five separate hardcoded lists
// (FALL_SIGNUP_CLUBS/CLUB_SLUGS/clubColors in index.html, SIGNUP_CLUB_IDS/CLUB_META here) that nothing
// kept in sync — deleting a club used to only edit data/clubs.json, so it silently reappeared everywhere
// else (bit Lujane twice: club-adhd, then club-theater).
const CLUB_ROSTER_KV_KEY = "clubRoster";
const CLUBS_FILE_PATH_CONST = "data/clubs.json";
// Phone / WhatsApp number: stored only on the user record and only ever returned to the admin.
const sanitizePhone = (v) => {
  const t = String(v || "").replace(/[^\d+()\-.\s]/g, "").replace(/\s+/g, " ").trim().slice(0, 25);
  const digits = t.replace(/\D/g, "");
  return digits.length >= 7 && digits.length <= 15 ? t : "";
};
const sanitizeColour = (input) => {
  const c = String(input || "").trim();
  return /^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(c) ? c : "";
};
// A club committed to data/clubs.json (by the admin editor, Decap CMS or a developer) shows up in the live roster on its own:
// every ~10 minutes the Worker reads the published file and adds any club the KV roster doesn't have yet (never removes or edits one).
// Read one of the site's own published files (e.g. /data/clubs.json). The Worker can NOT fetch its own public address (that times out, HTTP 522),
// so it reads the static-assets binding, and falls back to the public GitHub copy of the same file.
const fetchSiteFile = async (env, path) => {
  try { if (env.ASSETS) { const r = await env.ASSETS.fetch(new Request("https://assets.local" + path)); if (r.ok) return r; } } catch {}
  return fetch(`https://raw.githubusercontent.com/${GITHUB_OWNER}/${GITHUB_REPO}/main${path}`, { cf: { cacheTtl: 120 } });
};
let _fileClubs = null, _fileClubsAt = 0, _rosterPutAt = 0, _fileClubsStatus = "not tried yet";
const WORKER_BUILD = "2026-10-07-d";
const loadFileClubs = async (env) => {
  if (_fileClubs && Date.now() - _fileClubsAt < 600000) return _fileClubs;
  if (!_fileClubs && Date.now() - _fileClubsAt < 30000) return []; // a failed fetch retries after 30s
  _fileClubsAt = Date.now();
  try {
    const res = await fetchSiteFile(env, "/data/clubs.json");
    if (!res.ok) { _fileClubsStatus = `fetch failed: HTTP ${res.status}`; console.warn("club file fetch failed", res.status); return _fileClubs || []; }
    const items = (await res.json()).items;
    if (Array.isArray(items)) { _fileClubs = items.filter((c) => c && c.id && c.title); _fileClubsStatus = `ok (${_fileClubs.length} clubs in the file)`; }
    else _fileClubsStatus = "file had no items array";
  } catch (e) { _fileClubsStatus = `fetch error: ${String(e).slice(0, 120)}`; console.warn("club file fetch error", String(e)); }
  return _fileClubs || [];
};
// Deleted clubs are remembered ("tombstones") so the file sync can NEVER bring one back — before this, deleting a club re-created it a few
// minutes later because a cached copy of clubs.json still listed it (bit Lujane with M&M). DELETED_CLUB_SEED covers clubs deleted before tombstones existed.
const DELETED_CLUBS_KV_KEY = "deletedClubs";
const DELETED_CLUB_SEED = ["club-mm"];
const readDeletedClubs = async (env) => {
  let arr = [];
  try { const raw = await env.SITE_DATA.get(DELETED_CLUBS_KV_KEY); if (raw) { const a = JSON.parse(raw); if (Array.isArray(a)) arr = a; } } catch {}
  return new Set(DELETED_CLUB_SEED.concat(arr).filter((x) => typeof x === "string"));
};
const setClubDeleted = async (env, id, deleted) => {
  let arr = [];
  try { const raw = await env.SITE_DATA.get(DELETED_CLUBS_KV_KEY); if (raw) { const a = JSON.parse(raw); if (Array.isArray(a)) arr = a; } } catch {}
  arr = arr.filter((x) => x !== id);
  if (deleted) arr.push(id);
  await env.SITE_DATA.put(DELETED_CLUBS_KV_KEY, JSON.stringify(arr));
  _fileClubs = null; _fileClubsAt = 0; // forget the cached copy of clubs.json
};
// The merged result is returned (and cached in memory) even if saving it to KV fails, so a new club always shows up.
const syncRosterFromFile = async (env, roster) => {
  const file = await loadFileClubs(env);
  const have = new Set(roster.map((c) => c.id));
  let missing = file.filter((c) => !have.has(c.id));
  const hasDeleted = roster.some((c) => DELETED_CLUB_SEED.includes(c.id));
  if (!missing.length && !hasDeleted) return roster;
  const gone = await readDeletedClubs(env);
  missing = missing.filter((c) => !gone.has(c.id));
  const kept = roster.filter((c) => !gone.has(c.id));
  if (!missing.length && kept.length === roster.length) return roster;
  const merged = kept.concat(missing);
  if (kept.length !== roster.length || Date.now() - _rosterPutAt > 600000) { _rosterPutAt = Date.now(); try { await env.SITE_DATA.put(CLUB_ROSTER_KV_KEY, JSON.stringify(merged)); } catch (e) { _fileClubsStatus += `; saving to KV failed: ${String(e).slice(0, 80)}`; console.warn("roster save failed", String(e)); } }
  return merged;
};
const readClubRoster = async (env) => {
  const raw = await env.SITE_DATA.get(CLUB_ROSTER_KV_KEY);
  if (raw) { try { const arr = JSON.parse(raw); if (Array.isArray(arr)) return await syncRosterFromFile(env, arr); } catch {} }
  // First run since this feature shipped, or KV got cleared: seed from the committed file.
  const file = await githubGetFile(env, CLUBS_FILE_PATH_CONST).catch(() => null);
  const clubs = file && Array.isArray(file.content?.items) ? file.content.items : [];
  if (clubs.length) await env.SITE_DATA.put(CLUB_ROSTER_KV_KEY, JSON.stringify(clubs)).catch(() => {});
  return clubs;
};
const writeClubRoster = async (env, roster) => env.SITE_DATA.put(CLUB_ROSTER_KV_KEY, JSON.stringify(roster));
// A club can have a member limit (club.memberLimit, 0/empty = none). Returns "" if there's room, else a message.
const clubFullMsg = async (env, clubId, extra = 1) => { const c = (await readClubRoster(env)).find((x) => x.id === clubId); const lim = c ? Number(c.memberLimit) || 0 : 0; if (!lim) return ""; const n = (await readClubMemberIds(env, clubId)).length; return n + extra > lim ? `${c.title} is full (${n} of ${lim} members). Raise the limit or remove someone first.` : ""; };
const isKnownClubId = async (env, clubId) => (await readClubRoster(env)).some((c) => c.id === clubId);
const SIGNUP_MAX_PER_IP_PER_HOUR = 10;
const SIGNUP_MAX_PER_DAY = 100;
const LOGIN_MAX_ATTEMPTS_PER_IP_PER_HOUR = 20;
const LOGIN_MAX_ATTEMPTS_PER_USERNAME_PER_HOUR = 10;

// ---- Global member identity: one person, one username, can belong to several clubs ----
const userKey = (userId) => `user:${userId}`;

// ---- D1 (SQLite): profiles + availability live here once a D1 database is attached (binding `DB`) AND the one-time migration has run
// (admin page → Team → "Move to D1"). D1's free plan allows 5M reads / 100k writes per day and has no list limit, unlike KV (1k lists/writes).
// Until then — or if no database is attached — everything keeps working on KV exactly as before.
let _d1Ready = null, _d1Mode = { at: 0, on: false };
const d1Ensure = async (env) => {
  if (!env.DB) return false;
  if (!_d1Ready) _d1Ready = env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, name TEXT, username TEXT, data TEXT NOT NULL)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS ideaavail (person_id TEXT PRIMARY KEY, data TEXT NOT NULL)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)"),
  ]).catch((e) => { _d1Ready = null; throw e; });
  await _d1Ready;
  return true;
};
const d1On = async (env) => {
  if (!env.DB) return false;
  if (_d1Mode.on) return true;
  if (Date.now() - _d1Mode.at < 20000) return false;
  try { await d1Ensure(env); const r = await env.DB.prepare("SELECT v FROM meta WHERE k = 'migrated'").first(); _d1Mode = { at: Date.now(), on: !!(r && r.v === "1") }; }
  catch { _d1Mode = { at: Date.now(), on: false }; }
  return _d1Mode.on;
};
const readUser = async (env, userId) => {
  if (await d1On(env)) { const r = await env.DB.prepare("SELECT data FROM users WHERE id = ?").bind(userId).first(); return r ? JSON.parse(r.data) : null; }
  const raw = await env.SITE_DATA.get(userKey(userId));
  return raw ? JSON.parse(raw) : null;
};

// ---- ID indexes. Cloudflare's free plan allows only 1,000 KV *list* calls a day; once that's used up every list fails and whole pages
// (the availability grid, the admin profile list) go dark. So hot paths read ONE index doc with a plain GET instead of listing.
// An index is built from a list exactly once (the first time it's missing) and then kept up to date as people are created/deleted.
const USER_INDEX_KEY = "idx:users";
const IA_INDEX_KEY = "idx:ideaavail";
const readIndex = async (env, key) => { try { const a = JSON.parse((await env.SITE_DATA.get(key)) || "null"); return Array.isArray(a) ? a : null; } catch { return null; } };
const addToIndex = async (env, key, id) => { const ids = await readIndex(env, key); if (!ids || ids.includes(id)) return; ids.push(id); await env.SITE_DATA.put(key, JSON.stringify(ids)); };
const removeFromIndex = async (env, key, id) => { const ids = await readIndex(env, key); if (!ids || !ids.includes(id)) return; await env.SITE_DATA.put(key, JSON.stringify(ids.filter((x) => x !== id))); };
// If a list is impossible right now (quota used up), fall back to everyone who is in a club — read with plain GETs only.
const idsFromClubMembers = async (env) => { const s = new Set(); for (const c of await clubIdList(env)) for (const id of await readClubMemberIds(env, c)) s.add(id); return [...s]; };
const allUserIds = async (env) => {
  let ids = await readIndex(env, USER_INDEX_KEY);
  if (ids) return ids;
  try {
    ids = []; let cursor;
    do { const page = await env.SITE_DATA.list({ prefix: "user:", cursor }); for (const k of page.keys) ids.push(k.name.slice(5)); cursor = page.list_complete ? undefined : page.cursor; } while (cursor);
    await env.SITE_DATA.put(USER_INDEX_KEY, JSON.stringify(ids)).catch(() => {});
    return ids;
  } catch (e) { return await idsFromClubMembers(env); } // not saved: the real index is built the next time a list works
};
// Every profile (full records). D1: one query. KV: ids from the index, then one GET each.
const listAllUsers = async (env) => {
  if (await d1On(env)) return ((await env.DB.prepare("SELECT data FROM users").all()).results || []).map((r) => JSON.parse(r.data));
  const out = [];
  for (const id of await allUserIds(env)) { const u = await readUser(env, id); if (u) out.push(u); }
  return out;
};
const readIaDoc = async (env, personId) => {
  if (await d1On(env)) { const r = await env.DB.prepare("SELECT data FROM ideaavail WHERE person_id = ?").bind(personId).first(); return r ? r.data : null; }
  return env.SITE_DATA.get(ideaAvailKey(personId));
};
const writeIaDoc = async (env, personId, rawJson) => {
  if (await d1On(env)) { await env.DB.prepare("INSERT OR REPLACE INTO ideaavail (person_id, data) VALUES (?, ?)").bind(personId, rawJson).run(); return; }
  await env.SITE_DATA.put(ideaAvailKey(personId), rawJson);
  await addToIndex(env, IA_INDEX_KEY, personId).catch(() => {});
};
const deleteIaDoc = async (env, personId) => {
  if (await d1On(env)) { await env.DB.prepare("DELETE FROM ideaavail WHERE person_id = ?").bind(personId).run(); return; }
  await env.SITE_DATA.delete(ideaAvailKey(personId));
};
const _userIdxSeen = new Set();
// Last-known-good copies, used only if a live read fails (e.g. a Cloudflare quota is hit) so pages degrade instead of going blank.
const readSnapshot = async (env, key) => { try { return JSON.parse((await env.SITE_DATA.get(key)) || "null"); } catch { return null; } };
const _snapAt = {};
const saveSnapshot = async (env, key, data) => { if (Date.now() - (_snapAt[key] || 0) < 600000) return; _snapAt[key] = Date.now(); try { await env.SITE_DATA.put(key, JSON.stringify({ at: Date.now(), data })); } catch {} };

const writeUser = async (env, user) => {
  { const d = bmDigits(user.phone); if (d.length >= 7 && user.phoneIdx !== d) { await phoneIndexAdd(env, d, user.id); user.phoneIdx = d; } }
  if (await d1On(env)) { await env.DB.prepare("INSERT OR REPLACE INTO users (id, name, username, data) VALUES (?, ?, ?, ?)").bind(user.id, user.name || "", user.username || "", JSON.stringify(user)).run(); return; }
  await env.SITE_DATA.put(userKey(user.id), JSON.stringify(user), { metadata: { name: user.name, hasPhoto: !!user.photo } });
  if (!_userIdxSeen.has(user.id)) { _userIdxSeen.add(user.id); try { await addToIndex(env, USER_INDEX_KEY, user.id); } catch {} }
};

const deleteUser = async (env, userId) => {
  if (await d1On(env)) { await env.DB.prepare("DELETE FROM users WHERE id = ?").bind(userId).run(); await potluckForget(env, userId).catch((e) => console.error("potluck clean-up", String(e))); return; }
  await env.SITE_DATA.delete(userKey(userId));
  _userIdxSeen.delete(userId);
  try { await removeFromIndex(env, USER_INDEX_KEY, userId); } catch {}
};

const visibleWaitlist = (user, clubs) => (Array.isArray(user.waitlist) ? user.waitlist : []).filter((id) => !clubs.includes(id));
const PHOTO_MUST_SINCE = Date.parse("2026-12-28T05:00:00Z"); // accounts made from this day on need a picture or an emoji; older ones are asked, and can say later
const publicUser = (u) => ({ id: u.id, name: u.name, username: u.username, photo: u.photo || null, mustChangePin: !!u.mustChangePin, verified: !!u.verified });

// ---- Club membership: each club just holds a list of member userIds ----
const clubMembersKey = (clubId) => `clubmembers:${clubId}`;

const readClubLeaders = async (env) => { try { const o = JSON.parse((await env.SITE_DATA.get("clubleaders")) || "{}"); return o && typeof o === "object" ? o : {}; } catch { return {}; } };
const readClubMemberIds = async (env, clubId) => {
  const raw = await env.SITE_DATA.get(clubMembersKey(clubId));
  return raw ? JSON.parse(raw) : [];
};

const writeClubMemberIds = async (env, clubId, ids) => {
  const before = clubId === "club-badminton" && env.DB ? new Set(await readClubMemberIds(env, clubId)) : null;
  await env.SITE_DATA.put(clubMembersKey(clubId), JSON.stringify(ids));
  if (before) { // someone new in Mint club shows up on the badminton player list / kiosk right away
    for (const id of ids.filter((x) => !before.has(x)).slice(0, 10)) { try { const u = await readUser(env, id); if (u && (await bmEnsure(env))) await bmPlayerFor(env, u); } catch (e) { console.log("mint player", e && e.message); } }
  }
};

const resolveClubMembers = async (env, clubId) => {
  const ids = await readClubMemberIds(env, clubId);
  const users = await Promise.all(ids.map(id => readUser(env, id)));
  return users.filter(Boolean);
};

// KV *list* calls are the scarcest free-tier resource (1,000/day), so hot paths use direct gets over the club roster instead of listing keys.
const clubIdList = async (env) => {
  try { const r = await readClubRoster(env); const ids = r.map((c) => c.id).filter(Boolean); if (ids.length) return ids; } catch {}
  return (await env.SITE_DATA.list({ prefix: "clubmembers:" })).keys.map((k) => k.name.slice("clubmembers:".length));
};
const allClubIdsContaining = async (env, userId) => {
  const out = [];
  for (const clubId of await clubIdList(env)) if ((await readClubMemberIds(env, clubId)).includes(userId)) out.push(clubId);
  return out;
};

// ---- Club join requests: nobody is added to a club just by asking - an admin approves. One KV key per
// (club, person) so two people requesting at the same moment can't overwrite each other's request. ----
const joinReqKey = (clubId, userId) => `joinreq:${clubId}:${userId}`;
const listJoinRequests = async (env) => {
  const list = await env.SITE_DATA.list({ prefix: "joinreq:" });
  const out = [];
  for (const k of list.keys) {
    const [, clubId, userId] = k.name.split(":");
    let at = 0, why = "", commit = false;
    try { const j = JSON.parse((await env.SITE_DATA.get(k.name)) || "{}"); at = j.at || 0; why = j.why || ""; commit = j.commit === true; } catch {}
    out.push({ clubId, userId, at, why, commit });
  }
  return out;
};
const pendingClubIdsFor = async (env, userId) => {
  const out = [];
  for (const clubId of await clubIdList(env)) if (await env.SITE_DATA.get(joinReqKey(clubId, userId))) out.push(clubId);
  return out;
};
const JOIN_REQUESTS_MAX_PENDING_PER_PERSON = 40; // effectively no limit — a person can ask to join as many clubs as they like
// Emails the admin each time someone asks to join a club. Needs the ADMIN_NOTIFY_EMAIL secret; if it isn't
// set (or Resend isn't), the request is still saved and shows up in the admin panel - it just can't email.
const EVENT_SUGGESTION_MAX_PENDING = 300;
const EVENT_AUDIENCES = ["All Welcome", "Women Only", "Muslim Women", "Muslim Youth", "Muslim Family"];
const EVENT_GENRES = ["sports", "activities", "functions", "trips", "knowledge", "other"];
// genre -> the Calendar tab it most likely belongs under (the review page preselects this; she can change it)
const GENRE_TO_SECTION = { sports: "sports", activities: "activities", functions: "functions", trips: "trips", knowledge: "mosqueprograms", other: "functions" };
const EVENT_SUGGESTION_MAX_PER_IP_PER_HOUR = 5;
// ---- Signed review links: the notification email links to a review page where Lujane can edit, accept or deny
// without logging in. The link carries an HMAC of (kind, id) keyed off the admin password, so it can't be guessed
// or reused for another submission. The page itself only ever acts on an explicit button press (never on a GET),
// so email link-scanners that pre-open links can't accept/deny anything.
const hmacHex = async (secret, message) => {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
};
// Past submissions: when one is accepted / rejected it is kept (90 days) with the outcome, so the admin can look back.
const sugArchive = async (env, kind, raw, outcome, reason) => { try { const x = typeof raw === "string" ? JSON.parse(raw) : raw; if (!x || !x.id) return; await env.SITE_DATA.put(`sughist:${kind}:${x.id}`, JSON.stringify({ ...x, kind, outcome, ...(reason ? { reason } : {}), decidedAt: Date.now() }), { expirationTtl: 90 * 86400 }); } catch {} };
const reviewSig = (env, kind, id) => hmacHex(`review-link:${env.ADMIN_PASSWORD || ""}`, `${kind}:${id}`);
const sameSig = (a, b) => { a = String(a || ""); b = String(b || ""); if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
const reviewUrlFor = async (env, kind, id, action) => `${env.SITE_ORIGIN || "https://4dasistas.ca"}/review/${kind}/${encodeURIComponent(id)}?sig=${await reviewSig(env, kind, id)}${action ? `&a=${action}` : ""}`;
// Every email goes through here. With env.__capture (the admin's email preview) nothing is sent — the message is just collected.
const postResend = (env, payload) => env.__capture
  ? (env.__capture.push(payload), Promise.resolve(new Response("{}", { status: 200 })))
  : fetch("https://api.resend.com/emails", { method: "POST", headers: { "Authorization": `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" }, body: JSON.stringify(payload) });
// Up to 100 personal emails in one call (one person never sees the others).
const postResendMany = (env, list) => fetch("https://api.resend.com/emails/batch", { method: "POST", headers: { "Authorization": `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" }, body: JSON.stringify(list) });
// ---- Email theme: the same look as the website (cream page, rose header, brown outlines, rounded pills).
const emailBtn = (href, label, bg = "#ce8491", color = "#fff") => `<a href="${escapeHtml(href)}" style="display:inline-block;margin:4px 6px 4px 0;padding:12px 20px;border-radius:999px;background:${bg};color:${color};border:2px solid #76220b;font-weight:700;text-decoration:none;font-size:15px;font-family:Arial,Helvetica,sans-serif">${label}</a>`;
const emailRow = (label, value) => `<tr><td width="34%" style="padding:7px 12px 7px 0;color:#776867;font-size:12px;text-transform:uppercase;letter-spacing:.6px;vertical-align:top;word-break:break-word">${label}</td><td style="padding:7px 0;vertical-align:top;color:#373d3b;word-break:break-word;overflow-wrap:anywhere"><strong>${value}</strong></td></tr>`;
// A long answer to a long question: label on top, answer underneath (wraps cleanly on a phone, line breaks kept).
const emailAnswer = (label, value) => `<tr><td style="padding:10px 0;border-top:1px solid #f2d8d7;vertical-align:top"><div style="font-size:12px;line-height:1.4;color:#776867;word-break:break-word;overflow-wrap:anywhere">${String(label).replace(/\n/g, "<br>")}</div><div style="margin-top:3px;font-size:15px;line-height:1.5;color:#373d3b;font-weight:700;word-break:break-word;overflow-wrap:anywhere">${String(value).replace(/\n/g, "<br>") || "—"}</div></td></tr>`;
const emailTable = (rows) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:15px;table-layout:fixed;width:100%">${rows}</table>`;
const emailChip = (text) => `<span style="display:inline-block;padding:3px 12px;border-radius:999px;background:#f2d8d7;color:#76220b;border:1.5px solid #ce8491;font-size:13px;font-weight:700">${text}</span>`;
const emailNote = (html) => `<div style="margin:12px 0;padding:12px 14px;border-radius:14px;background:#fef7f4;border:2px solid #f2d8d7;color:#76220b;font-size:14px">${html}</div>`;
const emailShell = (env, { title, emoji = "✨", preheader = "", body = "", footer = "" }) => {
  const origin = env.SITE_ORIGIN || "https://4dasistas.ca";
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="x-apple-disable-message-reformatting"></head><body style="margin:0;padding:0;background:#fef7f4;-webkit-text-size-adjust:100%">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${escapeHtml(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#fef7f4"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px">
<tr><td style="background:#ce8491;border:2px solid #76220b;border-radius:20px 20px 0 0;padding:20px 22px;text-align:center"><a href="${origin}" style="text-decoration:none"><span style="font-family:Georgia,'Times New Roman',serif;font-size:30px;letter-spacing:4px;font-weight:700;color:#ffffff">4DASISTAS</span></a><div style="font-family:Arial,Helvetica,sans-serif;font-size:11px;color:#fde9ea;letter-spacing:1.6px;margin-top:3px">CLUBS · EVENTS · SQUADS · GTA</div></td></tr>
<tr><td style="background:#ffffff;border:2px solid #76220b;border-top:0;border-radius:0 0 20px 20px;padding:24px 22px;font-family:Arial,Helvetica,sans-serif;color:#373d3b;font-size:15px;line-height:1.55">
<div style="font-size:28px;line-height:1">${emoji}</div>
<h2 style="margin:6px 0 12px;font-size:22px;line-height:1.25;color:#76220b">${title}</h2>
${body}
${footer ? `<div style="margin-top:18px;padding-top:14px;border-top:2px dashed #f2d8d7;font-size:12px;color:#776867">${footer}</div>` : ""}
</td></tr>
<tr><td align="center" style="padding:14px 8px;font-family:Arial,Helvetica,sans-serif;font-size:11px;color:#9a8c8a">Sent with 💗 from <a href="${origin}" style="color:#9a8c8a">4dasistas.ca</a></td></tr>
</table></td></tr></table></body></html>`;
};
// What someone put on the sign-up form (clubs they ranked, comments, whether they'd lead). Shown to the admin on their profile.
// How many clubs a new member starts with (Admin → Sign ups; 2 unless changed). Every other pick is saved for later.
const clubStartLimit = async (env) => { try { const r = await fetchSiteFile(env, "/data/sitetext.json"), d = await r.json(), n = parseInt((d.fields || d).signupStartClubs, 10); return n >= 1 && n <= 6 ? n : 2; } catch { return 2; } };
const sanitizeSignupForm = (f, source) => {
  if (!f || typeof f !== "object") return null;
  const clean = (v, n) => String(v == null ? "" : v).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, " ").trim().slice(0, n);
  const ranked = (Array.isArray(f.ranked) ? f.ranked : []).map((x) => clean(x, 40)).filter(Boolean).slice(0, 30);
  const form = { ranked, other: clean(f.other, 60), why: clean(f.why, 1500), lead: clean(f.lead, 30), ...(f.chitchat ? { chitchat: true } : {}), at: Number(f.at) > 0 ? Number(f.at) : Date.now(), source: source || "site" };
  return (ranked.length || form.why || form.other) ? form : null;
};
// ---- BACKUPS: the WHOLE project, in one email.
//  1) a JSON data file with everything that lives in Cloudflare and can't be rebuilt from GitHub: profiles (incl. PIN hashes), availability, club + squad
//     membership, join/squad requests, event + resource submissions, club admins, idea boards (votes), club events + responses, push subscriptions,
//     newsletter subscribers and every setting;
//  2) the site's code + data files (index.html, the Worker, data/*.json, assets...) as a zip of the public GitHub repo, attached by link.
// Emailed once a day by the cron (de-duplicated — see claimBackupSlot) and on demand from the admin page. Private data: keep the email private.
const buildBackup = async (env) => {
  const warnings = [];
  const safe = async (label, fn, fallback) => { try { return await fn(); } catch (e) { warnings.push(`${label}: ${String(e && e.message || e).slice(0, 120)}`); return fallback; } };
  const users = await listAllUsers(env);
  const availability = {};
  await safe("availability", async () => {
    if (await d1On(env)) { for (const r of ((await env.DB.prepare("SELECT person_id, data FROM ideaavail").all()).results || [])) availability[r.person_id] = r.data; }
    else { for (const pid of [...users.map((u) => `m:${u.id}`), "admin"]) { const raw = await env.SITE_DATA.get(ideaAvailKey(pid)); if (raw) availability[pid] = raw; } }
  });
  const clubIds = await clubIdList(env);
  const clubMembers = {}, ideas = {}, clubEvents = {}, clubEventResponses = {};
  for (const c of clubIds) {
    clubMembers[c] = await safe(`members ${c}`, () => readClubMemberIds(env, c), []);
    ideas[c] = await safe(`ideas ${c}`, () => env.SITE_DATA.get(clubIdeasKey(c)), null);
    const evRaw = await safe(`events ${c}`, () => env.SITE_DATA.get(clubEventsKey(c)), null);
    if (evRaw) { clubEvents[c] = evRaw; try { for (const ev of JSON.parse(evRaw)) { const r = await env.SITE_DATA.get(clubEventResponsesKey(c, ev.id)); if (r) clubEventResponses[`${c}:${ev.id}`] = r; } } catch {} }
  }
  const calForms = {};
  await safe("club calendar forms", async () => { for (const e of await readClubCal(env)) if (e.form) { const r = await docGet(env, calFormKey(e.id)); if (r) calForms[e.id] = r; } });
  const squads = {};
  for (const sid of Object.keys(SQUAD_TITLES)) squads[sid] = { members: await safe(`squad ${sid}`, () => readSquadMemberIds(env, sid), []), link: (await safe(`squadlink ${sid}`, () => env.SITE_DATA.get(squadLinkKey(sid)), "")) || "" };
  const steps = { daily: [], pledges: [] }; // steps challenge (D1): last 120 days of daily totals + every pledge
  await safe("steps", async () => { if (await stepsEnsure(env)) { const cut = new Date(Date.now() - 120 * 86400000).toISOString().slice(0, 10); steps.daily = (await env.DB.prepare("SELECT user_id, day, steps, source FROM steps_daily WHERE day >= ? ORDER BY day").bind(cut).all()).results || []; steps.pledges = (await env.DB.prepare("SELECT id, round_id, name, user_id, per1000, cap, at FROM step_pledges").all()).results || []; } });
  const dump = async (prefix) => { const out = {}; for (const k of (await env.SITE_DATA.list({ prefix })).keys) { const v = await env.SITE_DATA.get(k.name); if (v) out[k.name] = v; } return out; };
  const joinRequests = await safe("join requests", () => dump("joinreq:"), {});
  const squadRequests = await safe("squad requests", () => dump("squadreq:"), {});
  const eventSubmissions = await safe("event submissions", () => dump("eventsug:"), {});
  const resourceSubmissions = await safe("resource submissions", () => dump("ressug:"), {});
  const clubAdmins = await safe("club admins", () => dump("clublead:"), {});
  const pushSubscriptions = {};
  for (const u of users) { const raw = await safe(`push ${u.id}`, () => env.SITE_DATA.get(pushKey(u.id)), null); if (raw) pushSubscriptions[u.id] = raw; }
  const settings = {};
  for (const k of ["clubRoster", "clubcal", "labels", "evsubform", "availperiod", "availperiods", "availperiodsHidden", "watemplates", "steprounds", SUBSCRIBER_INDEX_KEY]) settings[k] = await safe(`setting ${k}`, () => env.SITE_DATA.get(k), null);
  const counts = { users: users.length, availability: Object.keys(availability).length, clubs: clubIds.length, joinRequests: Object.keys(joinRequests).length, squadRequests: Object.keys(squadRequests).length, eventSubmissions: Object.keys(eventSubmissions).length, resourceSubmissions: Object.keys(resourceSubmissions).length, clubAdmins: Object.keys(clubAdmins).length };
  const finance = await safe("finance", () => (env.DB ? financeBackup(env) : null), null);
  return { version: 2, finance, at: new Date().toISOString(), storage: (await d1On(env)) ? "d1" : "kv", counts, warnings, users, availability, clubMembers, ideas, clubEvents, clubEventResponses, calForms, squads, steps, joinRequests, squadRequests, eventSubmissions, resourceSubmissions, clubAdmins, pushSubscriptions, settings };
};
// The daily cron fired twice a few seconds apart (two near-identical emails). Whoever claims today's slot first sends; the other stops.
// D1 gives an atomic "first one wins" (INSERT OR IGNORE); without D1 it falls back to a best-effort KV marker.
const claimBackupSlot = async (env, prefix) => {
  const key = `${prefix || "backup"}:${new Date().toISOString().slice(0, 10)}`; // one claim per day per job — the cron can fire more than once
  try {
    if (env.DB) { await d1Ensure(env); const r = await env.DB.prepare("INSERT OR IGNORE INTO meta (k, v) VALUES (?, ?)").bind(key, String(Date.now())).run(); return !!(r.meta && r.meta.changes > 0); }
  } catch {}
  if (await env.SITE_DATA.get(key)) return false;
  await env.SITE_DATA.put(key, String(Date.now()), { expirationTtl: 172800 }).catch(() => {});
  return true;
};
const sendBackupEmail = async (env, label) => {
  if (!env.RESEND_API_KEY || !env.ADMIN_NOTIFY_EMAIL) return { ok: false, error: "Email isn't set up" };
  const b = await buildBackup(env);
  const json = JSON.stringify(b);
  const bytes = new TextEncoder().encode(json); let bin = ""; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const day = b.at.slice(0, 10), c = b.counts;
  const send = (withCode) => postResend(env, {
    from: env.FROM_EMAIL || "4DASISTAS <updates@4dasistas.ca>", to: [env.ADMIN_NOTIFY_EMAIL], subject: `4DASISTAS full backup ${day} (${c.users} profiles)`,
      html: emailShell(env, { emoji: "🛟", title: label || "Daily backup", preheader: `${c.users} profiles · ${c.clubs} clubs · everything saved`,
        body: `<p style="margin:0 0 10px"><strong>Everything for the project, as of ${escapeHtml(b.at.slice(0, 16).replace("T", " "))} UTC.</strong></p>
          <div style="margin:0 0 10px;padding:12px 14px;border-radius:14px;background:#fef7f4;border:2px solid #f2d8d7"><div style="font-weight:700;color:#76220b">📄 ${escapeHtml(`4dasistas-data-${day}.json`)}</div><div style="font-size:13px;color:#555;margin-top:2px">${c.users} profiles (with PIN hashes), ${c.availability} availability records, ${c.clubs} clubs and members, idea boards &amp; votes, club events, squads, ${c.joinRequests} join + ${c.squadRequests} squad requests, ${c.eventSubmissions} event + ${c.resourceSubmissions} resource submissions, ${c.clubAdmins} club admins, push subscriptions, newsletter list and all settings.</div></div>
          <div style="margin:0 0 10px;padding:12px 14px;border-radius:14px;background:#fef7f4;border:2px solid #f2d8d7"><div style="font-weight:700;color:#76220b">🗜️ ${withCode ? escapeHtml(`4dasistas-site-${day}.zip`) : "Website zip not attached"}</div><div style="font-size:13px;color:#555;margin-top:2px">${withCode ? "The whole website — pages, the Worker code, calendar / resource / club data and images, straight from GitHub." : "It couldn't be attached this time — the code is always safe on GitHub (github.com/lujaneyaffa/4dasistas)."}</div></div>
          ${b.warnings.length ? `<p style="color:#b3261e;font-size:13px">Some parts could not be read: ${escapeHtml(b.warnings.join("; "))}</p>` : ""}`,
        footer: "🔒 <strong>Keep this email private</strong> — it contains names, phone numbers and PIN hashes. If anything is ever lost, send these files to Claude and everything can be restored." }),
      attachments: [{ filename: `4dasistas-data-${day}.json`, content: btoa(bin) }].concat(withCode ? [{ filename: `4dasistas-site-${day}.zip`, path: `https://codeload.github.com/${GITHUB_OWNER}/${GITHUB_REPO}/zip/refs/heads/main` }] : []),
  });
  let r = await send(true);
  if (!r.ok) r = await send(false); // never lose the data backup just because the code zip couldn't be fetched
  return r.ok ? { ok: true, users: c.users } : { ok: false, error: `Email failed (${r.status})` };
};
const digestEmailHtml = (env, dateString, events, unsubscribeUrl, manageUrl) => {
  const origin = env.SITE_ORIGIN || "https://4dasistas.ca";
  const list = events.map((item) => `<div style="margin:0 0 10px;padding:12px 14px;border-radius:14px;background:#fef7f4;border:2px solid #f2d8d7"><div style="font-weight:700;color:#76220b;font-size:16px">${escapeHtml(item.title)}</div><div style="font-size:13px;color:#555;margin-top:2px">🕒 ${escapeHtml(item.date || "Today")} &nbsp;·&nbsp; 📍 ${escapeHtml(item.location || "Location TBA")}</div></div>`).join("");
  return emailShell(env, { emoji: "☀️", title: "What's on today", preheader: `${events.length} thing${events.length === 1 ? "" : "s"} happening today`, body: `<p style="margin:0 0 14px;color:#776867">${escapeHtml(dateString)}</p>${list}<p style="margin:16px 0 4px">${emailBtn(origin + "/", "See the full calendar →")}${manageUrl ? emailBtn(manageUrl, "⚙️ Manage subscription", "#fff", "#76220b") : ""}</p>`, footer: `You're receiving this because you subscribed to the 4DASISTAS daily list. <a href="${manageUrl || unsubscribeUrl}" style="color:#776867">Manage</a> · <a href="${unsubscribeUrl}" style="color:#776867">Unsubscribe</a>` });
};
const sendAdminEmail = (env, ctx, subject, html, files) => {
  if (!env.RESEND_API_KEY || !env.ADMIN_NOTIFY_EMAIL) return;
  ctx.waitUntil(Promise.resolve(files || []).then((att) => postResend(env, { from: env.FROM_EMAIL || "4DASISTAS <updates@4dasistas.ca>", to: [env.ADMIN_NOTIFY_EMAIL], subject, html, ...(att.length ? { attachments: att } : {}) }))
    .then(async (r) => { if (!r.ok) console.error("Resend rejected admin notification", r.status, (await r.text()).slice(0, 300)); }).catch((e) => console.error("Resend request failed", String(e))));
};
// ONE email per person: event sign-ups wait a few minutes in a queue, then everything that person did goes out together.
const adminQEnsure = async (env) => { try { await env.DB.prepare("CREATE TABLE IF NOT EXISTS admin_mail_q (id INTEGER PRIMARY KEY AUTOINCREMENT, person TEXT, name TEXT, label TEXT, part TEXT, at INTEGER)").run(); return true; } catch { return false; } };
const adminNoteMail = (env, name, parts) => {
  const first = parts[0].part;
  if (parts.length === 1) return { subject: parts[0].subject, html: emailShell(env, first) };
  return { subject: `${name}: ${parts.map((x) => x.label).join(" + ")}`.slice(0, 180), html: emailShell(env, { emoji: "💌", title: escapeHtml(name), preheader: parts.map((x) => x.label).join(" + "),
    body: parts.map((x) => `<div style="margin:0 0 18px;padding:0 0 14px;border-bottom:2px dashed #f2d8d7"><div style="margin:0 0 8px;font-weight:800;color:#76220b">${x.part.emoji} ${x.part.title}</div>${x.part.body}</div>`).join(""),
    footer: "Everything this person just did, in one email. Review it on your admin page." }) };
};
const noteFiles = async (env, name, parts) => (await Promise.all(parts.filter((x) => x.part.receipt).map((x) => receiptFiles(env, x.part.receipt, name)))).flat();
const queueAdminNote = (env, ctx, name, label, subject, part) => {
  const now = () => { const m = adminNoteMail(env, name, [{ label, subject, part }]); sendAdminEmail(env, ctx, m.subject, m.html, noteFiles(env, name, [{ part }])); };
  if (!env.RESEND_API_KEY || !env.ADMIN_NOTIFY_EMAIL) return;
  if (env.__capture || !env.DB) return now();
  ctx.waitUntil((async () => {
    try {
      if (!(await adminQEnsure(env))) return now();
      await env.DB.prepare("INSERT INTO admin_mail_q (person, name, label, part, at) VALUES (?, ?, ?, ?, ?)").bind(String(name).toLowerCase().trim(), name, label, JSON.stringify({ subject, part }), Date.now()).run();
    } catch (e) { console.error("admin queue failed", String(e)); now(); }
  })());
};
// Sends a person's queued items once they've been quiet for 3 minutes (or 15 minutes at the latest).
const adminQFlush = async (env, nowMs = Date.now()) => {
  if (!env.DB || !env.RESEND_API_KEY || !env.ADMIN_NOTIFY_EMAIL || !(await adminQEnsure(env))) return 0;
  const ready = (await env.DB.prepare("SELECT person FROM admin_mail_q GROUP BY person HAVING MAX(at) <= ? OR MIN(at) <= ?").bind(nowMs - 3 * 60000, nowMs - 15 * 60000).all()).results || [];
  let sent = 0;
  for (const { person } of ready.slice(0, 20)) {
    const rows = ((await env.DB.prepare("DELETE FROM admin_mail_q WHERE person = ? RETURNING id, name, label, part, at").bind(person).all()).results || []).sort((a, b) => a.id - b.id);
    if (!rows.length) continue;
    const parts = rows.map((r) => ({ label: r.label, ...JSON.parse(r.part) }));
    const m = adminNoteMail(env, rows[0].name, parts), att = await noteFiles(env, rows[0].name, parts);
    const res = await postResend(env, { from: env.FROM_EMAIL || "4DASISTAS <updates@4dasistas.ca>", to: [env.ADMIN_NOTIFY_EMAIL], subject: m.subject, html: m.html, ...(att.length ? { attachments: att } : {}) }).catch(() => null);
    if (res && res.ok) sent++;
    else for (const r of rows) await env.DB.prepare("INSERT INTO admin_mail_q (person, name, label, part, at) VALUES (?, ?, ?, ?, ?)").bind(person, r.name, r.label, r.part, r.at).run(); // try again next run
  }
  return sent;
};
// 🙋‍♀️ Club sign-ups (new accounts + requests to join a club): never one by one. They wait here and go to the main admin in ONE email a day, at noon Toronto time, only when there are any. (Event sign-ups still use the queue above.)
const clubDailyEnsure = async (env) => { try { await env.DB.prepare("CREATE TABLE IF NOT EXISTS club_daily_q (id INTEGER PRIMARY KEY AUTOINCREMENT, uid TEXT, data TEXT, at INTEGER)").run(); return true; } catch { return false; } };
const clubDailyMail = (env, rows) => { // rows = [{ uid, at, name, username, phone, email, isNew, club, why, wrote, picks, lead, other, chat }] or a volunteer { at, name, phone, email, vol: [what they'd help with] }
  const by = new Map(); for (const r of rows) { const k = r.vol ? `vol:${r.email}` : r.uid || r.name; if (!by.has(k)) by.set(k, []); by.get(k).push(r); }
  const all = [...by.values()], vols = all.filter((l) => l[0].vol), people = all.filter((l) => !l[0].vol), n = people.length, one = n === 1 ? people[0][0].name : "", origin = env.SITE_ORIGIN || "https://4dasistas.ca";
  const note = (label, t) => emailNote(`<div style="font-size:12px;opacity:.8;margin-bottom:2px">💬 ${label}</div>${escapeHtml(String(t).slice(0, 500)).replace(/\n/g, "<br>")}`);
  const reach = (u) => u.phone || u.email ? `<p style="margin:0 0 6px">${[u.phone ? `📞 ${escapeHtml(u.phone)}` : "", u.email ? `✉️ ${escapeHtml(u.email)}` : ""].filter(Boolean).join("<br>")}</p>` : "";
  const card = (list) => { const u = list[0], clubs = [...new Set(list.map((x) => x.club).filter(Boolean))], picks = (list.find((x) => (x.picks || []).length) || {}).picks || [], wrote = (list.find((x) => x.wrote) || {}).wrote, isNew = list.some((x) => x.isNew), extra = (k) => (list.find((x) => x[k]) || {})[k];
    return `<div style="margin:0 0 16px;padding:0 0 12px;border-bottom:2px dashed #f2d8d7"><p style="margin:0 0 6px"><strong style="font-size:16px;color:#76220b">${escapeHtml(u.name)}</strong> <span style="color:#776867">@${escapeHtml(u.username || "")}</span>${isNew ? " 🎉 new member" : ""}<br><span style="color:#776867;font-size:13px">${escapeHtml(new Date(u.at).toLocaleString("en-CA", { timeZone: "America/Toronto", weekday: "short", hour: "numeric", minute: "2-digit" }))}</span></p>${reach(u)}<p style="margin:0 0 6px">${clubs.length ? `Wants to join: ${clubs.map((c) => emailChip(escapeHtml(c))).join(" ")}` : `<span style="color:#776867">Hasn't asked for a club yet.</span>`}</p>${picks.length > clubs.length ? `<p style="margin:0 0 6px"><strong>All their picks:</strong> ${picks.map((c, i) => `${i + 1}. ${escapeHtml(c)}`).join(" &nbsp; ")}</p>` : ""}${list.filter((x) => x.why).map((x) => note(`Why ${escapeHtml(x.club)}`, x.why)).join("")}${wrote ? note("What they wrote", wrote) : ""}${extra("lead") && /yes/i.test(extra("lead")) ? `<p style="margin:0 0 6px">🌟 Leading a club: ${escapeHtml(extra("lead"))}</p>` : ""}${extra("other") ? `<p style="margin:0 0 6px">💡 Other club idea: ${escapeHtml(extra("other"))}</p>` : ""}${extra("chat") ? `<p style="margin:0 0 6px">💬 Wants to be added to the ChitChat group</p>` : ""}</div>`; };
  const volCard = (list) => { const v = list[list.length - 1]; return `<div style="margin:0 0 16px;padding:0 0 12px;border-bottom:2px dashed #f2d8d7"><p style="margin:0 0 6px"><strong style="font-size:16px;color:#76220b">${escapeHtml(v.name)}</strong></p>${reach(v)}<p style="margin:0 0 6px">${v.vol.length ? `Would like to help with: ${v.vol.map((x) => emailChip(escapeHtml(x))).join(" ")}` : `<span style="color:#776867">Didn't say what they'd like to help with.</span>`}</p></div>`; };
  const volHtml = vols.length ? `<p style="margin:18px 0 12px;font-weight:bold;color:#76220b">🤝 Wants to volunteer</p>${vols.map(volCard).join("")}` : "";
  if (!n) return { subject: vols.length === 1 ? `Volunteer: ${vols[0][0].name}` : `Volunteers: ${vols.length} people`, html: emailShell(env, { emoji: "🤝", title: `${vols.length} ${vols.length === 1 ? "person wants" : "people want"} to volunteer`, preheader: vols.map((l) => l[0].name).join(", ").slice(0, 200), body: volHtml, footer: "Sent once a day at 12 pm, only when there is something new." }) };
  return { subject: one ? `Club sign-up: ${one}` : `Club sign-ups: ${n} people`, html: emailShell(env, { emoji: "🙋‍♀️", title: `${n} ${n === 1 ? "person" : "people"} signed up`, preheader: people.map((l) => l[0].name).join(", ").slice(0, 200), body: `<p style="margin:0 0 14px;color:#776867">Club sign-ups since yesterday's email.</p>${people.map(card).join("")}<p style="margin:16px 0 4px">${emailBtn(origin + "/#/admin", "Review the requests →")}</p>${volHtml}`, footer: "Sent once a day at 12 pm, only when someone signed up. Accept or decline under Site settings → Club requests on your admin page." }) };
};
const queueClubDaily = (env, ctx, user, o = {}) => {
  if (!env.RESEND_API_KEY || !env.ADMIN_NOTIFY_EMAIL) return;
  const f = user.form || {}, d = { name: user.name, username: user.username || "", phone: user.phone || "", email: user.email || "", lead: f.lead || "", other: f.other || "", chat: !!f.chitchat, isNew: Date.now() - (user.createdAt || 0) < 10 * 60000, club: o.club || "", why: o.why || "", wrote: String(f.why || "").slice(0, 500), picks: (Array.isArray(f.ranked) ? f.ranked : []).slice(0, 30) };
  queueDaily(env, ctx, user.id, d);
};
const queueDaily = (env, ctx, uid, d) => {
  if (!env.RESEND_API_KEY || !env.ADMIN_NOTIFY_EMAIL) return;
  const now = () => { const m = clubDailyMail(env, [{ ...d, uid, at: Date.now() }]); sendAdminEmail(env, ctx, m.subject, m.html); };
  if (env.__capture || !env.DB) return now();
  ctx.waitUntil((async () => { try { if (!(await clubDailyEnsure(env))) return now(); await env.DB.prepare("INSERT INTO club_daily_q (uid, data, at) VALUES (?, ?, ?)").bind(String(uid || ""), JSON.stringify(d), Date.now()).run(); } catch (e) { console.error("club daily queue failed", String(e)); now(); } })());
};
// Runs every 5 minutes; only does something in the 12 pm hour, once a day. If the email service refuses it, the next run tries again.
const clubDailySend = async (env, nowMs = Date.now()) => {
  if (!env.DB || !env.RESEND_API_KEY || !env.ADMIN_NOTIFY_EMAIL) return 0;
  const at = new Date(nowMs); if (at.toLocaleString("en-GB", { timeZone: "America/Toronto", hour: "2-digit", hourCycle: "h23" }).slice(0, 2) !== "12") return 0;
  if (!(await clubDailyEnsure(env))) return 0; await d1Ensure(env);
  const key = `clubdaily:${at.toLocaleDateString("en-CA", { timeZone: "America/Toronto" })}`, claim = await env.DB.prepare("INSERT OR IGNORE INTO meta (k, v) VALUES (?, ?)").bind(key, String(nowMs)).run();
  if (!(claim.meta && claim.meta.changes > 0)) return 0; // today's email was already handled
  const release = () => env.DB.prepare("DELETE FROM meta WHERE k = ?").bind(key).run();
  try {
    const q = (await env.DB.prepare("SELECT id, uid, data, at FROM club_daily_q ORDER BY id").all()).results || []; if (!q.length) return 0;
    const gone = new Set(); for (const uid of new Set(q.map((r) => r.uid))) if (uid && !(await readUser(env, uid))) gone.add(uid); // they deleted their account since
    const list = q.filter((r) => !gone.has(r.uid)).map((r) => ({ uid: r.uid, at: r.at, ...JSON.parse(r.data) })), m = list.length ? clubDailyMail(env, list) : null;
    const res = !m ? { ok: true } : await postResend(env, { from: env.FROM_EMAIL || "4DASISTAS <updates@4dasistas.ca>", to: [env.ADMIN_NOTIFY_EMAIL], subject: m.subject, html: m.html });
    if (!res.ok) { console.error("club daily email refused", res.status); await release(); return 0; }
    await env.DB.prepare("DELETE FROM club_daily_q WHERE id <= ?").bind(q[q.length - 1].id).run(); return list.length;
  } catch (e) { await release().catch(() => {}); throw e; }
};
// APPLY! postings. Every posting carries a company logo: its own, or the one already known for that organization.
const APPLY_ORG_LOGOS = { "sakeenah canada": "https://4dasistas.ca/assets/logos/orgs/sakeenah.png", "muslim outdoor adventures": "https://4dasistas.ca/assets/logos/orgs/muslim-outdoor-adventures.png", "small doses (take 2 film lab | muslim media hub)": "https://4dasistas.ca/assets/logos/orgs/muslim-media-hub.png", "muslim media hub": "https://4dasistas.ca/assets/logos/orgs/muslim-media-hub.png", "smile canada": "https://4dasistas.ca/assets/logos/orgs/smile-canada.png", "musfit": "https://4dasistas.ca/assets/logos/orgs/musfit.png", "mac youth": "https://4dasistas.ca/assets/logos/orgs/mac-hamilton-halton.png", "isna canada": "https://t2.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://isnacanada.com&size=256", "human appeal canada / ris": "https://t2.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://humanappeal.ca&size=256", "ym sisters mississauga": "https://ymsisters.com/wp-content/uploads/2024/08/site-logo.png", "safina wellness": "https://assets.vagaro.com/business/iylusvovznzvsfz6aa7shg/Compressed/248234402_420843_$2026_02_11_07_42_30_4569.png" };
// logos we used before that were too small and looked pixelated: never keep them, even if they were saved onto a posting
const APPLY_LOW_RES = /20260830044147\.jpg|google\.com\/s2\/favicons|\/favicon\.ico/;
const applyLogoOk = (v) => { const t = String(v || ""); return (/^https:\/\/[^\s"'<>]{8,400}$/.test(t) || (/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(t) && t.length <= 120000)) ? t : ""; };
const applyClean = (x) => {
  const cl = (v, n) => String(v || "").replace(/[\x00-\x08\x0b-\x1f\x7f<>]/g, " ").trim().slice(0, n), url = (v) => { const t = String(v || "").trim().slice(0, 500); return /^https?:\/\//i.test(t) ? t : ""; };
  return { id: /^[a-z0-9]{6,20}$/.test(String(x && x.id)) && x.id !== "undefined" ? String(x.id) : Math.random().toString(36).slice(2, 10),
    kind: x && x.kind === "volunteer" ? "volunteer" : "job", // internship/co-op is a job TYPE, not its own kind (old "internship" postings become that)
    jobType: ["full", "part", "contract", "intern"].includes(x && x.jobType) ? x.jobType : x && x.kind === "internship" ? "intern" : "",
    title: cl(x && x.title, 120), org: cl(x && x.org, 100), location: cl(x && x.location, 100),
    mode: ["In person", "Hybrid", "Remote"].includes(x && x.mode) ? x.mode : "", pay: cl(x && x.pay, 80), deadline: /^\d{4}-\d{2}-\d{2}$/.test(String(x && x.deadline)) ? x.deadline : "",
    desc: cl(x && x.desc, 3000), link: url(x && x.link), site: url(x && x.site), closed: !!(x && x.closed === true), logo: applyLogoOk(x && x.logo), posted: Number(x && x.posted) > 0 ? Number(x.posted) : Date.now() };
};
// no saved logo: use the organization's own website icon when the apply link is on their own site (not a form / social / link page)
const applySiteLogo = (link) => { try { const h = new URL(link).hostname.replace(/^www\./, ""); return /(^|\.)(google|forms\.gle|gle|linktr|instagram|facebook|linkedin|tiktok|indeed|eventbrite|typeform|jotform|canva|bit|tinyurl|youtube|whatsapp|airtable|notion|workable|bamboohr|greenhouse|lever)\b/.test(h) ? "" : `https://t2.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://${h}&size=256`; } catch { return ""; } };
const applyRead = async (env) => {
  let list = []; try { list = JSON.parse((await env.SITE_DATA.get("apply:list")) || "[]") || []; } catch {}
  const seen = new Set(), org = (x) => String(x.org || "").trim().toLowerCase(), known = { ...APPLY_ORG_LOGOS }, sites = {};
  list.forEach((x) => { if (x.site && org(x)) sites[org(x)] = x.site; if (APPLY_LOW_RES.test(x.logo || "")) delete x.logo; if (x.logo && org(x)) known[org(x)] = x.logo; });
  return list.map((x, i) => { // some old postings were saved with no id of their own, so editing one would have replaced them all
    let id = String(x.id || ""); if (!id || id === "undefined" || seen.has(id)) id = `p${i}${Number(x.posted || 0).toString(36)}`; seen.add(id);
    return { ...x, id, site: x.site || sites[org(x)] || "", closed: x.closed === true, logo: x.logo || known[org(x)] || applySiteLogo(x.link) };
  });
};

// Something the main admin sent in herself: no "submitted" / "accepted" emails. Recognised by her admin login, a team email, or her own member account (KV owner:members).
const isOwnSubmission = async (env, request, memberId, email) => {
  const e = String(email || "").toLowerCase().trim(); if (e && [CAL_ADMIN_MAIL, String(env.ADMIN_NOTIFY_EMAIL || "").toLowerCase()].includes(e)) return true;
  if (await isAdminRequest(env, request)) return true;
  if (!memberId) return false; try { return JSON.parse((await env.SITE_DATA.get("owner:members")) || "[]").includes(memberId); } catch { return false; }
};
const notifyAdminOfSuggestion = async (env, ctx, kind, sug) => {
  if (sug.own) return;
  if (!env.RESEND_API_KEY || !env.ADMIN_NOTIFY_EMAIL) return;
  const isEvent = kind === "event";
  const rows = isEvent
    ? (sug.extra || []).map((x) => emailRow(escapeHtml(x.label), escapeHtml(x.value))).join("") + emailRow("Event", escapeHtml(sug.name)) + emailRow("Date", escapeHtml(sug.date)) + emailRow("For", escapeHtml((sug.audience || []).join(", ") || "—")) + (sug.time || sug.allDay ? emailRow("Time", escapeHtml(sug.allDay ? "All day" : `${sug.time}${sug.endTime ? "–" + sug.endTime : ""}`)) : "") + (sug.repeat && sug.repeat !== "none" ? emailRow("Repeats", escapeHtml(`${sug.repeat}${(sug.days || []).length ? " · " + sug.days.join(", ") : ""}`)) : "") + (sug.organizer ? emailRow("Organizer", escapeHtml(sug.organizer)) : "") + emailRow("Genre", escapeHtml(sug.genre === "other" ? `Other: ${sug.genreOther || ""}` : (sug.genre || "—"))) + emailRow("City", escapeHtml(sug.city)) + emailRow("Link", `<a href="${escapeHtml(sug.link)}">${escapeHtml(sug.link)}</a>`)
    : emailRow("Name", escapeHtml(sug.title)) + emailRow("Type", escapeHtml(sug.type === "other" ? `Other: ${sug.typeOther || ""}` : sug.type)) + emailRow("City", escapeHtml(sug.city)) + emailRow("Link", `<a href="${escapeHtml(sug.link)}">${escapeHtml(sug.link)}</a>`) + (sug.email ? emailRow("Submitter email", escapeHtml(sug.email)) : "");
  const comments = sug.comments ? emailNote(`<div style="font-size:12px;opacity:.8;margin-bottom:2px">💬 Comments from the submitter</div>${escapeHtml(sug.comments).replace(/\n/g, "<br>")}`) : "";
  const html = emailShell(env, {
    emoji: isEvent ? "🗓️" : "🛍️", title: `New ${isEvent ? "event" : "resource"} submitted`, preheader: isEvent ? `${sug.name} · ${sug.city} · ${sug.date}` : `${sug.title} · ${sug.city}`,
    body: `${emailTable(rows)}${comments}<p style="margin:16px 0 4px">${emailBtn(await reviewUrlFor(env, kind, sug.id, "accept"), "✅ Accept", "#2a7a4a")}${emailBtn(await reviewUrlFor(env, kind, sug.id, "edit"), "✏️ Edit", "#ce8491")}${emailBtn(await reviewUrlFor(env, kind, sug.id, "deny"), "❌ Deny", "#b3261e")}</p>`,
    footer: `Each button opens a review page — nothing happens until you confirm there. You can also find it on your admin page under <strong>Notifications</strong>.` });
  sendAdminEmail(env, ctx, isEvent ? `Event submitted: ${sug.name} (${sug.city}, ${sug.date})` : `Resource submitted: ${sug.title} (${sug.city})`, html);
};
// Email the admin when someone signs up through an event form (new sign-ups only, not edits).
// Where e-Transfers go: 4DS, unless the organizer typed their own email or phone number in the payment note.
const payEtTo = (pay) => !pay || pay.noEt || /[^\s@]+@[^\s@]+\.\w|\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/.test(String(pay.note || "")) ? "" : "admin@4dasistas.ca";
const calPayHowLabel = (ev, fb) => !(ev.form && ev.form.payment) ? "" : fb && fb.payHow === "card" ? "💳 Card (Stripe) — they chose to pay by card" : fb && fb.receiptId ? "🏦 e-Transfer — their receipt is attached, please check your bank" : "🏦 e-Transfer — not sent yet";
const notifyAdminOfFormSignup = (env, ctx, ev, person, answers, sel, fb) => {
  const payable = ev.form && ev.form.payment && !(sel && sel.total === 0), f0 = fb || {};
  cohostNotify(env, ctx, ev, { name: person.name, contact: [person.phone, person.contact].filter(Boolean).join(" · "), answers, total: sel && sel.total, extras: sel && sel.labels, pay: !payable ? "" : f0.paidNow ? "Paid by card" : f0.receiptId ? "e-Transfer receipt sent, 4DS still has to confirm it" : "Not paid yet" }, cohostKit());
  if (!env.RESEND_API_KEY || !env.ADMIN_NOTIFY_EMAIL) return;
  const origin = env.SITE_ORIGIN || "https://4dasistas.ca";
  const form = calWithComment(ev.form) || { fields: [] }, pay = form.payment || {};
  const val = (v) => Array.isArray(v) ? v.join(", ") : (v && typeof v === "object" ? String(v.address || "") : (/^data:image\//.test(String(v)) ? "(signed)" : String(v)));
  const howPay = calPayHowLabel(ev, fb);
  const details = (howPay ? emailRow("How they pay", `<strong>${escapeHtml(howPay)}</strong>`) : "") + (sel && sel.total != null ? emailRow("Total due", `<strong>${escapeHtml(String(sel.total))}</strong>`) : "") + emailRow("Event", `${escapeHtml(ev.title)} · ${escapeHtml(ev.date)}`)
    + emailRow("Name", escapeHtml(person.name) + (person.newAccount ? ' <span style="color:#2a7a4a">(new account)</span>' : ""))
    + (person.phone ? emailRow("Phone", escapeHtml(person.phone)) : "")
    + (person.contact ? emailRow("Contact", escapeHtml(person.contact)) : "")
    + (sel && sel.ids && sel.ids.length ? emailRow("Add-ons", escapeHtml(sel.labels.join(", "))) : "")
    ;
  const qa = (form.fields || []).filter((f) => answers && answers[f.id] !== undefined).map((f) => emailAnswer(escapeHtml(calPlain(f.label)), escapeHtml(val(answers[f.id])))).join("");
  const part = ({ ...(fb && fb.receiptId ? { receipt: fb.receiptId } : {}), emoji: f0.took ? "🎟️" : "📝", title: f0.took ? "Someone on the waitlist took a spot" : "New event sign-up", preheader: `${person.name} → ${ev.title}`,
    body: `${emailTable(details)}${qa ? `<div style="margin:18px 0 4px;font-size:13px;font-weight:700;color:#76220b;letter-spacing:.6px;text-transform:uppercase">Their answers</div>${emailTable(qa)}` : ""}<p style="margin:18px 0 4px">${emailBtn(`${origin}/#/admin`, "Open Club Events →")}</p>`,
    footer: "See everyone's answers, mark people paid and download a CSV under Admin → Club Events → 📋 Answers." });
  queueAdminNote(env, ctx, person.name, f0.took ? `took a waitlist spot for ${ev.title}` : `signed up for ${ev.title}`, `${f0.took ? "Off the waitlist" : "Sign-up"}: ${person.name} → ${ev.title}`, part);
};
const cohostKit = (ip) => ({ postResend, calWhen, calPlain, calWithComment, readForm, readUser, readClubCal, okEmail, rateOk: ip === undefined || ideaRateOk(ip) }); // what the co-host list needs from here (see cohost.js)
const notifyAdminOfEventSuggestion = (env, ctx, sug) => notifyAdminOfSuggestion(env, ctx, "event", sug);
const notifyAdminOfResourceSuggestion = (env, ctx, sug) => notifyAdminOfSuggestion(env, ctx, "resource", sug);
// Tell the person who submitted an event / resource what happened to it: accepted, or rejected with the admin's reason. (Older submissions have no email: nothing is sent.)
const emailSubmitterDecision = async (env, kind, rawOrSug, outcome, reason) => {
  try {
    const sug = typeof rawOrSug === "string" ? JSON.parse(rawOrSug) : rawOrSug;
    const to = okEmail(sug && sug.email);
    if (!to || !env.RESEND_API_KEY || sug.own || [CAL_ADMIN_MAIL, String(env.ADMIN_NOTIFY_EMAIL || "").toLowerCase()].includes(to.toLowerCase())) return;
    const isEvent = kind === "event", what = isEvent ? "event" : "resource", name = isEvent ? sug.name : sug.title;
    const origin = env.SITE_ORIGIN || "https://4dasistas.ca", ok = outcome === "accepted";
    const body = ok
      ? `<p style="margin:0 0 12px">Great news — your ${what} <strong>${escapeHtml(name)}</strong> was accepted and will show up on the 4DASISTAS ${isEvent ? "calendar" : "directory"} within a few minutes. Thank you for sending it in! 💛</p><p style="margin:16px 0 4px">${emailBtn(origin, "Open 4DASISTAS →")}</p>`
      : `<p style="margin:0 0 12px">Thank you for sending in your ${what} <strong>${escapeHtml(name)}</strong>. Unfortunately we couldn't add it this time.</p>${reason ? emailNote(`<div style="font-size:12px;opacity:.8;margin-bottom:2px">Reason</div>${escapeHtml(reason).replace(/\n/g, "<br>")}`) : ""}<p style="margin:12px 0 0">You're always welcome to send something else in.</p>`;
    const html = emailShell(env, { emoji: ok ? "✅" : "💌", title: ok ? `Your ${what} was accepted` : `About your ${what} submission`, preheader: name, body, footer: "Questions? Write to admin@4dasistas.ca." });
    await postResend(env, { from: env.FROM_EMAIL || "4DASISTAS <updates@4dasistas.ca>", to: [to], subject: ok ? `Accepted: ${name}` : `About your submission: ${name}`, html, reply_to: CAL_ADMIN_MAIL });
  } catch (e) { console.error("submitter decision email failed", String(e && e.message || e)); }
};
// ---- Web Push (free phone notifications). A push with NO payload wakes the member's service worker, which then fetches
// the message text from /api/push/message and shows it (so no payload encryption is needed). Auth is VAPID: a short
// ES256 JWT signed with VAPID_PRIVATE_JWK (Worker secret); the matching public key is below + in index.html.
const VAPID_PUBLIC_KEY = "BEMVhYcg0NJP_6Z_-T_ZOqyeFFG0ZN7aNVhqO_lykhIbwX9B7IDGYkwfGfPPR-GyJsaSfU0Ewbezmlzzt6xwqXs";
const b64urlBytes = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64urlText = (text) => b64urlBytes(new TextEncoder().encode(text));
const pushKey = (userId) => `push:${userId}`;
const readPushSubs = async (env, userId) => { try { return JSON.parse((await env.SITE_DATA.get(pushKey(userId))) || "[]"); } catch { return []; } };
const endpointHash = (endpoint) => sha256Hex(endpoint);
const vapidAuthHeader = async (env, endpoint) => {
  const jwk = JSON.parse(env.VAPID_PRIVATE_JWK);
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const aud = new URL(endpoint).origin;
  const head = b64urlText(JSON.stringify({ typ: "JWT", alg: "ES256" }));
  const claims = b64urlText(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: "mailto:admin@4dasistas.ca" }));
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(`${head}.${claims}`));
  return `vapid t=${head}.${claims}.${b64urlBytes(sig)}, k=${VAPID_PUBLIC_KEY}`;
};
// Send one notification to every device a member registered. Returns { sent, removed, devices }.
// Members choose which kinds of notification they get (Settings → Notifications); `message.cat` is the kind.
// ---- Public, privacy-minimal member info: FIRST NAME ONLY + an opaque id (never the user id / username / phone) ----
const pubId = async (env, uid) => (await sha256Hex(`${uid}:pub:${env.ADMIN_PASSWORD || "4ds"}`)).slice(0, 16);
// Public lists never show a full username: the LAST THREE characters are replaced by ***  (alice.a → alic***).
// Public lists show a person as "First L." (first name + first letter of the last name) — never the username.
const pubName = (name, fallback) => { const parts = String(name || "").trim().split(/\s+/).filter(Boolean); if (!parts.length) return String(fallback || "Member"); const f = parts[0].slice(0, 20); return parts.length > 1 ? f + " " + parts[parts.length - 1][0].toUpperCase() + "." : f; };
const torontoToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Toronto" });
// Consecutive weeks (Mon–Sun) with at least one attended event. "streak" is alive if this week OR last week has one.
const weekStreak = (dates, todayT) => {
  const wk = (d) => { const t = Date.parse(d + "T12:00:00Z"), dow = new Date(t).getUTCDay(); return new Date(t - ((dow + 6) % 7) * 86400000).toISOString().slice(0, 10); };
  const weeks = new Set(dates.filter(Boolean).map(wk)), step = (k, n) => new Date(Date.parse(k + "T12:00:00Z") + n * 7 * 86400000).toISOString().slice(0, 10);
  let best = 0; for (const k of weeks) { if (weeks.has(step(k, -1))) continue; let n = 1, c = k; while (weeks.has(step(c, 1))) { c = step(c, 1); n++; } best = Math.max(best, n); }
  let c = wk(todayT); if (!weeks.has(c)) c = step(c, -1); let streak = 0; while (weeks.has(c)) { streak++; c = step(c, -1); }
  return { streak, best };
};
// how many different members opened 4DS since midnight (Toronto): counted live from member_seen
let _pulseMemo = { at: 0, data: null }, _wallMemo = { at: 0, data: null };
const homePulseData = async (env) => {
  if (_pulseMemo.data && Date.now() - _pulseMemo.at < 120000) return _pulseMemo.data;
  const todayT = torontoToday(), md = todayT.slice(5), cy = Number(todayT.slice(0, 4));
  const users = (await listAllUsers(env)).filter((u) => u && u.name && u.username && u.username !== "test" && !(u.archived && u.archived.reason !== "travelling"));
  const wk = Date.now() - 7 * 86400000, fresh = users.filter((u) => u.createdAt && u.createdAt >= wk).sort((a, b) => b.createdAt - a.createdAt);
  const annivs = []; for (const u of users) { if (!u.createdAt) continue; const cd = new Date(u.createdAt).toLocaleDateString("en-CA", { timeZone: "America/Toronto" }); if (cd.slice(5) === md && cy > Number(cd.slice(0, 4))) annivs.push({ name: pubName(u.name, u.username), years: cy - Number(cd.slice(0, 4)) }); }
  let eventsToday = 0, goingToday = 0; try { for (const e of calEach(await readClubCal(env))) if (!e.tbd && e.date === todayT && e.kind !== "idea") { eventsToday++; goingToday += (e.rsvps || []).filter((r) => r.status === "going").length; } } catch {}
  const data = { total: users.length, newCount: fresh.length, newNames: fresh.slice(0, 6).map((u) => pubName(u.name, u.username)), bdays: users.filter((u) => u.bday === md && u.bdayShow).map((u) => pubName(u.name, u.username)).slice(0, 10), annivs: annivs.slice(0, 10), today: { events: eventsToday, going: goingToday } };
  _pulseMemo = { at: Date.now(), data }; return data;
};
const firstNameOnly = (n) => String(n || "").trim().split(/\s+/)[0].slice(0, 30) || "Member";
// A brand-new member created from an event FORM (the base fields every form asks logged-out people for: name, phone, a 4-digit PIN).
// 💌 Invites: a new account made from someone's invite link remembers who invited them (for the inviter's count + badge).
const refAttach = async (env, user, ref) => {
  try { const r = String(ref || "").trim().toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 40); if (!r) return; const rid = await findUserIdByUsername(env, r); if (!rid || rid === user.id) return; user.referredBy = rid;
    let list = []; try { list = JSON.parse((await env.SITE_DATA.get(`refs:${rid}`)) || "[]"); } catch {} list.push({ id: user.id, name: user.name, at: Date.now() }); await env.SITE_DATA.put(`refs:${rid}`, JSON.stringify(list.slice(-500))); } catch {}
};
const createMemberFromForm = (env, ctx, ip, input) => oneAccountAtATime(env, () => createMemberFromFormNow(env, ctx, ip, input));
const createMemberFromFormNow = async (env, ctx, ip, input) => {
  const clean = (v, n) => String(v || "").replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim().slice(0, n);
  const name = clean(input.name, 60), pin = String(input.pin || "").trim(), phone = sanitizePhone(input.phone);
  if (!name) return { status: 400, error: "Please enter your name" };
  const username = await generateUniqueUsername(env, name);
  if (!username) return { status: 400, error: "Please enter your first name and last name (or initial)" };
  if (!/^\d{4}$/.test(pin)) return { status: 400, error: "Your PIN must be exactly 4 digits" };
  const same = await findSamePerson(env, { name, phone, email: okEmail(input.email) }); if (same.used) return { status: 409, error: sameAccountMsg(same.used) };
  const ipKey = `signuprate:${ip}:${Math.floor(Date.now() / 3600000)}`, dayKey = `signupday:${new Date().toISOString().slice(0, 10)}`;
  const [ipCount, dayCount] = await Promise.all([env.SITE_DATA.get(ipKey), env.SITE_DATA.get(dayKey)]);
  if (Number(ipCount || 0) >= SIGNUP_MAX_PER_IP_PER_HOUR) return { status: 429, error: "Too many sign-ups from this connection — please try again in an hour" };
  if (Number(dayCount || 0) >= SIGNUP_MAX_PER_DAY) return { status: 429, error: "Sign-ups are very busy right now — please message us on Instagram" };
  if (await findUserIdByUsername(env, username)) return { status: 409, error: "That login was just taken — please try again" };
  const user = { id: crypto.randomUUID(), name, username, pinHash: await sha256Hex(pin), photo: null, waitlist: [], createdAt: Date.now(), phone };
  await refAttach(env, user, input && input.ref);
  { const em = okEmail(input && input.email); if (em) user.email = em; }
  user.lastLoginAt = user.createdAt; user.lastSeenAt = user.createdAt;
  { // the shortened sign-up questions (clubs they're interested in, anything they'd like us to know) are kept on their profile like the full sign-up form's
    const roster = await readClubRoster(env);
    const titles = (Array.isArray(input.interests) ? input.interests : []).map(String).map((id) => (roster.find((c) => c.id === id) || {}).title).filter(Boolean);
    const sf = sanitizeSignupForm({ ranked: titles, why: input.why }, "form"); if (sf) user.form = sf;
  }
  await writeUser(env, user);
  await reserveUsername(env, username, user.id);
  _memberSearchCache = null; // so they can be found right away
  await Promise.all([env.SITE_DATA.put(ipKey, String(Number(ipCount || 0) + 1), { expirationTtl: 3700 }), env.SITE_DATA.put(dayKey, String(Number(dayCount || 0) + 1), { expirationTtl: 90000 })]);
  foldSpares(env, ctx, user.id, same.spare);
  // (no separate 'new member' email: the event sign-up email says '(new account)')
  return { user, token: await createMemberSession(env, user.id) };
};
// People search (to sign in from a form): first name + last initial only, ≥3 letters, rate-limited, cached.
let _memberSearchCache = null;
const NOTIF_CATS = ["reminders", "eventreminders", "announcements", "clubs", "events", "steps", "badminton"];
// ---- Apple push (APNs) for the native iPhone app. Needs secrets APNS_KEY (the .p8 text), APNS_KEY_ID, APNS_TEAM_ID. The app's bundle id is the "topic". ----
const APNS_TOPIC = "4DS";
const _apnsJwt = { production: { at: 0, jwt: "" }, sandbox: { at: 0, jwt: "" } };
// Apple issued two keys: APNS_KEY(+_ID) works on the SANDBOX gateway (builds installed from Xcode), APNS_KEY_PROD(+_ID_PROD) on PRODUCTION (TestFlight / App Store). A single "Sandbox & Production" key would serve both.
const apnsAuth = async (env, which) => {
  const cache = _apnsJwt[which], keyPem = which === "production" ? (env.APNS_KEY_PROD || env.APNS_KEY) : env.APNS_KEY, keyId = which === "production" ? (env.APNS_KEY_ID_PROD || env.APNS_KEY_ID) : env.APNS_KEY_ID;
  if (cache.jwt && Date.now() - cache.at < 45 * 60000) return cache.jwt;
  const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const enc = (o) => b64u(new TextEncoder().encode(JSON.stringify(o)));
  const pem = String(keyPem || "").replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const key = await crypto.subtle.importKey("pkcs8", Uint8Array.from(atob(pem), (c) => c.charCodeAt(0)), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const head = enc({ alg: "ES256", kid: keyId }), body = enc({ iss: env.APNS_TEAM_ID, iat: Math.floor(Date.now() / 1000) });
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(`${head}.${body}`));
  _apnsJwt[which] = { at: Date.now(), jwt: `${head}.${body}.${b64u(sig)}` };
  return _apnsJwt[which].jwt;
};
// Sends one notification to every iPhone registered for this person. Tries production first, then the sandbox (a build installed from Xcode registers a sandbox token).
const sendApns = async (env, userId, message) => {
  if (!env.APNS_KEY || !env.APNS_KEY_ID || !env.APNS_TEAM_ID || !env.DB) return { sent: 0, devices: 0 };
  let tokens = []; try { await seenEnsure(env); tokens = (await env.DB.prepare("SELECT token FROM device_tokens WHERE user_id = ? AND (platform IS NULL OR platform != 'android')").bind(userId).all()).results || []; } catch { return { sent: 0, devices: 0 }; }
  let sent = 0, badge = 1;
  try { const r = await env.DB.prepare("INSERT INTO badge_counts (user_id, n) VALUES (?, 1) ON CONFLICT(user_id) DO UPDATE SET n = n + 1 RETURNING n").bind(userId).first(); if (r && r.n) badge = r.n; } catch {} // the number on the app icon = unread notifications
  for (const t of tokens) {
    const payload = JSON.stringify({ aps: { alert: { title: message.title || "4DS", body: message.body || "" }, sound: "default", badge }, url: message.url || "/" });
    let done = false;
    for (const host of ["api.push.apple.com", "api.sandbox.push.apple.com"]) {
      const jwt = await apnsAuth(env, host.includes("sandbox") ? "sandbox" : "production").catch(() => "");
      if (!jwt) continue;
      try {
        const res = await fetch(`https://${host}/3/device/${t.token}`, { method: "POST", headers: { authorization: `bearer ${jwt}`, "apns-topic": APNS_TOPIC, "apns-push-type": "alert", "apns-priority": "10" }, body: payload });
        if (res.ok) { sent++; done = true; break; }
        const txt = await res.text().catch(() => ""), reason = (() => { try { return JSON.parse(txt).reason; } catch { return ""; } })();
        if (res.status === 410 || reason === "Unregistered") { await env.DB.prepare("DELETE FROM device_tokens WHERE token = ?").bind(t.token).run(); done = true; break; }
        if (reason !== "BadDeviceToken" && reason !== "DeviceTokenNotForTopic" && reason !== "BadEnvironmentKeyInToken") { console.error("APNs rejected", host, res.status, reason); done = true; break; } // (BadDeviceToken = wrong environment: try the other)
      } catch (e) { console.error("APNs failed", String(e)); done = true; break; }
    }
  }
  return { sent, devices: tokens.length };
};
// ---- Android push (Firebase Cloud Messaging v1). Needs the Worker secret FCM_SERVICE_ACCOUNT (the service-account JSON from Firebase). ----
let _fcmTok = { at: 0, v: "" };
const fcmAccessToken = async (env) => {
  if (_fcmTok.v && Date.now() - _fcmTok.at < 3000000) return _fcmTok.v;
  const sa = JSON.parse(env.FCM_SERVICE_ACCOUNT), b64u = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""), enc = (o) => b64u(new TextEncoder().encode(JSON.stringify(o)));
  const now = Math.floor(Date.now() / 1000), head = enc({ alg: "RS256", typ: "JWT" }), body = enc({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/firebase.messaging", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 });
  const pem = sa.private_key.replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, ""), der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${head}.${body}`));
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${head}.${body}.${b64u(sig)}` }) });
  const j = await r.json(); if (!j.access_token) throw new Error("FCM auth failed: " + JSON.stringify(j).slice(0, 160));
  _fcmTok = { at: Date.now(), v: j.access_token }; return j.access_token;
};
const sendFcm = async (env, userId, message) => {
  if (!env.FCM_SERVICE_ACCOUNT || !env.DB) return { sent: 0, devices: 0 };
  let tokens = []; try { await seenEnsure(env); tokens = (await env.DB.prepare("SELECT token FROM device_tokens WHERE user_id = ? AND platform = 'android'").bind(userId).all()).results || []; } catch { return { sent: 0, devices: 0 }; }
  if (!tokens.length) return { sent: 0, devices: 0 };
  let sent = 0, access = "", project = "";
  try { access = await fcmAccessToken(env); project = JSON.parse(env.FCM_SERVICE_ACCOUNT).project_id; } catch (e) { console.error("FCM auth failed", String(e)); return { sent: 0, devices: tokens.length }; }
  for (const t of tokens) {
    try {
      const res = await fetch(`https://fcm.googleapis.com/v1/projects/${project}/messages:send`, { method: "POST", headers: { Authorization: `Bearer ${access}`, "Content-Type": "application/json" },
        body: JSON.stringify({ message: { token: t.token, notification: { title: message.title || "4DS", body: message.body || "" }, data: { url: String(message.url || "/") }, android: { priority: "HIGH" } } }) });
      if (res.ok) { sent++; continue; }
      const txt = await res.text().catch(() => "");
      if (res.status === 404 || /UNREGISTERED|INVALID_ARGUMENT/.test(txt)) await env.DB.prepare("DELETE FROM device_tokens WHERE token = ?").bind(t.token).run();
      else console.error("FCM rejected", res.status, txt.slice(0, 200));
    } catch (e) { console.error("FCM failed", String(e)); }
  }
  return { sent, devices: tokens.length };
};
const sendPushToUser = async (env, userId, message) => {
  if (message.cat) { const u = await readUser(env, userId); if (u && Array.isArray(u.notifOff) && u.notifOff.includes(message.cat)) return { sent: 0, removed: 0, devices: 0, muted: true }; }
  const ap0 = await sendApns(env, userId, message), fc = await sendFcm(env, userId, message), ap = { sent: ap0.sent + fc.sent, devices: ap0.devices + fc.devices }; // phones (iPhone + Android app)
  const subs = await readPushSubs(env, userId);
  if (!subs.length || !env.VAPID_PRIVATE_JWK) return { sent: ap.sent, removed: 0, devices: subs.length + ap.devices };
  let sent = ap.sent; const keep = [];
  for (const sub of subs) {
    try {
      await env.SITE_DATA.put(`pushmsg:${await endpointHash(sub.endpoint)}`, JSON.stringify({ title: message.title, body: message.body, url: message.url || "/", at: Date.now() }), { expirationTtl: 86400 });
      const res = await fetch(sub.endpoint, { method: "POST", headers: { Authorization: await vapidAuthHeader(env, sub.endpoint), TTL: "86400", Urgency: "normal", "Content-Length": "0" } });
      if (res.status === 404 || res.status === 410) continue; // the device unsubscribed / app removed: drop it
      keep.push(sub);
      if (res.ok) sent++; else console.error("Push rejected", res.status, (await res.text().catch(() => "")).slice(0, 160));
    } catch (e) { keep.push(sub); console.error("Push failed", String(e)); }
  }
  if (keep.length !== subs.length) await env.SITE_DATA.put(pushKey(userId), JSON.stringify(keep));
  return { sent, removed: subs.length - keep.length, devices: subs.length + ap.devices };
};
// ---- Clean-up only: ID checks were removed; this still wipes any old ID-check row when an account is deleted.
let _verReady = null;
const verEnsure = async (env) => {
  if (!env.DB) return false;
  if (!_verReady) _verReady = env.DB.prepare("CREATE TABLE IF NOT EXISTS id_checks (user_id TEXT PRIMARY KEY, selfie TEXT, idphoto TEXT, status TEXT, at INTEGER, note TEXT)").run().catch((e) => { _verReady = null; throw e; });
  await _verReady; return true;
};

// ---- Steps challenge: biweekly rounds, per-person daily steps (leaders upload the StepUp export; no phone health sync), per-1,000-step pledges for a charity. ----
// Daily rows live in D1 (free plan: 100k writes/day) — an hourly sync per person would blow through KV's 1k writes/day. Rounds are one small KV doc.
let _stepsReady = null;
const stepsEnsure = async (env) => {
  if (!env.DB) return false;
  if (!_stepsReady) _stepsReady = env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS steps_daily (user_id TEXT NOT NULL, day TEXT NOT NULL, steps INTEGER NOT NULL, source TEXT, updated INTEGER, PRIMARY KEY (user_id, day))"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS steps_day ON steps_daily (day)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS step_pledges (id TEXT PRIMARY KEY, round_id TEXT NOT NULL, name TEXT, user_id TEXT, per1000 REAL NOT NULL, cap REAL, at INTEGER)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS step_participants (round_id TEXT NOT NULL, user_id TEXT NOT NULL, at INTEGER, added INTEGER DEFAULT 0, PRIMARY KEY (round_id, user_id))"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS step_sources (user_id TEXT PRIMARY KEY, source TEXT, at INTEGER)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS step_diag (user_id TEXT PRIMARY KEY, at INTEGER, ok INTEGER, msg TEXT)"),
  ]).then(() => env.DB.prepare("ALTER TABLE step_sources ADD COLUMN goal INTEGER").run().catch(() => {})).then(() => env.DB.prepare("ALTER TABLE step_participants ADD COLUMN answers TEXT").run().catch(() => {})).then(() => env.DB.prepare("ALTER TABLE step_participants ADD COLUMN pay TEXT").run().catch(() => {})).catch((e) => { _stepsReady = null; throw e; });
  await _stepsReady;
  return true;
};
const STEP_ROUNDS_KEY = "steprounds", STEP_MAX_PER_DAY = 60000;
const readStepRounds = async (env) => { try { const a = JSON.parse((await env.SITE_DATA.get(STEP_ROUNDS_KEY)) || "[]"); return Array.isArray(a) ? a : []; } catch { return []; } };
const stepsPublished = async (env) => (await env.SITE_DATA.get("steps:public")) === "1";
// 👑 Steps leaders: members the main admin picks. They can see who signed up (name, when, payment method and status) — nothing else.
const readStepLeaders = async (env) => { try { const a = JSON.parse((await env.SITE_DATA.get("steps:leaders")) || "[]"); return Array.isArray(a) ? a.map(String) : []; } catch { return []; } };
const stepPayMethod = (p) => (!p ? "" : p.method || (p.paidVia === "stripe" ? "card" : p.claimed ? "etransfer" : ""));
const stepLeaderList = async (env) => { const out = []; for (const id of await readStepLeaders(env)) { const u = await readUser(env, id); if (u) out.push({ id, name: u.name || "", username: u.username || "" }); } return out; };
const stepsLocked = async (env, request) => !(await stepsPublished(env)) && !(await isAdminRequest(env, request));
const STEPS_HIDDEN_MSG = "The steps challenge isn't available right now";
const stepSignupForm = (f) => { const c = sanitizeCalForm(f); if (!c) return null; if (!isValidDateString(String(c.rsvpBy || ""))) delete c.rsvpBy; delete c.desc; if (c.payment) { delete c.payment.link; if (!c.payment.amount && !c.payment.note && !c.payment.addons && !calPriced(c)) delete c.payment; } return c.fields.length || c.payment || c.rsvpBy ? c : null; }; // steps fees are e-Transfer or Stripe only — never an outside payment link
// A challenge gets one extra day for phones to send their last steps; after that its days are frozen so announced results can't change.
const stepNextDay = (d) => new Date(Date.parse(d + "T12:00:00Z") + 86400000).toISOString().slice(0, 10);
const stepPayRead = (t) => { try { return t ? JSON.parse(t) : null; } catch { return null; } };
const cleanStepRound = (r) => {
  if (!r || !isValidDateString(r.start) || !isValidDateString(r.end) || r.end < r.start) return null;
  let url = ""; try { const u = new URL(String(r.charityUrl || "").trim()); if (u.protocol === "https:") url = u.href.slice(0, 500); } catch {}
  return { id: /^[a-z0-9-]{3,40}$/.test(String(r.id || "")) ? String(r.id) : crypto.randomUUID().slice(0, 8), title: cleanCalText(r.title, 80) || "Steps round", start: r.start, end: r.end,
    charity: cleanCalText(r.charity, 100), charityUrl: url, goal: Math.max(0, Math.min(100000000, Math.round(Number(r.goal) || 0))),
    description: String(r.description || "").replace(/[\x00-\x08\x0b-\x1f\x7f<>]/g, " ").trim().slice(0, 800), mode: r.mode === "invite" ? "invite" : "open", tracker: r.tracker === "stepup" ? "stepup" : "", trackerLink: (() => { try { const u = new URL(String(r.trackerLink || "").trim()); return u.protocol === "https:" ? u.href.slice(0, 500) : ""; } catch { return ""; } })(), capacity: Math.max(0, Math.min(5000, parseInt(r.capacity, 10) || 0)), form: stepSignupForm(r.form), payCard: r.payCard !== false, payEt: r.payEt !== false || r.payCard === false };
};
// The round happening now; else the next one coming up; else the most recent finished one.
const currentStepRound = (rounds, today) => rounds.find((r) => r.start <= today && today <= r.end) || rounds.filter((r) => r.start > today).sort((a, b) => a.start.localeCompare(b.start))[0] || rounds.slice().sort((a, b) => b.end.localeCompare(a.end))[0] || null;
const stepRoundTotals = async (env, round) => {
  const t = await env.DB.prepare("SELECT COALESCE(SUM(d.steps),0) AS s, COUNT(DISTINCT d.user_id) AS p FROM steps_daily d JOIN step_participants q ON q.user_id = d.user_id AND q.round_id = ? WHERE d.day BETWEEN ? AND ?").bind(round.id, round.start, round.end).first();
  const joined = await env.DB.prepare("SELECT COUNT(*) AS n FROM step_participants WHERE round_id = ?").bind(round.id).first();
  const steps = (t && t.s) || 0, people = (t && t.p) || 0;
  const pl = (await env.DB.prepare("SELECT per1000, cap FROM step_pledges WHERE round_id = ?").bind(round.id).all()).results || [];
  let raised = 0; for (const x of pl) { const v = (x.per1000 * steps) / 1000; raised += x.cap ? Math.min(x.cap, v) : v; }
  return { steps, people, participants: (joined && joined.n) || 0, raised: Math.round(raised * 100) / 100, pledges: pl.length };
};
// 💰 Money from sign-up fees (add-ons and card fees not counted): confirmed payments, plus e-Transfers people say they've sent.
const stepPot = async (env, round) => {
  const fee = parseFloat(String(((round.form || {}).payment || {}).amount || "").replace(/[^0-9.]/g, ""));
  const rows = (await env.DB.prepare("SELECT pay FROM step_participants WHERE round_id = ?").bind(round.id).all()).results || [];
  let confirmed = 0, waiting = 0;
  for (const r of rows) { const p = stepPayRead(r.pay); if (!p || p.volunteer || !(p.paid || p.claimed)) continue; const v = Number.isFinite(fee) ? fee : Number(p.total) || 0; if (p.paid) confirmed += v; else waiting += v; }
  const money = (n) => Math.round(n * 100) / 100, total = money(confirmed + waiting);
  return { total, confirmed: money(confirmed), waiting: money(waiting) };
};
// 📲 "Tracked in StepUp" challenges: 4DS only takes sign-ups; the standings are the ones the admin brings over from a StepUp export.
const readStepImport = async (env, id) => { try { const d = JSON.parse((await env.SITE_DATA.get(`steps:board:${id}`)) || "null"); return d && Array.isArray(d.rows) ? d : { rows: [], at: 0 }; } catch { return { rows: [], at: 0 }; } };
// Saving an imported leaderboard (admin or a Steps leader). The one it replaces is kept so the admin can undo a wrong upload.
const saveStepImport = async (env, round, input, by) => {
  const rows = (Array.isArray(input) ? input : []).slice(0, 500).map((x) => ({ name: cleanCalText(x && x.name, 60), steps: Math.round(Number(x && x.steps)) })).filter((x) => x.name && Number.isFinite(x.steps) && x.steps >= 0 && x.steps <= 20000000).sort((a, b) => b.steps - a.steps);
  const old = await readStepImport(env, round.id);
  await env.SITE_DATA.put(`steps:board:${round.id}`, JSON.stringify({ rows, at: Date.now(), by, prev: old.at ? { rows: old.rows, at: old.at, by: old.by || "" } : null }));
  _stepsPublicMemo = { at: 0, data: null };
  return rows.length;
};
const stepRoundBoard = async (env, round) => { // public standings: first name + last initial and the step total, nothing else
  const rows = (await env.DB.prepare("SELECT q.user_id AS user_id, COALESCE(SUM(d.steps),0) AS s FROM step_participants q LEFT JOIN steps_daily d ON d.user_id = q.user_id AND d.day BETWEEN ? AND ? WHERE q.round_id = ? GROUP BY q.user_id ORDER BY s DESC LIMIT 50").bind(round.start, round.end, round.id).all()).results || [], out = [];
  for (const r of rows) { const u = await readUser(env, r.user_id); if (u) out.push({ name: pubName(u.name, u.username), steps: r.s }); }
  return out;
};
// Everyone signed up for a round (first name + last initial), A to Z. Sent to logged-in members and the admin only.
const stepSignedUp = async (env, roundId) => {
  const rows = (await env.DB.prepare("SELECT user_id FROM step_participants WHERE round_id = ?").bind(roundId).all()).results || [], out = [];
  for (const r of rows) { const u = await readUser(env, r.user_id); if (u) out.push({ name: pubName(u.name, u.username), id: r.user_id }); }
  return out.sort((a, b) => a.name.localeCompare(b.name));
};
let _stepsPublicMemo = { at: 0, data: null };
const stepsPublicData = async (env) => {
  if (_stepsPublicMemo.data && Date.now() - _stepsPublicMemo.at < 60000) return _stepsPublicMemo.data;
  const rounds = (await readStepRounds(env)).sort((a, b) => b.start.localeCompare(a.start)), today = bmToronto(); // challenge days are Toronto days (UTC would close a challenge the evening before)
 
  const cur = currentStepRound(rounds, today);
  const data = { round: cur ? { id: cur.id, title: cur.title, description: cur.description || "", mode: cur.mode || "open", start: cur.start, end: cur.end, charity: cur.charity, charityUrl: cur.charityUrl, goal: cur.goal, capacity: cur.capacity || 0, form: calWithComment(cur.form) || null, cardPay: stripeOn(env) && cur.payCard !== false, payEt: cur.payEt !== false, board: await stepRoundBoard(env, cur), status: cur.end < today ? "finished" : cur.start > today ? "upcoming" : "live", finalizing: cur.end < today && today <= stepNextDay(cur.end), ...(await stepRoundTotals(env, cur)) } : null, previous: [] };
  if (data.round && cur.tracker === "stepup") {
    const imp = await readStepImport(env, cur.id);
    Object.assign(data.round, { tracker: "stepup", trackerLink: cur.trackerLink || "", boardAt: imp.at, board: imp.rows.slice(0, 100).map((x) => ({ name: pubName(x.name, "Member"), steps: x.steps })), steps: imp.rows.reduce((t, x) => t + x.steps, 0), people: imp.rows.length });
  }
  for (const r of rounds.filter((x) => cur && x.id !== cur.id && x.end < today).slice(0, 6)) data.previous.push({ title: r.title, start: r.start, end: r.end, charity: r.charity, ...(await stepRoundTotals(env, r)) });
  _stepsPublicMemo = { at: Date.now(), data };
  return data;
};
// ---- Badminton (merged in from the old Supabase "ladies-badminton" site). Rows are stored as the original JSON so the points logic ports unchanged; `uid` links a player to a 4DS account. ----
// PHONE INDEX: KV `phoneidx:<last-10-digits>` -> [user ids]. Logging in by phone used to scan EVERY account (17 s); now it's two reads. Kept up to date by writeUser; rebuilt by the daily cron / on first use.
const phoneIdxKey = (d) => `phoneidx:${d}`;
const phoneIndexAdd = async (env, digits, userId) => {
  try { const cur = JSON.parse((await env.SITE_DATA.get(phoneIdxKey(digits))) || "[]"); const list = Array.isArray(cur) ? cur : []; if (!list.includes(userId)) { list.push(userId); await env.SITE_DATA.put(phoneIdxKey(digits), JSON.stringify(list.slice(-5))); } } catch {}
};
const rebuildPhoneIndex = async (env) => {
  let n = 0; for (const u of await listAllUsers(env)) { const d = bmDigits(u.phone); if (d.length >= 7) { await phoneIndexAdd(env, d, u.id); n++; } }
  await env.SITE_DATA.put("phoneidx:built", String(Date.now())); return n;
};
const usernameForPhone = async (env, digits, ctx) => {
  const raw = await env.SITE_DATA.get(phoneIdxKey(digits));
  if (!raw) { // not indexed: if the index was never built, build it in the background (the next try works)
    if (ctx && !(await env.SITE_DATA.get("phoneidx:built"))) ctx.waitUntil(rebuildPhoneIndex(env).catch(() => {}));
    return "";
  }
  let ids = []; try { ids = JSON.parse(raw); } catch {}
  const hits = []; for (const id of ids) { const u = await readUser(env, id); if (u && bmDigits(u.phone) === digits && u.username && !hits.includes(u.username)) hits.push(u.username); }
  return hits.length === 1 ? hits[0] : hits.length > 1 ? "ambiguous" : "";
};
const BM_TABLES = { players: "bm_players", games: "bm_games", attendance: "bm_attendance", past_points: "bm_past", session_rsvps: "bm_rsvps", tournament_interest: "bm_interest" };
let _bmReady = null;
const bmEnsure = async (env) => {
  if (!env.DB) return false;
  if (!_bmReady) _bmReady = env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS bm_players (id TEXT PRIMARY KEY, uid TEXT, data TEXT NOT NULL)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS bm_players_uid ON bm_players (uid)"),
    ...["bm_games", "bm_attendance", "bm_past", "bm_rsvps", "bm_interest"].map((t) => env.DB.prepare(`CREATE TABLE IF NOT EXISTS ${t} (id TEXT PRIMARY KEY, day TEXT, data TEXT NOT NULL)`)),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS bm_meta (k TEXT PRIMARY KEY, v TEXT)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS bm_files (path TEXT PRIMARY KEY, ctype TEXT, b64 TEXT NOT NULL, at INTEGER)"),
  ]).catch((e) => { _bmReady = null; throw e; });
  await _bmReady;
  return true;
};
// ---- Badminton compatibility layer: the ORIGINAL badminton app runs on 4DS (public/badminton.html + bm-shim.js, a stand-in for the Supabase client).
// Tables hold the original JSON rows; this layer re-creates the old row-level rules (owner / coach / member / iPad kiosk). ----
const isAdminRequest = async (env, request) => {
  const m = (request.headers.get("Cookie") || "").match(/(?:^|;\s*)session=([^;]+)/), tok = m ? m[1] : null;
  if (!tok) return false;
  const raw = await env.SITE_DATA.get(`session:${tok}`); if (!raw) return false;
  try { const sess = JSON.parse(raw); return !(sess.expiresAt && Date.now() > sess.expiresAt); } catch { return false; }
};
// A 4DS CLUB ADMIN of the Badminton club is the badminton coach too (same account, no separate login).
const bmLeadIsCoach = async (env, request) => {
  const m = (request.headers.get("Cookie") || "").match(/(?:^|;\s*)leadsession=([^;]+)/); if (!m) return false;
  try {
    const sess = JSON.parse((await env.SITE_DATA.get(`leadsession:${m[1]}`)) || "null"); if (!sess || (sess.expiresAt && Date.now() > sess.expiresAt)) return false;
    const rec = JSON.parse((await env.SITE_DATA.get(`clublead:${sess.username}`)) || "null"); return !!rec && Array.isArray(rec.clubs) && rec.clubs.includes("club-badminton");
  } catch { return false; }
};
// ---- matching old badminton players to 4DS accounts (by name + phone), and merging duplicate players ----
const bmLetters = (t) => String(t || "").toLowerCase().normalize("NFKD").replace(/[^a-z\s]/g, " ").replace(/\s+/g, " ").trim();
const bmParts = (name) => { const t = bmLetters(name).split(" ").filter(Boolean); return { first: t[0] || "", last: t.length > 1 ? t[t.length - 1] : "" }; };
// 0..1.5: first names must agree; last name full match / same initial adds; a shared phone number (last 7 digits) is decisive.
const bmScore = (a, b, phoneA, phoneB) => {
  const x = bmParts(a), y = bmParts(b); let sc = 0;
  const pa = bmDigits(phoneA).slice(-7), pb = bmDigits(phoneB).slice(-7);
  if (pa.length === 7 && pa === pb) sc += 1;
  if (x.first && x.first === y.first) { sc += 0.5; if (x.last && y.last) { if (x.last === y.last) sc += 0.5; else if (x.last[0] === y.last[0] && (x.last.length === 1 || y.last.length === 1)) sc += 0.4; else sc -= 0.2; } } // (a different last name is only a weak hint — e.g. a maiden name — so same-first-name accounts are still offered, never pre-selected)
  return sc;
};
const bmMerge = async (env, keepId, dropId) => {
  const rows = await bmLoadRows(env, "players", true), keep = rows.find((r) => r.id === keepId), drop = rows.find((r) => r.id === dropId);
  if (!keep || !drop || keepId === dropId) return false;
  const kn = keep.row.full_name || keep.row.name, idents = new Set([drop.row.id, drop.row.name, drop.row.nickname, drop.row.full_name].filter(Boolean).map(String));
  const stmts = [];
  for (const g of await bmLoadRows(env, "games", true)) {
    let changed = false; const row = { ...g.row };
    for (const f of ["winners", "losers"]) {
      let arr = Array.isArray(row[f]) ? row[f] : (() => { try { const j = JSON.parse(row[f]); return Array.isArray(j) ? j : null; } catch { return null; } })(); if (!arr) continue;
      const mapped = arr.map((v) => idents.has(String(v)) ? (String(v) === String(drop.row.id) ? keep.row.id : kn) : v);
      const uniq = mapped.filter((v, i) => mapped.indexOf(v) === i); if (JSON.stringify(uniq) !== JSON.stringify(arr)) { row[f] = typeof g.row[f] === "string" ? JSON.stringify(uniq) : uniq; changed = true; }
    }
    if (changed) stmts.push(bmSaveStmt(env, "games", g.id, row, null));
  }
  const seen = new Set();
  for (const key of ["attendance", "past_points", "session_rsvps", "tournament_interest"]) for (const r of await bmLoadRows(env, key, true)) {
    if (r.row.player_id !== drop.row.id && r.row.player_id !== keep.row.id) continue;
    const moved = { ...r.row, player_id: keep.row.id, ...(r.row.username && drop.row.username && r.row.username === drop.row.username ? { username: keep.row.username } : {}) };
    const dk = `${key}|${moved.player_id}|${moved.session_date || ""}|${moved.week_number || ""}${key === "past_points" ? "|" + (moved.points || 0) : ""}`;
    if (seen.has(dk) && key !== "past_points") { stmts.push(env.DB.prepare(`DELETE FROM ${BM_TBL[key]} WHERE id = ?`).bind(r.id)); continue; }
    seen.add(dk); if (r.row.player_id === drop.row.id) stmts.push(bmSaveStmt(env, key, r.id, moved, null));
  }
  const merged = { ...drop.row, ...keep.row };
  for (const k of ["avatar_url", "level", "phone", "username", "nickname"]) if (!keep.row[k] && drop.row[k]) merged[k] = drop.row[k];
  if (drop.row.date_joined && (!keep.row.date_joined || drop.row.date_joined < keep.row.date_joined)) merged.date_joined = drop.row.date_joined;
  merged.id = keep.row.id;
  stmts.push(bmSaveStmt(env, "players", keep.id, merged, keep.uid || drop.uid || null), env.DB.prepare("DELETE FROM bm_players WHERE id = ?").bind(drop.id));
  for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
  return true;
};
// A voted-on IDEA (the vote bubble on the calendar) and the real EVENT it turned into are the same activity: same day, same club, similar name ("Go karting" ≈ "Go-Karting Night").
const actWords = (t) => String(t || "").toLowerCase().normalize("NFKD").replace(/[^a-z\s]/g, " ").split(/\s+/).filter((w) => w.length >= 3 && !["the", "and", "night", "day", "club", "event", "trip", "activity", "evening", "meet", "meetup", "hangout", "for", "our", "at"].includes(w));
const sameActivity = (a, b) => {
  const x = actWords(a), y = actWords(b); if (!x.length || !y.length) return false;
  const jx = x.join(""), jy = y.join(""); if (jx === jy || jx.includes(jy) || jy.includes(jx)) return true; // "go karting" vs "gokarting"
  return x.some((w) => w.length >= 4 && y.some((v) => v.length >= 4 && (v.includes(w) || w.includes(v) || (w.length >= 5 && v.length >= 5 && w.slice(0, 4) === v.slice(0, 4))))); // ("karting" ≈ "karts")
};
// Delete a person and everything tied to their account (used by "Delete my account" in the app; Apple requires it).
const eraseUserEverywhere = async (env, user) => {
  const userId = user.id;
  for (const clubId of await clubIdList(env)) { const ids = await readClubMemberIds(env, clubId); if (ids.includes(userId)) await writeClubMemberIds(env, clubId, ids.filter((id) => id !== userId)); }
  for (const k of (await env.SITE_DATA.list({ prefix: "joinreq:" })).keys) if (k.name.split(":")[2] === userId) await env.SITE_DATA.delete(k.name);
  await deleteIaDoc(env, `m:${userId}`); _ideaAvailMemo = { at: 0, people: null };
  await env.SITE_DATA.delete(pushKey(userId));
  for (const sid of Object.keys(SQUAD_TITLES)) { await writeSquadMemberIds(env, sid, (await readSquadMemberIds(env, sid)).filter((x) => x !== userId)); await env.SITE_DATA.delete(squadReqKey(sid, userId)); }
  try { // club events: RSVPs, interest and their form answers
    const cal = await readClubCal(env); let changed = false;
    for (const e of cal) { const n = (e.rsvps || []).length, i = (e.interest || []).length; e.rsvps = (e.rsvps || []).filter((r) => r.id !== userId); if (e.interest) e.interest = e.interest.filter((x) => x.id !== userId); if (e.rsvps.length !== n || (e.interest || []).length !== i) changed = true;
      if (e.form) { const m = await readForm(env, e.id); if (m[userId]) { delete m[userId]; await writeForm(env, e.id, m); } } }
    if (changed) await writeClubCal(env, cal);
  } catch {}
  if (env.DB) { try { await verEnsure(env); await env.DB.prepare("DELETE FROM id_checks WHERE user_id = ?").bind(userId).run(); } catch {} }
  if (env.DB) await receiptDrop(env, userId).catch((e) => console.error("receipts", String(e)));
  if (env.DB) { try { // steps + badminton: their step rows and pledges go; their badminton games stay as an anonymous "Former player" so other people's scores don't change
    await stepsEnsure(env); await env.DB.batch([env.DB.prepare("DELETE FROM steps_daily WHERE user_id = ?").bind(userId), env.DB.prepare("DELETE FROM step_pledges WHERE user_id = ?").bind(userId)]);
    await bmEnsure(env); const pr = await env.DB.prepare("SELECT id, data FROM bm_players WHERE uid = ?").bind(userId).first();
    if (pr) { const d = JSON.parse(pr.data); await env.DB.prepare("UPDATE bm_players SET uid = NULL, data = ? WHERE id = ?").bind(JSON.stringify({ id: d.id, name: "Former player", full_name: "Former player", level: d.level || null, active: false, date_joined: d.date_joined || "" }), pr.id).run(); }
  } catch {} }
  const dg = bmDigits(user.phone); if (dg.length >= 7) { try { const cur = JSON.parse((await env.SITE_DATA.get(phoneIdxKey(dg))) || "[]").filter((x) => x !== userId); await env.SITE_DATA.put(phoneIdxKey(dg), JSON.stringify(cur)); } catch {} }
  await releaseUsername(env, user.username);
  await deleteUser(env, userId); // their login stops working because the user no longer exists
};
// ---- KV WRITES ARE THE SCARCE THING (free plan: 1,000/day). "Last seen", login time and login-attempt counters used to be KV writes on every visit/login; they now live in D1 (100k writes/day). ----
let _seenReady = null;
const seenEnsure = async (env) => {
  if (!env.DB) return false;
  if (!_seenReady) _seenReady = env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS member_seen (user_id TEXT PRIMARY KEY, login_at INTEGER, seen_at INTEGER)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS rate_limits (k TEXT PRIMARY KEY, n INTEGER NOT NULL, exp INTEGER NOT NULL)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS device_tokens (token TEXT PRIMARY KEY, user_id TEXT NOT NULL, platform TEXT, at INTEGER)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS device_tokens_user ON device_tokens (user_id)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS badge_counts (user_id TEXT PRIMARY KEY, n INTEGER NOT NULL DEFAULT 0)"),
  ]).catch((e) => { _seenReady = null; throw e; });
  await _seenReady; return true;
};
const _touched = new Map();
const touchMember = async (env, userId, login) => {
  try {
    if (!(await seenEnsure(env))) return false;
    if (!login && Date.now() - (_touched.get(userId) || 0) < 600000) return true; // at most every 10 min per person per server instance
    _touched.set(userId, Date.now()); const now = Date.now();
    await env.DB.prepare("INSERT INTO member_seen (user_id, login_at, seen_at) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET seen_at = excluded.seen_at" + (login ? ", login_at = excluded.login_at" : "")).bind(userId, login ? now : 0, now).run();
    return true;
  } catch { return false; }
};
const seenMap = async (env) => { const m = new Map(); try { if (await seenEnsure(env)) for (const r of (await env.DB.prepare("SELECT user_id, login_at, seen_at FROM member_seen").all()).results || []) m.set(r.user_id, { login: r.login_at || 0, seen: r.seen_at || 0 }); } catch {} return m; };
const seenOf = (m, u) => ({ lastLoginAt: Math.max(u.lastLoginAt || 0, (m.get(u.id) || {}).login || 0), lastSeenAt: Math.max(u.lastSeenAt || 0, (m.get(u.id) || {}).seen || 0) });
// attempt counters: returns the NEW count for this key (D1), or null when D1 isn't available
// Brute-force guard for the main admin password (one shared secret = the keys to everything): at most 15 tries per connection per hour.
const adminLoginBlocked = async (env, request) => { const ip = request.headers.get("CF-Connecting-IP") || "unknown"; const n = await rateTouch(env, `adminlogin:ip:${ip}:${Math.floor(Date.now() / 3600000)}`, 3700); return n !== null && n > 15; };
const rateTouch = async (env, key, ttlSec) => { try { if (!(await seenEnsure(env))) return null; const r = await env.DB.prepare("INSERT INTO rate_limits (k, n, exp) VALUES (?, 1, ?) ON CONFLICT(k) DO UPDATE SET n = CASE WHEN exp < ? THEN 1 ELSE n + 1 END, exp = CASE WHEN exp < ? THEN excluded.exp ELSE exp END RETURNING n").bind(key, Date.now() + ttlSec * 1000, Date.now(), Date.now()).first(); return r ? r.n : null; } catch { return null; } };
// The four former squads are community groups (WhatsApp chat + events), NOT idea/vote/availability clubs: they never count towards who's "waiting to vote" or whose availability is shown.
const COMMUNITY_CLUBS = new Set(["club-quran", "club-badminton", "club-cowork", "club-steps"]);
const BM_OWNER_ID = "a517d9bd-bc9c-4e59-b36d-503747621aa4", BM_COACH_EMAIL = "coach@4dasistas.ca", BM_BADMINTON_CLUB = "club-badminton";
const BM_TBL = { players: "bm_players", games: "bm_games", attendance: "bm_attendance", past_points: "bm_past", session_rsvps: "bm_rsvps", tournament_interest: "bm_interest" };
const bmToronto = (d = new Date()) => d.toLocaleDateString("en-CA", { timeZone: "America/Toronto" });
const bmWeekIdOf = (day) => { const x = new Date(day + "T12:00:00Z"), n = x.getUTCDay(); x.setUTCDate(x.getUTCDate() + (n === 0 ? -6 : 1 - n)); return x.toISOString().slice(0, 10); };
// D1 COST GUARD: the badminton app polls /api/bm/q and every call re-read whole tables (~16k reads/day of bm_games alone = 91% of the free
// 5M rows_read/day). Reads now share a short per-isolate cache (concurrent callers share one query); any write clears it. NEVER bypass this
// for read-only hot paths; writes pass fresh=true so they always merge into the latest rows.
const _bmCache = new Map(); const BM_CACHE_MS = 30000;
const bmCacheClear = () => _bmCache.clear();
const bmLoadRows = async (env, key, fresh) => {
  const hit = _bmCache.get(key);
  if (!fresh && hit && Date.now() - hit.at < BM_CACHE_MS) return hit.p.then((o) => o.map((x) => ({ ...x, row: { ...x.row } })));
  const p = (async () => {
    const res = (await env.DB.prepare(key === "players" ? "SELECT id, uid, data FROM bm_players" : `SELECT id, data FROM ${BM_TBL[key]}`).all()).results || [];
    const out = []; for (const r of res) { try { out.push({ id: r.id, uid: r.uid || null, row: JSON.parse(r.data) }); } catch {} }
    return out;
  })();
  _bmCache.set(key, { at: Date.now(), p }); p.catch(() => _bmCache.delete(key));
  return p.then((o) => o.map((x) => ({ ...x, row: { ...x.row } })));
};
const bmSaveStmt = (env, key, id, row, uid) => (bmCacheClear(), key === "players")
  ? env.DB.prepare("INSERT OR REPLACE INTO bm_players (id, uid, data) VALUES (?, ?, ?)").bind(id, uid ?? null, JSON.stringify(row))
  : env.DB.prepare(`INSERT OR REPLACE INTO ${BM_TBL[key]} (id, day, data) VALUES (?, ?, ?)`).bind(id, bmDay(row), JSON.stringify(row));
// The badminton player row for a 4DS member: the imported one (matched by phone) or a fresh one created on first use.
const bmPlayerFor = async (env, user) => {
  const row = await env.DB.prepare("SELECT id, data FROM bm_players WHERE uid = ?").bind(user.id).first();
  if (row) return { id: row.id, data: JSON.parse(row.data) };
  const digits = bmDigits(user.phone);
  if (digits.length >= 7) { // an older player row with the same phone and first name is the same person: link it instead of making a double
    const first = (n) => String(n || "").trim().toLowerCase().split(/[\s.]+/)[0];
    for (const r of (await env.DB.prepare("SELECT id, data FROM bm_players WHERE uid IS NULL").all()).results || []) {
      let d; try { d = JSON.parse(r.data); } catch { continue; }
      if (bmDigits(d.phone || d.username) === digits && first(d.full_name || d.name) === first(user.name)) { await env.DB.prepare("UPDATE bm_players SET uid = ? WHERE id = ? AND uid IS NULL").bind(user.id, r.id).run(); bmCacheClear(); return { id: r.id, data: d }; }
    }
  }
  const data = { id: `u:${user.id}`, name: firstNameOnly(user.name), full_name: user.name, username: digits, phone: digits, level: null, active: true, date_joined: bmToronto() };
  await env.DB.prepare("INSERT OR IGNORE INTO bm_players (id, uid, data) VALUES (?, ?, ?)").bind(data.id, user.id, JSON.stringify(data)).run();
  bmCacheClear();
  return { id: data.id, data };
};
// The iPad kiosk: every leaderboard group, the main one included
// ("league") has its own kiosk password, set by the main admin and stored hashed in KV bm:lgkey:<id>.
const bmKioskNorm = (k) => String(k || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
// A leaderboard's game nights: the dates typed in + (if it repeats) every week from "from" to "until" (or a year), minus skipped ones.
const bmLeagueDates = (l) => {
  const out = new Set((l.dates || []).filter(Boolean)), r = l.repeat;
  if (r && /^\d{4}-\d{2}-\d{2}$/.test(r.from || "")) {
    const d = new Date(r.from + "T12:00:00Z"), end = /^\d{4}-\d{2}-\d{2}$/.test(r.until || "") ? r.until : new Date(d.getTime() + 365 * 86400000).toISOString().slice(0, 10);
    for (let i = 0; i < 60; i++) { const k = d.toISOString().slice(0, 10); if (k > end) break; out.add(k); d.setUTCDate(d.getUTCDate() + 7); }
  }
  const skip = new Set(l.skip || []); return [...out].filter((x) => !skip.has(x)).sort();
};
// Three ways to rank a tournament. Fixed-rotation ones default to win %, everything else to the original game-points system.
const bmScoring = (l) => ["winpct", "points", "margin"].includes(l && l.scoring) ? l.scoring : l && l.rotation ? "winpct" : "points";
const bm12h = (t) => { const m = String(t || "").match(/^(\d{1,2}):(\d{2})$/); if (!m) return ""; const h = +m[1]; return `${h % 12 || 12}${m[2] === "00" ? "" : ":" + m[2]}${h < 12 ? "am" : "pm"}`; };
const bmEventTime = (l) => { const a = bm12h(l.start), b = bm12h(l.end); return a ? (b ? `${a} – ${b}` : a) : ""; };
const bmNewEvent = (all, l, date, extra) => { const ev = { id: crypto.randomUUID(), clubId: BM_BADMINTON_CLUB, clubIds: [BM_BADMINTON_CLUB], title: String(l.name || "Badminton").slice(0, 80), date, time: bmEventTime(l), place: l.place || "", desc: l.caption || "", capacity: 0, rsvps: [], at: Date.now(), bmLeague: l.id, ...(extra || {}) }; ev.slug = calMakeSlug(all, ev); return ev; };
// Saving a leaderboard's dates keeps the calendar (4DS calendar + main calendar show the same club events) in step. Only what changed in this save is touched, and an event somebody signed up for is never deleted.
const bmSyncCalendar = async (env, before, after) => {
  const today = bmToronto(), all = await readClubCal(env), out = { added: 0, updated: 0, removed: 0, kept: [] };
  const isBm = (e) => calClubs(e).includes(BM_BADMINTON_CLUB), drop = new Set();
  const busy = async (e) => (e.rsvps || []).length > 0 || !!(await docGet(env, calFormKey(e.id)));
  const remove = async (e) => { if (await busy(e)) { out.kept.push(e.date); return; } drop.add(e.id); out.removed++; };
  const future = (l) => (l && !l.finished ? bmLeagueDates(l).filter((d) => d >= today) : []);
  for (const l of after) {
    const old = before.find((x) => x.id === l.id), now = future(l), was = future(old);
    const datesChanged = now.join() !== was.join(), meta = !!old && ["name", "start", "end", "place"].some((k) => String(old[k] || "") !== String(l[k] || ""));
    if (l.id === "main") { // Thursday Rallies already live on the calendar as "ISNA Rallies": add new dates, take away removed ones
      if (!datesChanged) continue;
      const rallies = () => all.filter((e) => isBm(e) && !drop.has(e.id) && !e.bmSignup && /^isna rallies$/i.test(String(e.title || "").trim()));
      for (const d of now.filter((x) => !was.includes(x))) {
        if (rallies().some((e) => e.date === d)) continue;
        const t = rallies().sort((a, b) => String(b.date).localeCompare(String(a.date)))[0];
        const c = t ? { ...JSON.parse(JSON.stringify(t)), id: crypto.randomUUID(), date: d, endDate: "", rsvps: [], at: Date.now(), bmLeague: "main" } : bmNewEvent(all, { ...l, name: "ISNA Rallies" }, d);
        if (t) { delete c.slug; delete c.oldSlugs; delete c.editToken; c.slug = calMakeSlug(all, c); }
        all.push(c); out.added++;
      }
      if (bmLeagueDates(l).length) for (const d of was.filter((x) => !now.includes(x))) for (const e of rallies().filter((x) => x.date === d)) await remove(e);
      continue;
    }
    if (!datesChanged && !meta) continue;
    const mine = all.filter((e) => e.bmLeague === l.id && !e.bmSignup && e.date >= today);
    for (const d of now) {
      let e = mine.find((x) => x.date === d) || all.find((x) => isBm(x) && !x.bmSignup && !x.bmLeague && x.date === d && String(x.title || "").trim().toLowerCase() === String(l.name || "").trim().toLowerCase());
      if (!e) { all.push(bmNewEvent(all, l, d)); out.added++; continue; }
      e.bmLeague = l.id;
      if (meta) { e.title = String(l.name || e.title).slice(0, 80); e.time = bmEventTime(l); e.place = l.place || ""; out.updated++; }
    }
    for (const e of mine.filter((x) => !now.includes(x.date))) await remove(e);
  }
  for (const old of before.filter((o) => o.id !== "main" && !after.some((l) => l.id === o.id))) for (const e of all.filter((x) => x.bmLeague === old.id && !x.bmSignup && x.date >= today)) await remove(e);
  if (out.added || out.updated || out.removed) await writeClubCal(env, all.filter((e) => !drop.has(e.id)));
  return out;
};
// A tournament has game nights AND a sign-up form (its own event). Calendars show only the nights; tapping a night opens the sign-up.
const bmCalLinks = async (env, all) => {
  const out = new Map(), today = bmToronto();
  for (const l of await bmReadLeagues(env)) {
    if (!l.signupEvent || l.finished || l.id === "main") continue;
    const s = all.find((e) => e.id === l.signupEvent), nights = all.filter((e) => e.bmLeague === l.id && !e.bmSignup && e.id !== l.signupEvent);
    if (!s || !s.form || !nights.length) continue; // no form yet: nothing to send people to
    out.set(s.id, { calHide: true });
    for (const n of nights) if (n.date >= today) out.set(n.id, { goto: s.id });
  }
  return out;
};
const bmReadLeagues = async (env) => { try { const l = JSON.parse((await env.SITE_DATA.get("bm:leagues")) || "[]"); return Array.isArray(l) ? l : []; } catch { return []; } };
const bmKioskLeague = async (env, key) => {
  const k = bmKioskNorm(key); if (!k) return null;
  for (const l of [{ id: "main" }, ...(await bmReadLeagues(env)).filter((x) => x.id !== "main")]) { const h = await env.SITE_DATA.get(`bm:lgkey:${l.id}`); if (h && h === (await sha256Hex(`bmlg:${l.id}:${k}`))) return l.id; }
  return null;
};
const bmKioskOk = async (env, key) => !!(await bmKioskLeague(env, key));
const BM_HEARTS = ["❤️", "🧡", "💛", "💚", "💙", "💜", "🩷", "🤎"];
const bmDigits = (p) => { const d = String(p || "").replace(/\D/g, ""); return d.length === 11 && d[0] === "1" ? d.slice(1) : d; };
const bmDay = (r) => String((r && (r.session_date || r.played_at || r.day || r.date || r.created_at)) || "").slice(0, 10);
const bmRowId = async (table, r, i) => String((r && r.id) || (await sha256Hex(table + JSON.stringify(r) + i)).slice(0, 24));
// ---- Squads (separate from clubs): same member accounts, their own membership lists, requests and PRIVATE invite links ----
const SQUAD_TITLES = { quran: "Quran", badminton: "Badminton", cowork: "Cowork", steps: "Steps" };
// Squads no longer exist: each became a club (data/clubs.json). The old squad member lists are kept ONLY so existing members can confirm they want to stay (the /stay page).
const SQUAD_TO_CLUB = { quran: "club-quran", badminton: "club-badminton", cowork: "club-cowork", steps: "club-steps" };
const legacySquadClubsOf = async (env, uid) => { const out = []; for (const sid of Object.keys(SQUAD_TITLES)) if ((await readSquadMemberIds(env, sid)).includes(uid)) out.push(SQUAD_TO_CLUB[sid]); return out; };
const squadMembersKey = (id) => `squadmembers:${id}`;
const squadReqKey = (id, uid) => `squadreq:${id}:${uid}`;
const squadLinkKey = (id) => `squadlink:${id}`;
const readSquadMemberIds = async (env, id) => { try { return JSON.parse((await env.SITE_DATA.get(squadMembersKey(id))) || "[]"); } catch { return []; } };
const writeSquadMemberIds = (env, id, ids) => env.SITE_DATA.put(squadMembersKey(id), JSON.stringify(ids));
// Club leaders' email addresses are PRIVATE (their own KV key — never in the public clubs file): they get an email when someone asks to join their club.
const LEADER_EMAILS_KEY = "clubleaderemails";
const readLeaderEmails = async (env) => { try { const o = JSON.parse((await env.SITE_DATA.get(LEADER_EMAILS_KEY)) || "{}"); return o && typeof o === "object" ? o : {}; } catch { return {}; } };
const notifyAdminOfJoinRequest = (env, ctx, user, club, req) => {
  if (!env.RESEND_API_KEY) return;
  const origin = env.SITE_ORIGIN || "https://4dasistas.ca";
  const f = user.form || {};
  const picks = Array.isArray(f.ranked) && f.ranked.length ? `<p style="margin:0 0 6px"><strong>Their picks:</strong> ${f.ranked.slice(0, 30).map((c, i) => `${i + 1}. ${escapeHtml(c)}`).join(" &nbsp; ")}</p>` : "";
  const part = ({ emoji: "🙋‍♀️", title: "New club join request", preheader: `${user.name} → ${club.title}`,
    body: `<p style="margin:0 0 6px"><strong>${escapeHtml(user.name)}</strong> <span style="color:#776867">@${escapeHtml(user.username)}</span> asked to join</p><p style="margin:0 0 14px">${emailChip(escapeHtml(club.title))}</p>${user.phone ? `<p style="margin:0 0 6px">📞 ${escapeHtml(user.phone)}</p>` : ""}${picks}${(req && req.why) ? emailNote(`<div style="font-size:12px;opacity:.8;margin-bottom:2px">💬 Why they like this club</div>${escapeHtml(String(req.why).slice(0, 500)).replace(/\n/g, "<br>")}<div style="margin-top:8px">✅ Says they can commit for the next month</div>`) : ""}${f.why ? emailNote(`<div style="font-size:12px;opacity:.8;margin-bottom:2px">💬 What they wrote</div>${escapeHtml(String(f.why).slice(0, 400)).replace(/\n/g, "<br>")}`) : ""}<p style="margin:16px 0 4px">${emailBtn(origin + "/#/admin", "Review the request →")}</p>`,
    footer: "Accept or decline under 🏛️ Clubs → Notifications on your admin page." });
  const subject = `Join request: ${user.name} → ${club.title}`, from = env.FROM_EMAIL || "4DASISTAS <updates@4dasistas.ca>";
  const html = emailShell(env, part);
  queueClubDaily(env, ctx, user, { club: club.title, why: req && req.why });
  ctx.waitUntil((async () => {
    const mine = ((await readLeaderEmails(env))[club.id] || []).filter((e) => String(e).toLowerCase() !== String(env.ADMIN_NOTIFY_EMAIL || "").toLowerCase());
    for (const to of mine.slice(0, 5)) await postResend(env, { from, to: [to], subject, html }).then(async (r) => { if (!r.ok) console.error("Resend rejected leader notification", r.status, (await r.text()).slice(0, 200)); }).catch((e) => console.error("Resend leader email failed", String(e)));
  })());
};

// ---- Global username uniqueness index (username -> userId) ----
const usernameKey = (username) => `username:${username}`;

const findUserIdByUsername = async (env, username) => env.SITE_DATA.get(usernameKey(username));

const reserveUsername = async (env, username, userId) => {
  await env.SITE_DATA.put(usernameKey(username), userId);
};

const releaseUsername = async (env, username) => {
  await env.SITE_DATA.delete(usernameKey(username));
};

// ---- Duplicate accounts ----
// How two people are compared everywhere on 4DS: "exact" = same full name, "short" = same first name and one last name is just the start (or initial) of the other, "first" = one of them only has a first name.
const personWords = (n) => String(n || "").normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, "").trim().split(/\s+/).filter(Boolean);
const nameMatch = (a, b) => { const x = personWords(a), y = personWords(b); if (!x.length || !y.length) return ""; if (x.join("") === y.join("")) return "exact"; if (x[0] !== y[0]) return ""; if (x.length === 1 || y.length === 1) return "first"; const p = x[x.length - 1], q = y[y.length - 1]; return p !== q && (p.startsWith(q) || q.startsWith(p)) ? "short" : ""; };
const personPhone = (u) => { const d = bmDigits(u.phone); return d.length >= 7 ? d.slice(-10) : ""; }, personEmail = (u) => String(u.email || "").toLowerCase().trim();
const contactSame = (a, b) => !!(personPhone(a) && personPhone(a) === personPhone(b)) || !!(personEmail(a) && personEmail(a) === personEmail(b));
const contactClash = (a, b) => !contactSame(a, b) && !!((personPhone(a) && personPhone(b)) || (personEmail(a) && personEmail(b)));
const usedAccounts = async (env) => new Map((((await env.DB.prepare("SELECT user_id AS id, MAX(COALESCE(seen_at, 0), COALESCE(login_at, 0)) AS at FROM member_seen").all().catch(() => ({}))).results) || []).map((r) => [r.id, r.at]));
// Called before ANY new account is made. used = this person already has an account they use (don't make another); spare = copies nobody ever logged in to (folded into the new one).
const findSamePerson = async (env, who) => {
  const seen = await env.DB.prepare("SELECT user_id AS id FROM member_seen").all().then((r) => new Set((r.results || []).map((x) => x.id))).catch(() => new Set()), hits = [];
  for (const u of await listAllUsers(env)) { if (!u || !u.name) continue; const m = nameMatch(u.name, who.name), c = contactSame(u, who); if (m === "exact" || (m && c)) hits.push({ u, c, exact: m === "exact", used: seen.has(u.id) || !!u.lastLoginAt }); }
  return { used: hits.find((h) => h.used && h.c) || hits.find((h) => h.used), spare: hits.filter((h) => !h.used && !contactClash(h.u, who)).map((h) => h.u), any: (hits.find((h) => h.used) || hits[0] || {}).u || null };
};
const sameAccountMsg = (h) => (h.c ? `You already have an account, ${h.u.name}. Log in with ${h.u.username ? `“${h.u.username}”` : "your phone number"} and your PIN. If you forgot it, tap “Forgot your PIN?”` : `There's already an account for ${h.u.name}. Please log in instead. If that's not you, message an admin on Instagram and they'll set you up.`);
// Only one account is created at a time, so a double tap (or an import running twice) can't make two.
const oneAccountAtATime = (env, fn) => calWithLock(env, "accounts", fn);
const foldSpares = (env, ctx, userId, spares) => { if (spares.length) ctx.waitUntil((async () => { const keep = await readUser(env, userId); if (keep) await mergeAccounts(env, [{ keep, drops: spares, used: false }]); })().catch((e) => console.error("fold spare accounts", String(e && e.stack || e)))); };
const DUPES_NO = "dupes:different", pairKey = (a, b) => [a, b].sort().join("|");
const readDupesNo = async (env) => { try { return JSON.parse((await env.SITE_DATA.get(DUPES_NO)) || "[]"); } catch { return []; } };
// groups = same full name and nothing that disagrees (safe to merge). maybe = pairs only the admin can judge, minus the ones she said are different people.
const keepApart = async (env, id, others) => { const no = await readDupesNo(env), add = others.filter((x) => x && x !== id).map((x) => pairKey(id, x)).filter((k) => !no.includes(k)); if (add.length) await env.SITE_DATA.put(DUPES_NO, JSON.stringify([...no, ...add].slice(-1000))); };
const findDupes = async (env) => {
  const users = (await listAllUsers(env)).filter((u) => u && u.name && personWords(u.name).length), seen = await usedAccounts(env), by = new Map();
  const bm = new Set((((await env.DB.prepare("SELECT uid AS id FROM bm_players WHERE uid IS NOT NULL").all().catch(() => ({}))).results) || []).map((r) => r.id));
  const score = (u) => (seen.has(u.id) ? 1e14 + (seen.get(u.id) || 0) : 0) + (u.photo ? 20 : 0) + (personEmail(u) ? 10 : 0) + (bm.has(u.id) ? 8 : 0) + (personPhone(u) ? 4 : 0) + (u.username ? 2 : 0), byUse = (a, b) => score(b) - score(a) || (a.createdAt || 0) - (b.createdAt || 0);
  for (const u of users) { const k = personWords(u.name).join(""); by.set(k, [...(by.get(k) || []), u]); }
  const groups = [], gone = new Set(), no = new Set(await readDupesNo(env));
  for (const l of by.values()) if (l.length > 1 && l.filter((u) => seen.has(u.id)).length < 2 && !l.some((a, i) => l.slice(i + 1).some((b) => contactClash(a, b) || no.has(pairKey(a.id, b.id))))) { l.sort(byUse); groups.push({ keep: l[0], drops: l.slice(1), used: seen.has(l[0].id) }); l.slice(1).forEach((u) => gone.add(u.id)); }
  const left = users.filter((u) => !gone.has(u.id)), maybe = [], firsts = new Map(); for (const u of left) { const f = personWords(u.name)[0]; firsts.set(f, (firsts.get(f) || 0) + 1); }
  for (let i = 0; i < left.length; i++) for (let k = i + 1; k < left.length; k++) { const a = left[i], b = left[k], m = nameMatch(a.name, b.name); if (!m || no.has(pairKey(a.id, b.id))) continue; if (m === "exact" || contactSame(a, b) || (!contactClash(a, b) && (m === "short" || firsts.get(personWords(a.name)[0]) === 2))) maybe.push([a, b].sort(byUse)); }
  return { groups, maybe, seen, byUse };
};
// Folds each group's extra accounts into the kept one: profile details, clubs, squads, availability, event sign-ups, steps, badminton. Every removed account is first copied to merged_accounts.
const mergeAccounts = async (env, groups) => {
  const to = new Map(); for (const g of groups) for (const d of g.drops) if (d.id !== g.keep.id) to.set(d.id, g.keep.id); if (!to.size) return 0;
  const swap = (ids) => [...new Set(ids.map((x) => to.get(x) || x))], hit = (ids) => ids.some((x) => to.has(x));
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS merged_accounts (id TEXT PRIMARY KEY, keep_id TEXT, data TEXT, at INTEGER)").run();
  const all = groups.flatMap((g) => g.drops.map((d) => [d, g.keep])); for (let i = 0; i < all.length; i += 40) await env.DB.batch(all.slice(i, i + 40).map(([d, k]) => env.DB.prepare("INSERT OR REPLACE INTO merged_accounts (id, keep_id, data, at) VALUES (?, ?, ?, ?)").bind(d.id, k.id, JSON.stringify(d), Date.now())));
  const empty = (v) => v == null || v === "" || (Array.isArray(v) && !v.length) || (typeof v === "object" && !Array.isArray(v) && !Object.keys(v).length);
  for (const g of groups) { const K = g.keep, names = [K, ...g.drops].map((u) => u.username).filter(Boolean);
    for (const D of g.drops) for (const [k, v] of Object.entries(D)) if (!["id", "username", "pinHash", "token", "archived", "phoneIdx", "createdAt", "mustChangePin"].includes(k) && empty(K[k]) && !empty(v)) K[k] = v;
    for (const D of g.drops) if (nameMatch(K.name, D.name) !== "exact" && D.name.length > K.name.length) K.name = D.name; // "Anum N" + "Anum Nazir" = "Anum Nazir"
    if (!K.username || g.used === false) K.username = [...names].sort((a, b) => a.length - b.length || a.localeCompare(b))[0] || K.username; // nobody logged in yet: use the plain username, not "name2"
    await writeUser(env, K); for (const n of new Set(names)) await reserveUsername(env, n, K.id); } // the old usernames keep working
  for (const c of await clubIdList(env)) { const ids = await readClubMemberIds(env, c); if (hit(ids)) await writeClubMemberIds(env, c, swap(ids)); }
  for (const s of Object.keys(SQUAD_TITLES)) { const ids = await readSquadMemberIds(env, s); if (hit(ids)) await writeSquadMemberIds(env, s, swap(ids)); }
  for (const [d, k] of to) { const raw = await readIaDoc(env, `m:${d}`); if (raw) { if (!(await readIaDoc(env, `m:${k}`))) await writeIaDoc(env, `m:${k}`, raw); await deleteIaDoc(env, `m:${d}`); } }
  _ideaAvailMemo = { at: 0, people: null };
  for (const c of await clubIdList(env)) for (const ev of await readClubEvents(env, c).catch(() => [])) { const key = clubEventResponsesKey(c, ev.id), raw = await env.SITE_DATA.get(key); if (!raw) continue; let r; try { r = JSON.parse(raw); } catch { continue; } const ids = Object.keys(r).filter((x) => to.has(x)); if (!ids.length) continue; for (const d of ids) { if (!r[to.get(d)]) r[to.get(d)] = r[d]; delete r[d]; } await env.SITE_DATA.put(key, JSON.stringify(r)); }
  for (const ev of await readClubCal(env)) { const ids = (ev.rsvps || []).map((r) => r.id).filter((x) => to.has(x)); if (!ids.length) continue; // event sign-ups + their form answers and spot
    const f = await readForm(env, ev.id); for (const d of ids) if (f[d]) { if (!f[to.get(d)]) f[to.get(d)] = f[d]; delete f[d]; } await writeForm(env, ev.id, f);
    await calMutate(env, ev.id, (e) => { for (const d of ids) { const k = to.get(d), r = (e.rsvps || []).find((x) => x.id === d); if (!r) continue; if (e.rsvps.some((x) => x.id === k)) e.rsvps = e.rsvps.filter((x) => x.id !== d); else r.id = k; } }); }
  const run = async (sql, ...a) => { try { await env.DB.prepare(sql).bind(...a).run(); } catch {} };
  for (const [d, k] of to) {
    const pk = await env.DB.prepare("SELECT id FROM bm_players WHERE uid = ?").bind(k).first().catch(() => null), pd = await env.DB.prepare("SELECT id FROM bm_players WHERE uid = ?").bind(d).first().catch(() => null);
    if (pk && pd && pk.id !== pd.id) { try { if (await bmMerge(env, pk.id, pd.id)) { const lgs = await bmReadLeagues(env); let ch = false; for (const L of lgs) if (Array.isArray(L.players) && L.players.includes(pd.id)) { L.players = [...new Set(L.players.map((x) => (x === pd.id ? pk.id : x)))]; ch = true; } if (ch) await env.SITE_DATA.put("bm:leagues", JSON.stringify(lgs)); } } catch (e) { console.error("merge badminton", String(e)); } }
    else if (pd) await run("UPDATE bm_players SET uid = ? WHERE uid = ?", k, d);
    for (const t of ["steps_daily", "step_participants", "step_sources", "device_tokens", "event_reviews", "biz_reviews", "step_pledges"]) await run(`UPDATE OR IGNORE ${t} SET user_id = ? WHERE user_id = ?`, k, d);
    for (const t of ["cal_spots", "cal_picks"]) { await run(`UPDATE OR IGNORE ${t} SET pid = ? WHERE pid = ?`, k, d); await run(`DELETE FROM ${t} WHERE pid = ?`, d); }
    for (const t of ["steps_daily", "step_participants", "step_sources", "device_tokens", "event_reviews", "biz_reviews", "badge_counts", "member_seen"]) await run(`DELETE FROM ${t} WHERE user_id = ?`, d);
    await receiptMove(env, d, k).catch(() => {}); await potluckMove(env, d, k).catch((e) => console.error("potluck move", String(e)));
    await run("UPDATE fin_meta SET v = replace(v, ?, ?) WHERE instr(v, ?) > 0", `"${d}"`, `"${k}"`, `"${d}"`); // amounts typed in Finance
    if (await env.SITE_DATA.get(pushKey(d))) await env.SITE_DATA.delete(pushKey(d));
    await deleteUser(env, d);
  }
  for (const pre of ["joinreq:", "squadreq:"]) for (const k of (await env.SITE_DATA.list({ prefix: pre })).keys) if (to.has(k.name.split(":")[2])) await env.SITE_DATA.delete(k.name);
  _memberSearchCache = null; _stepsPublicMemo = { at: 0, data: null }; _pulseMemo = { at: 0, data: null };
  for (const p of new Set(all.map(([d]) => bmDigits(d.phone)).filter((x) => x.length >= 7))) { try { const cur = JSON.parse((await env.SITE_DATA.get(phoneIdxKey(p))) || "[]"); if (hit(cur)) await env.SITE_DATA.put(phoneIdxKey(p), JSON.stringify(swap(cur))); } catch {} }
  return to.size;
};

const mergePair = async (env, a, b) => { const l = [await readUser(env, String(a)), await readUser(env, String(b))]; if (!l[0] || !l[1] || l[0].id === l[1].id) return 0; const { seen, byUse } = await findDupes(env); l.sort(byUse); return mergeAccounts(env, [{ keep: l[0], drops: [l[1]], used: seen.has(l[0].id) }]); };
// A few people at a time, so one request never runs out of time. left = how many are still to do.
const mergeSomeDupes = async (env) => { const { groups } = await findDupes(env), now = []; let n = 0; for (const g of groups) { if (n >= 8) break; now.push(g); n += g.drops.length; } const merged = await mergeAccounts(env, now); return { merged, left: groups.length - now.length }; };

// ---- Member sessions (device sign-in tokens, scoped to a user, not a club) ----
const createMemberSession = async (env, userId) => {
  const token = crypto.randomUUID();
  await env.SITE_DATA.put(
    `membersession:${token}`,
    JSON.stringify({ userId, expiresAt: Date.now() + MEMBER_SESSION_TTL * 1000 }),
    { expirationTtl: MEMBER_SESSION_TTL }
  );
  return token;
};

const verifyMemberToken = async (env, userId, token) => {
  if (!token) return false;
  const raw = await env.SITE_DATA.get(`membersession:${token}`);
  if (!raw) return false;
  try {
    return JSON.parse(raw).userId === userId;
  } catch {
    return false;
  }
};

// ---- Club events (admin-created, members mark availability per event) ----
const clubEventsKey = (clubId) => `clubevents:${clubId}`;
const clubEventResponsesKey = (clubId, eventId) => `clubeventresponses:${clubId}:${eventId}`;

// ---- Event-idea boards: one shared document per club. Anyone can join with just a name (no password);
// a signed-in member uses their account name. Each option = title + Google Maps link (+ an admin-set date). ----
const clubIdeasKey = (clubId) => `clubideas:${clubId}`;
const IDEAS_MAX_PER_CLUB = 40;
const IDEAS_MAX_PER_PERSON = 3;
// The Cuisine club's boards are restaurant picks: every option needs a cuisine type, the place's name (the title)
// and a Google Maps link.
const CUISINE_CLUB_ID = "club-cuisine";
const sanitizeCuisine = (input) => String(input || "").replace(/[\x00-\x1f\x7f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, 30);
// An emoji the person picked for their bubble (anything non-plain-text, up to 8 characters); empty = the automatic one is used.
const sanitizeIdeaEmoji = (input) => { const t = String(input || "").replace(/[\x00-\x1f\x7f<>]/g, "").trim(); return t && t.length <= 8 && /[^\x00-\x7f]/.test(t) ? t : ""; };
const sanitizePrice = (input) => String(input || "").replace(/[\x00-\x1f\x7f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, 20);

// One availability record per person, shared across every club — not a separate one per
// club someone belongs to. Being free Tuesday evening doesn't depend on which club's page
// you're looking at it from.
const ideaAvailKey = (personId) => `ideaavail:${personId}`;
let _ideaAvailMemo = { at: 0, people: null };
const readClubIdeas = async (env, clubId) => {
  const raw = await env.SITE_DATA.get(clubIdeasKey(clubId));
  try { const d = raw ? JSON.parse(raw) : {}; return Array.isArray(d.ideas) ? d.ideas : []; } catch { return []; }
};
const writeClubIdeas = async (env, clubId, ideas) => env.SITE_DATA.put(clubIdeasKey(clubId), JSON.stringify({ ideas }));
const sanitizePersonName = (input) => String(input || "").replace(/[\x00-\x1f\x7f<>]/g, "").replace(/\s+/g, " ").trim().slice(0, 30);
// Accepts what people actually paste from Google Maps: the bare link, a link with text around it
// ("Sultan's Table https://maps.app.goo.gl/…"), or a link with no https:// in front. Always returns an https URL.
const isGoogleMapsUrl = (input) => {
  try {
    let raw = String(input || "").trim();
    const found = raw.match(/https?:\/\/[^\s<>"']+/i) || raw.match(/(?:www\.google\.[a-z.]{2,6}\/maps|google\.[a-z.]{2,6}\/maps|maps\.app\.goo\.gl|maps\.google\.[a-z.]{2,6}|goo\.gl\/maps|g\.page|share\.google|g\.co\/kgs)[^\s<>"\']*/i);
    if (found) raw = /^https?:\/\//i.test(found[0]) ? found[0] : "https://" + found[0];
    const u = new URL(raw.replace(/^http:\/\//i, "https://"));
    if (u.protocol !== "https:") return null;
    const h = u.hostname.toLowerCase();
    const ok = h === "maps.app.goo.gl" || h === "share.google" || h === "g.page" || h === "goo.gl" && u.pathname.startsWith("/maps") ||
      (h === "g.co" && u.pathname.startsWith("/kgs")) ||
      (/^maps\.google\.[a-z.]{2,6}$/.test(h)) ||
      ((h === "google.com" || h.endsWith(".google.com") || /^(www\.)?google\.[a-z]{2,3}(\.[a-z]{2})?$/.test(h)) && u.pathname.startsWith("/maps"));
    return ok && u.href.length <= 500 ? u.href : null;
  } catch { return null; }
};
const ideaPeople = (idea) => ({
  by: idea.by && typeof idea.by === "object" ? idea.by : { id: String(idea.by || ""), name: "Member" },
  voters: (Array.isArray(idea.votes) ? idea.votes : []).map((v) => (typeof v === "object" ? v : { id: String(v), name: "Member" })),
});
// Automatic emoji for an idea, picked from its title / cuisine (so every submitted activity gets one). Falls back to the
// club's own emoji, then a sparkle. Admins can override it when editing.
const IDEA_EMOJI_RULES = [
  [/thai|pad ?thai|curry|laksa|tom yum/i, "🍜"], [/ramen|noodle|pho\b|udon|soba|dumpling|dim ?sum/i, "🍜"], [/sushi|japan|omakase|hibachi|teppanyaki/i, "🍣"],
  [/korean|k-?bbq|bulgogi|kimchi|galbi/i, "🥩"], [/pizza|pizzeria/i, "🍕"], [/burger|smash/i, "🍔"], [/taco|mexican|burrito|nacho|quesadilla/i, "🌮"],
  [/shawarma|wrap|kebab|falafel|lebanese|syrian|turkish|mandi|mezze|mezza|grill|gyro/i, "🥙"], [/biryani|indian|pakistani|desi|karahi|nihari|tikka|butter chicken|halal cart/i, "🍛"],
  [/pasta|italian|spaghetti|lasagn|risotto/i, "🍝"], [/dessert|ice ?cream|gelato|waffle|crepe|cake|bakery|donut|cookie|sweet|baklava|kunafa|knafeh|pastry|cheesecake/i, "🍰"],
  [/coffee|cafe|café|latte|matcha|\btea\b|boba|bubble tea|chai/i, "☕"], [/brunch|breakfast|pancake|french toast/i, "🥞"], [/seafood|fish|lobster|crab|shrimp|oyster/i, "🦐"],
  [/chicken|wings|fried|nando/i, "🍗"], [/poutine|fries/i, "🍟"], [/picnic/i, "🧺"], [/steak|prime|ribs/i, "🥩"], [/salad|vegan|vegetarian|healthy|bowl/i, "🥗"],
  [/dinner|restaurant|lunch|eat\b|food|feast|potluck|buffet|crawl/i, "🍽️"],
  [/pottery|ceramic|clay|wheel/i, "🏺"], [/paint|canvas|sketch|draw|craft|diy|workshop|crochet|knit|embroider|calligraph|art\b/i, "🎨"], [/candle|soap|resin|jewel|bead/i, "🕯️"],
  [/photo|photograph|photoshoot/i, "📸"], [/escape room|escape/i, "🔐"], [/laser tag|paintball|axe|archery|shooting/i, "🎯"], [/vr\b|virtual reality|arcade|gaming|game night|board game|trampoline|karting|go.?kart|bowling|billiard|pool hall/i, "🎮"],
  [/hike|hiking|trail|trek|waterfall|conservation/i, "🥾"], [/lake|beach|swim|kayak|canoe|paddle|boat|cruise|island/i, "🌊"], [/camp|cabin|bonfire|glamp|retreat|cottage/i, "🏕️"],
  [/ski|snow|skat|ice rink|sledd?/i, "⛷️"], [/bike|cycl|ride\b/i, "🚴"], [/yoga|pilates|stretch|meditat|wellness|spa\b|massage/i, "🧘"],
  [/badminton|pickleball|tennis|court|padel|volleyball|basketball|soccer|football|sport|run club|\brun\b/i, "🏸"], [/walk|steps|stroll/i, "🚶"],
  [/book|read|library|novel|story/i, "📚"], [/movie|film|cinema|theatre|theater|musical|show\b/i, "🎬"], [/concert|music|karaoke|sing|open mic/i, "🎤"], [/museum|gallery|exhibit|aquarium|zoo/i, "🖼️"],
  [/shop|market|mall|thrift|bazaar|boutique/i, "🛍️"], [/flower|garden|bloom|tulip|blossom|farm|apple|pumpkin|berry|orchard|maze/i, "🌸"],
  [/trip|travel|road ?trip|getaway|day trip|niagara|toronto|montreal|ottawa|banff/i, "🧳"], [/quran|dua\b|halaqa|islamic|mosque|masjid|iftar|ramadan|eid\b|taraweeh/i, "🕌"],
  [/party|birthday|celebrat|bridal|henna|mehndi|sleepover|gala/i, "🎉"], [/cowork|study|work session|laptop/i, "💻"], [/dance|zumba|salsa/i, "💃"], [/swim/i, "🏊"],
];
const pickIdeaEmoji = (title, cuisine, fallback) => {
  const text = `${title || ""} ${cuisine || ""}`;
  for (const [re, em] of IDEA_EMOJI_RULES) if (re.test(text)) return em;
  return fallback || "✨";
};
const publicIdea = (idea, me) => {
  const { by, voters } = ideaPeople(idea);
  return {
    id: idea.id, title: idea.title, mapUrl: idea.mapUrl || "", date: idea.date || "", cuisine: idea.cuisine || "", price: idea.price || "",
    emoji: idea.emoji || pickIdeaEmoji(idea.title, idea.cuisine, ""),
    votes: Math.max(0, voters.length + (idea.adjust || 0)), adjust: idea.adjust || 0,
    // Only signed-in members and the admin see who added / voted; the public (and name-only guests) get a flag instead.
    namesHidden: !(me && (me.id === "admin" || me.id.startsWith("m:"))),
    voters: me && (me.id === "admin" || me.id.startsWith("m:")) ? voters.map((v) => v.name) : [],
    by: me && (me.id === "admin" || me.id.startsWith("m:")) ? by.name : "",
    done: !!idea.done, doneDate: idea.doneDate || "",
    voted: !!me && voters.some((v) => v.id === me.id), mine: !!me && by.id === me.id,
  };
};
const sortedPublicIdeas = (ideas, me) => ideas.map((i) => publicIdea(i, me)).sort((a, b) => b.votes - a.votes || a.title.localeCompare(b.title));
// Best-effort per-IP throttle for idea writes (in-memory, so it costs no KV writes).
const ideaRate = new Map();
const ideaRateOk = (ip) => {
  const now = Date.now();
  if (ideaRate.size > 5000) ideaRate.clear();
  const e = ideaRate.get(ip);
  if (!e || now > e.reset) { ideaRate.set(ip, { n: 1, reset: now + 60000 }); return true; }
  e.n += 1;
  return e.n <= 40;
};


const readClubEvents = async (env, clubId) => {
  const raw = await env.SITE_DATA.get(clubEventsKey(clubId));
  return raw ? JSON.parse(raw) : [];
};

const writeClubEvents = async (env, clubId, events) => {
  await env.SITE_DATA.put(clubEventsKey(clubId), JSON.stringify(events));
};

// ---- Club calendar: one KV doc holds every club's events ({id, clubId, title, date, time, place, desc, rsvps:[{id,name,status:"going"|"pending",at}]}). ----
// The public sees only title + date; details and RSVP need a member sign-in. Members of the club are "going" at once; anyone else becomes "pending" until an admin accepts.
let _calIdeaCache = null;
const CLUBCAL_KEY = "clubcal";
// ---- "Featured Today" on the Home page: admin pins (with an end date) + an automatic daily pick that never repeats until everything has been shown ----
const igCheck = async (env, u) => { // an Instagram profile embed that really shows (not private / renamed / removed)
  let ok = false; try { const r = await fetch(`https://www.instagram.com/${u}/embed/`, { headers: { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15" } }); const t = r.ok ? await r.text() : ""; ok = !!t && !/may be broken/i.test(t) && /followers/i.test(t); } catch {}
  await env.SITE_DATA.put(`igok:${u}`, ok ? "1" : "0", { expirationTtl: ok ? 14 * 86400 : 2 * 86400 }); return ok;
};
const featSlots = (col) => (col === "biz" ? 2 : col === "hosted" ? 3 : 2);
const FEAT_KEY = "featured", FEAT_COLS = ["public", "hosted", "biz"], FEAT_BIZ_CATS = ["shops", "restaurants", "cafes", "beautycare", "catering", "eventservices", "clothing", "wellness"];
const featToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Toronto" });
const readFeat = async (env) => { let o = {}; try { o = JSON.parse((await env.SITE_DATA.get(FEAT_KEY)) || "{}") || {}; } catch {} const pins = {}, rot = o.rot && typeof o.rot === "object" ? o.rot : {}; for (const c of FEAT_COLS) pins[c] = Array.isArray(o.pins && o.pins[c]) ? o.pins[c] : []; return { pins, rot: { day: rot.day || "", picks: rot.picks || {}, shown: rot.shown || {} } }; };
let _featPools = null;
const featPools = async (env, today) => {
  if (_featPools && _featPools.day === today && Date.now() - _featPools.at < 600000) return _featPools.v;
  const readItems = async (f) => { try { const r = await fetchSiteFile(env, `/data/${f}.json`); const j = await r.json(); return Array.isArray(j.items) ? j.items : []; } catch { return []; } };
  const futureItem = (it) => it.onHold ? false : (it.days && it.days.length) ? (!it.recurEnd || it.recurEnd >= today) : (!!(it.eventDate || it.calDate) && String(it.endDate || it.eventDate || it.calDate) >= today);
  const pub = { pick: [], ok: new Set() };
  for (const f of ["sports", "gatherings", "dayactivities", "mosquegatherings", "trips"]) for (const it of await readItems(f)) {
    if (!it || !it.id || !futureItem(it)) continue;
    pub.ok.add(String(it.id)); if (f !== "trips") pub.pick.push(String(it.id));
  }
  const hosted = { pick: [], ok: new Set() };
  for (const e of await readClubCal(env)) if (e && !e.tbd && calLast(e) >= today && e.id) { hosted.pick.push(e.id); hosted.ok.add(e.id); }
  const biz = { pick: [], ok: new Set() };
  for (const r of await readItems("resources")) {
    if (!r || !r.id) continue; biz.ok.add(String(r.id));
    if ((FEAT_BIZ_CATS.includes(r.category) || String(r.category).startsWith("c-")) && r.title && r.desc && !/permanently closed|\bclosed down\b|\bnow closed\b|\bclosed permanently\b/i.test(r.desc)) { biz.pick.push(String(r.id)); const m = String(r.instagram || "").match(/instagram\.com\/([A-Za-z0-9._]{1,30})/); if (m && (await env.SITE_DATA.get(`igok:${m[1].toLowerCase()}`)) === "1") (biz.ig = biz.ig || []).push(String(r.id)); }
  }
  if ((biz.ig || []).length >= 5) biz.pick = biz.ig; // business of the day: ones whose Instagram profile shows (photos!) — once enough have been checked
  const v = { public: pub, hosted, biz }; _featPools = { day: today, at: Date.now(), v }; return v;
};
// What shows today: pinned items first (until their end date), the rest picked at random — and an item is not picked again until every other one has had a turn.
const featResolve = async (env, doc, today, save) => {
  const pools = await featPools(env, today), before = JSON.stringify(doc.rot), rot = doc.rot, out = { day: today };
  if (rot.day !== today) { rot.day = today; rot.picks = { public: [], hosted: [], biz: [] }; }
  for (const col of FEAT_COLS) {
    const pool = pools[col], slots = featSlots(col);
    const pinned = (doc.pins[col] || []).filter((p) => p && p.until >= today && pool.ok.has(p.id)).slice(0, slots), pinIds = pinned.map((p) => p.id), need = slots - pinned.length;
    const picks = (rot.picks[col] || []).filter((id) => pool.pick.includes(id) && !pinIds.includes(id)).slice(0, need);
    let shown = new Set((rot.shown[col] || []).filter((id) => pool.pick.includes(id)));
    pinIds.forEach((id) => shown.add(id)); picks.forEach((id) => shown.add(id));
    while (picks.length < need) {
      let cand = pool.pick.filter((id) => !shown.has(id));
      if (!cand.length) { shown = new Set([...pinIds, ...picks]); cand = pool.pick.filter((id) => !shown.has(id)); if (!cand.length) break; }
      const id = cand[Math.floor(Math.random() * cand.length)]; picks.push(id); shown.add(id);
    }
    rot.picks[col] = picks; rot.shown[col] = [...shown];
    out[col] = pinned.map((p) => ({ id: p.id, pinned: true, until: p.until })).concat(picks.map((id) => ({ id })));
  }
  if (save && JSON.stringify(rot) !== before) await env.SITE_DATA.put(FEAT_KEY, JSON.stringify({ pins: doc.pins, rot }));
  return out;
};
/* ==== SIGN-UP STORE ====
   Events (with their attendee lists) and sign-up answers live in D1, which always returns the latest copy.
   KV could hand back an old copy for up to a minute, so one sign-up could silently wipe the one before it.
   Every save is also a 3-way merge: it only changes the people THIS request changed, never drops anyone added meanwhile.
   RULE: only read/write these through readClubCal / writeClubCal / readForm / writeForm. */
let _docReady = null;
const docReady = (env) => _docReady || (_docReady = env.DB.prepare("CREATE TABLE IF NOT EXISTS kvdoc (k TEXT NOT NULL, i INTEGER NOT NULL, v TEXT NOT NULL, PRIMARY KEY (k, i))").run().catch((e) => { _docReady = null; throw e; }));
const docRows = async (env, key) => ((await env.DB.prepare("SELECT v FROM kvdoc WHERE k = ? ORDER BY i").bind(key).all()).results || []);
const docsMany = async (env, keys) => { // several documents in one go (missing ones are left out)
  const out = new Map(); if (!keys.length) return out; await docReady(env);
  for (let i = 0; i < keys.length; i += 80) { const part = keys.slice(i, i + 80); for (const x of (await env.DB.prepare(`SELECT k, v FROM kvdoc WHERE k IN (${part.map(() => "?").join(",")}) ORDER BY k, i`).bind(...part).all()).results || []) out.set(x.k, (out.get(x.k) || "") + x.v); }
  return out;
};
const docStore = async (env, key, raw) => { // chunked (D1 caps one value at ~2 MB) and written as one transaction
  const st = [env.DB.prepare("DELETE FROM kvdoc WHERE k = ?").bind(key)];
  for (let i = 0, n = 0; i < raw.length; n++) { let end = Math.min(i + 400000, raw.length); const c = raw.charCodeAt(end - 1); if (end < raw.length && c >= 0xd800 && c <= 0xdbff) end--; st.push(env.DB.prepare("INSERT INTO kvdoc (k, i, v) VALUES (?, ?, ?)").bind(key, n, raw.slice(i, end))); i = end; }
  await env.DB.batch(st);
};
const docGet = async (env, key) => {
  if (!env.DB) return env.SITE_DATA.get(key);
  await docReady(env);
  const rows = await docRows(env, key);
  if (rows.length) return rows.map((r) => r.v).join("") || null; // an empty row means "deleted"
  const old = await env.SITE_DATA.get(key); // first time: bring the existing copy across
  if (old) await docStore(env, key, old);
  return old;
};
const docPut = async (env, key, raw) => {
  if (env.DB) { await docReady(env); await docStore(env, key, raw); }
  await env.SITE_DATA.put(key, raw).catch((e) => { if (!env.DB) throw e; console.log("doc mirror", String(e && e.message)); }); // KV copy kept for backups
};
const docDel = async (env, key) => {
  if (env.DB) { await docReady(env); await env.DB.batch([env.DB.prepare("DELETE FROM kvdoc WHERE k = ?").bind(key), env.DB.prepare("INSERT INTO kvdoc (k, i, v) VALUES (?, 0, '')").bind(key)]); }
  await env.SITE_DATA.delete(key).catch(() => {});
};
const snapOf = (entries) => new Map(entries.map(([id, v]) => [id, JSON.stringify(v)]));
// base = what this request read, mine = what it wants to save, theirs = what's stored right now. All [id, value] pairs.
const merge3 = (base, mine, theirs) => { // result keeps sign-up order (matters for waitlists), newest at the end
  const want = new Map(mine), have = new Set(theirs.map((p) => p[0])), out = [];
  const same = (id) => base.has(id) && JSON.stringify(want.get(id)) === base.get(id); // this request didn't touch them
  for (const [id, t] of theirs) {
    if (want.has(id)) out.push([id, same(id) ? t : want.get(id)]);
    else if (!base.has(id)) out.push([id, t]); // added while we were working (otherwise: removed by this request)
  }
  for (const [id, v] of mine) if (!have.has(id) && !same(id)) out.push([id, v]); // new from this request (untouched + gone = removed by someone else)
  return out;
};
const _calSnap = new WeakMap(), _formSnap = new WeakMap();
const rsvpPairs = (ev) => ((ev && ev.rsvps) || []).map((r) => [r.id, r]);
const readForm = async (env, evId) => {
  let map = {}; try { map = JSON.parse((await docGet(env, calFormKey(evId))) || "{}") || {}; } catch (e) { if (!(e instanceof SyntaxError)) throw e; }
  _formSnap.set(map, snapOf(Object.entries(map)));
  return map;
};
const writeForm = (env, evId, map) => calWithLock(env, "doc:" + calFormKey(evId), async () => {
  const base = _formSnap.get(map) || new Map(); // no snapshot (the read failed) = only ever add, never wipe
  let cur = {}; try { cur = JSON.parse((await docGet(env, calFormKey(evId))) || "{}") || {}; } catch (e) { if (!(e instanceof SyntaxError)) throw e; }
  const merged = Object.fromEntries(merge3(base, Object.entries(map), Object.entries(cur)));
  for (const k of Object.keys(map)) delete map[k];
  Object.assign(map, merged);
  await docPut(env, calFormKey(evId), JSON.stringify(map));
  _formSnap.set(map, snapOf(Object.entries(map)));
});
const readClubCal = async (env) => {
  const raw = await docGet(env, CLUBCAL_KEY); // a failed read throws: saving on top of an empty list would erase everything
  let a = []; try { a = raw ? JSON.parse(raw) : []; } catch { a = []; }
  if (!Array.isArray(a)) a = [];
  for (const ev of a) _calSnap.set(ev, snapOf(rsvpPairs(ev)));
  return a;
};
const writeClubCal = (env, a) => calWithLock(env, "doc:" + CLUBCAL_KEY, async () => {
  let cur = []; try { cur = JSON.parse((await docGet(env, CLUBCAL_KEY)) || "[]") || []; } catch (e) { if (!(e instanceof SyntaxError)) throw e; }
  const byId = new Map(cur.map((e) => [e.id, e]));
  for (const ev of a) { const base = _calSnap.get(ev), now = byId.get(ev.id); if (base && now) ev.rsvps = merge3(base, rsvpPairs(ev), rsvpPairs(now)).map((p) => p[1]); }
  await docPut(env, CLUBCAL_KEY, JSON.stringify(a));
  for (const ev of a) _calSnap.set(ev, snapOf(rsvpPairs(ev)));
});
const cleanCalText = (v, n) => String(v || "").replace(/[\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
// A collab event belongs to several clubs: `clubIds` (clubId = the first, kept for older data).
const calClubs = (e) => (Array.isArray(e.clubIds) && e.clubIds.length ? e.clubIds : [e.clubId]).filter(Boolean);
// A sign-up form the admin builds for an event: {title, intro, fields:[{id,type,label,required,options?}]}. Answers live in KV `calform:<eventId>` (userId -> {name, answers, at}).
const CAL_FIELD_TYPES = ["text", "longtext", "yesno", "choice", "multi", "number", "date", "location", "signature", "agree"];
const calFormKey = (eventId) => `calform:${eventId}`;
const calPriced = (form) => !!((form && form.fields) || []).some((f) => f && f.prices && Object.keys(f.prices).length);
const sanitizeCalForm = (f) => {
  if (!f || typeof f !== "object" || !Array.isArray(f.fields)) return null;
  const fields = [], seen = new Set();
  for (const x of f.fields.slice(0, 30)) {
    if (!x || !CAL_FIELD_TYPES.includes(x.type)) continue;
    const label = String(x.label || "").replace(/[\x00-\x08\x0b-\x1f\x7f<>]/g, " ").replace(/[ \t]+/g, " ").trim().slice(0, 1000); if (!label) continue; // long questions (and line breaks) are allowed
    let id = /^[a-z0-9]{3,16}$/.test(String(x.id || "")) ? String(x.id) : crypto.randomUUID().slice(0, 8);
    if (seen.has(id)) id = crypto.randomUUID().slice(0, 8);
    seen.add(id);
    const fld = { id, type: x.type, label, required: !!x.required, ...(CAL_IMG_RE.test(String(x.img || "")) ? { img: String(x.img) } : {}) }; // img = a picture under the question (e.g. the jersey design)
    if (x.type === "choice" || x.type === "multi") {
      fld.options = (Array.isArray(x.options) ? x.options : []).map((o) => cleanCalText(o, 160)).filter(Boolean).slice(0, 120); if (fld.options.length < 2) continue;
      if (x.unique) { fld.unique = true; fld.options = [...new Set(fld.options)]; } // one person per choice (e.g. jersey numbers)
      // Optional spot limit per choice (time slots / activities): { "10:00 AM": 6 }
      const caps = {}; if (x.caps && typeof x.caps === "object") for (const o of fld.options) { const n = Math.floor(Number(x.caps[o])); if (Number.isFinite(n) && n >= 1 && n <= 5000) caps[o] = n; }
      if (fld.unique) for (const o of fld.options) caps[o] = 1;
      if (Object.keys(caps).length) fld.caps = caps;
      if (x.type === "multi" && Array.isArray(x.locked)) { const lk = fld.options.filter((o) => x.locked.includes(o)); if (lk.length) fld.locked = lk; } // always included; people can't untick them
      if (x.type === "multi" && Array.isArray(x.defaults)) { const df = fld.options.filter((o) => x.defaults.includes(o)); if (df.length) fld.defaults = df; } // ticked for new sign-ups; they can untick
      if (x.type === "multi") { const mp = Math.floor(Number(x.maxPick)); if (Number.isFinite(mp) && mp >= 1 && mp < fld.options.length) fld.maxPick = mp; } // most choices a person may tick
      // Optional photo + short text per choice (what the craft / activity is)
      const info = {}; if (x.info && typeof x.info === "object") for (const o of fld.options) { const n = x.info[o]; if (!n || typeof n !== "object") continue; const img = CAL_IMG_RE.test(String(n.img || "")) ? String(n.img) : "", text = String(n.text || "").replace(/[\x00-\x08\x0b-\x1f\x7f<>]/g, " ").trim().slice(0, 300); if (img || text) info[o] = { ...(img ? { img } : {}), ...(text ? { text } : {}) }; }
      if (Object.keys(info).length) fld.info = info;
    }
    if ((x.type === "choice" || x.type === "multi") && x.prices && typeof x.prices === "object") { // priced choices (activities): what they pick adds to their total
      const prices = {}; for (const o of fld.options) { const n = Math.round(Number(x.prices[o]) * 100) / 100; if (Number.isFinite(n) && n > 0 && n <= 10000) prices[o] = n; }
      if (Object.keys(prices).length) fld.prices = prices;
    }
    fields.push(fld);
  }
  const longText = (v, n) => String(v || "").replace(/[\x00-\x08\x0b-\x1f\x7f<>]/g, " ").trim().slice(0, n);
  const out = { title: cleanCalText(f.title, 140) || "Sign-up form", intro: longText(f.intro, 2000), fields };
  if (typeof f.rsvpBy === "string") out.rsvpBy = /^\d{4}-\d{2}-\d{2}$/.test(f.rsvpBy) ? f.rsvpBy : ""; // the form builder can set the event's last RSVP day (moved onto the event below)
  if (typeof f.desc === "string") out.desc = longText(f.desc, 3000); // the EVENT description (set from the form builder; lives on the event, not in the form)
  const footer = longText(f.footer, 3000); if (footer) out.footer = footer; // description shown at the bottom of the form
  if (f.needPhone === true) out.needPhone = true; // organizer ticked "everyone must give a phone / WhatsApp number" (events run in a WhatsApp group)
  // Payment: the site doesn't take money itself — it shows how to pay (an amount, a payment link, instructions) once someone has signed up.
  if (f.payment && typeof f.payment === "object") {
    let link = ""; try { const u = new URL(String(f.payment.link || "").trim()); if (u.protocol === "https:") link = u.href.slice(0, 500); } catch {}
    const pay = { amount: cleanCalText(f.payment.amount, 30), link, note: longText(f.payment.note, 1000) };
    // Add-ons: optional extras people can tick (e.g. "T-shirt +$10"); the total = the amount above + the ticked add-ons.
    const seenA = new Set(), addons = [];
    for (const a of (Array.isArray(f.payment.addons) ? f.payment.addons : []).slice(0, 12)) {
      const label = cleanCalText(a && a.label, 60), price = Math.round(Number(a && a.price) * 100) / 100;
      if (!label || !Number.isFinite(price) || price < 0 || price > 10000) continue;
      let id = /^[a-z0-9]{3,16}$/.test(String((a && a.id) || "")) ? String(a.id) : crypto.randomUUID().slice(0, 8);
      if (seenA.has(id)) id = crypto.randomUUID().slice(0, 8);
      seenA.add(id); addons.push({ id, label, price });
    }
    if (addons.length) pay.addons = addons;
    if (f.payment.tip === true) { pay.tip = true; const tt = cleanCalText(f.payment.tipTo, 40); if (tt) pay.tipTo = tt; } // people may add a tip for the organizer
    if (f.payment.noCard === true && f.payment.noEt !== true) pay.noCard = true; if (f.payment.noEt === true && f.payment.noCard !== true) pay.noEt = true; // ways to pay the organizer switched off (never both)
    if (f.payment.later === true) pay.later = true; // they may sign up now and pay later (otherwise: no spot until they've paid)
    if (f.payment.early && typeof f.payment.early === "object") { const a = cleanCalText(f.payment.early.amount, 30), u = String(f.payment.early.until || ""); if (parseFloat(a.replace(/[^0-9.]/g, "")) > 0 && isValidDateString(u)) pay.early = { amount: a, until: u }; } // 🐣 early bird: this price through that day (Toronto time)
    if (f.payment.required) pay.required = true; // payment required: people must tick "I've sent my payment" to sign up
    if (pay.amount || pay.link || pay.note || pay.addons || calPriced({ fields })) out.payment = pay;
  }
  if (!out.payment && calPriced({ fields })) out.payment = { amount: "", link: "", note: "", required: true };
  if (!fields.length && !out.payment) return null; // a form needs a question OR a payment (a payment-only sign-up is fine)
  return out;
};
// ---- Event page design: text uses a tiny markup the browser renders safely (**bold**, *italic*, links…); the page is also a list of BLOCKS (text, photo, map, button, video, divider) plus a theme ----
const calPlain = (s) => String(s || "").replace(/\{[a-z ]+\}|\{\/\}/g, "").replace(/\[([^\]]+)\]\([^)\s]+\)/g, "$1").replace(/\*\*|__|~~|==/g, "").replace(/(^|[^*\w])\*([^*\n]+)\*/g, "$1$2");
const CAL_IMG_RE = /^[a-z0-9]{8,24}$/;
// The picture a shared event link shows: the first photo uploaded to its page, else the 4DS card.
const calShareImage = (env, ev) => {
  const site = env.SITE_ORIGIN || "https://4dasistas.ca", up = (id) => `${site}/api/cal-img/${id}`;
  if (ev) {
    for (const b of ev.blocks || []) {
      if (b.type === "image") return b.img ? up(b.img) : b.url;
      if (b.type === "photos" && (b.imgs || []).length) return up(b.imgs[0]);
    }
    if (ev.theme && ev.theme.cover) return up(ev.theme.cover);
  }
  return "";
};
const calSharePage = (env, ev, pageUrl, dest) => {
  const site = env.SITE_ORIGIN || "https://4dasistas.ca", photo = calShareImage(env, ev), img = photo || `${site}/assets/og-4ds.png`;
  const title = ev ? `${ev.title}` : "4DASISTAS";
  const when = calOpts(ev).length ? calWhen(ev) : ev && !ev.tbd && ev.date ? new Date(ev.date + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }) : "";
  const about = ev ? calPlain(ev.desc || "").replace(/(^|\n)\s*(#+|[-•]|>)\s*/g, "$1").replace(/\s+/g, " ").trim() : "";
  const desc = (ev ? [when, ev.time || "", ev.placePrivate ? "" : ev.place || "", about].filter(Boolean).join(" · ") : "Community events for Muslim women in the GTA.").slice(0, 200);
  const m = (k, v) => `<meta ${k.startsWith("og:") ? "property" : "name"}="${k}" content="${escapeHtml(v)}">`;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>${escapeHtml(title)} — 4DASISTAS</title>
${m("description", desc)}${m("og:title", title)}${m("og:description", desc)}${m("og:image", img)}${photo ? "" : m("og:image:width", "1200") + m("og:image:height", "630")}${m("og:url", pageUrl)}${m("og:type", "website")}${m("og:site_name", "4DASISTAS")}${m("twitter:card", "summary_large_image")}${m("twitter:title", title)}${m("twitter:description", desc)}${m("twitter:image", img)}
<script>location.replace(${JSON.stringify(dest).replace(/</g, "\\u003c")});</script><noscript><meta http-equiv="refresh" content="0; url=${escapeHtml(dest)}"></noscript>
</head><body>Opening 4DASISTAS… <a href="${escapeHtml(dest)}">Tap here</a> if nothing happens.</body></html>`;
};
const calHttps = (v, n = 500) => { try { const u = new URL(String(v || "").trim()); return u.protocol === "https:" && u.href.length <= n ? u.href : ""; } catch { return ""; } };
const calLinkOk = (v) => { const t = String(v || "").trim(); if (/^(mailto:|tel:)[^\s<>"']{3,120}$/i.test(t)) return t; return calHttps(t); };
const calEmbedSrc = (v) => { // a Google Maps "Embed a map" iframe (or just its src) -> the safe src, else ""
  const m = String(v || "").match(/src\s*=\s*["']([^"']+)["']/i), raw = (m ? m[1] : String(v || "")).trim().replace(/&amp;/g, "&");
  try { const u = new URL(raw); return u.protocol === "https:" && u.hostname === "www.google.com" && u.pathname.startsWith("/maps/embed") && u.href.length <= 1500 ? u.href : ""; } catch { return ""; }
};
const calYoutubeId = (v) => { const m = String(v || "").match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/))([\w-]{11})/i); return m ? m[1] : ""; };
const sanitizeCalBlocks = (arr) => {
  const out = [], seen = new Set(), txt = (v, n) => String(v || "").replace(/[\x00-\x08\x0b-\x1f\x7f<>]/g, " ").trim().slice(0, n);
  const pick = (v, list, d) => (list.includes(v) ? v : d);
  for (const b of (Array.isArray(arr) ? arr : []).slice(0, 40)) {
    if (!b || typeof b !== "object") continue;
    let id = /^[a-z0-9]{3,16}$/.test(String(b.id || "")) ? String(b.id) : crypto.randomUUID().slice(0, 8);
    if (seen.has(id)) id = crypto.randomUUID().slice(0, 8);
    let o = null;
    if (b.type === "text") { const t = txt(b.text, 4000); if (t) o = { type: "text", text: t, align: pick(b.align, ["left", "center", "right"], "left") }; }
    else if (b.type === "image") {
      const img = CAL_IMG_RE.test(String(b.img || "")) ? String(b.img) : "", url = img ? "" : calHttps(b.url);
      if (img || url) { o = { type: "image", ...(img ? { img } : { url }), caption: txt(b.caption, 300), size: pick(b.size, ["small", "medium", "large", "full"], "full"), align: pick(b.align, ["left", "center", "right"], "center") }; const lk = calLinkOk(b.link); if (lk) o.link = lk; }
    }
    else if (b.type === "map") {
      const embed = calEmbedSrc(b.embed), link = b.link ? (isGoogleMapsUrl(b.link) || "") : "", q = txt(b.q, 200);
      if (embed || link || q) o = { type: "map", ...(embed ? { embed } : {}), ...(link ? { link } : {}), ...(q ? { q } : {}), height: pick(b.height, ["small", "medium", "large"], "medium"), caption: txt(b.caption, 300) };
    }
    else if (b.type === "button") { const label = txt(b.label, 60), url = calLinkOk(b.url); if (label && url) o = { type: "button", label, url, style: pick(b.style, ["solid", "outline"], "solid"), align: pick(b.align, ["left", "center", "right"], "center") }; }
    else if (b.type === "video") { const vid = calYoutubeId(b.url || b.vid); if (vid) o = { type: "video", vid, caption: txt(b.caption, 300) }; }
    else if (b.type === "divider") o = { type: "divider" };
    else if (b.type === "photos") { const layout = ["one", "side", "stack"].includes(b.layout) ? b.layout : "one", imgs = (Array.isArray(b.imgs) ? b.imgs : []).map(String).filter((x) => CAL_IMG_RE.test(x)).slice(0, layout === "one" ? 1 : 2); if (imgs.length) o = { type: "photos", layout, imgs }; }
    if (o) { seen.add(id); out.push({ id, ...o }); }
  }
  return out;
};
// Hosts shown as round logos at the top of the page: a club of the event (can override its name / logo / link, or be hidden) or an outside organisation. A logo is an uploaded photo (`logo`) or another club's logo (`logoClub`).
const sanitizeCalHosts = (arr) => {
  const out = [], seen = new Set(), txt = (v, n) => String(v || "").replace(/[\x00-\x1f\x7f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
  for (const h of (Array.isArray(arr) ? arr : []).slice(0, 12)) {
    if (!h || typeof h !== "object") continue;
    const club = /^[\w-]{1,60}$/.test(String(h.club || "")) ? String(h.club) : "", name = txt(h.name, 60);
    if (!club && !name) continue;
    let id = /^[a-z0-9]{3,16}$/.test(String(h.id || "")) ? String(h.id) : crypto.randomUUID().slice(0, 8);
    if (seen.has(id)) id = crypto.randomUUID().slice(0, 8);
    seen.add(id);
    const logo = CAL_IMG_RE.test(String(h.logo || "")) ? String(h.logo) : "", logoClub = !logo && /^[\w-]{1,60}$/.test(String(h.logoClub || "")) ? String(h.logoClub) : "", link = calLinkOk(h.link);
    out.push({ id, ...(club ? { club } : {}), ...(name ? { name } : {}), ...(logo ? { logo } : {}), ...(logoClub ? { logoClub } : {}), ...(link ? { link } : {}), ...(club && h.hide ? { hide: true } : {}) });
  }
  return out;
};
const sanitizeCalTheme = (t) => {
  if (!t || typeof t !== "object") return null;
  const o = {}, hex = (v) => (/^#[0-9a-f]{6}$/i.test(String(v || "")) ? String(v).toLowerCase() : "");
  if (hex(t.accent)) o.accent = hex(t.accent);
  if (hex(t.bg)) o.bg = hex(t.bg);
  if (CAL_IMG_RE.test(String(t.cover || ""))) o.cover = String(t.cover);
  if (["serif", "rounded", "mono"].includes(t.font)) o.font = t.font;
  if (t.titleAlign === "center") o.titleAlign = "center";
  if (["s", "l", "off"].includes(t.mapSize)) o.mapSize = t.mapSize; // map size on the page (medium is the default)
  if (t.mapPos === "bottom") o.mapPos = "bottom"; // map at the very end of the page
  const SEC = ["cover", "hosts", "club", "title", "date", "price", "rsvpby", "map", "desc", "spots", "going", "action", "form", "place", "link"];
  if (Array.isArray(t.order)) { const ord = [...new Set(t.order.map(String).filter((k) => SEC.includes(k) || /^b:[a-z0-9]{3,16}$/.test(k)))].slice(0, 60); if (ord.length) o.order = ord; } // page sections, top to bottom
  if (Array.isArray(t.hide)) o.hide = [...new Set(t.hide.map(String).filter((k) => SEC.includes(k) && k !== "action" && k !== "form"))]; // sections switched off ([] = show all)
  return Object.keys(o).length ? o : null;
};
// Which design bits a request body sets (undefined = leave as is).
const calDesignFields = (b) => { const o = {}; if (b.blocks !== undefined) o.blocks = sanitizeCalBlocks(b.blocks); if (b.theme !== undefined) o.theme = sanitizeCalTheme(b.theme); if (b.hosts !== undefined) o.hosts = sanitizeCalHosts(b.hosts); return o; };
const calDesignFieldsObj = (b) => { const d = calDesignFields(b), o = {}; if (d.blocks && d.blocks.length) o.blocks = d.blocks; if (d.theme) o.theme = d.theme; if (d.hosts && d.hosts.length) o.hosts = d.hosts; return o; };
const calApplyDesign = (ev, d) => { if (d.blocks !== undefined) { if (d.blocks.length) ev.blocks = d.blocks; else delete ev.blocks; } if (d.theme !== undefined) { if (d.theme) ev.theme = d.theme; else delete ev.theme; } if (d.hosts !== undefined) { if (d.hosts.length) ev.hosts = d.hosts; else delete ev.hosts; } };
let _calImgReady = false;
const calImgEnsure = async (env) => { if (_calImgReady) return; await env.DB.prepare("CREATE TABLE IF NOT EXISTS cal_images (id TEXT PRIMARY KEY, ev TEXT, ctype TEXT, b64 TEXT NOT NULL, at INTEGER)").run(); _calImgReady = true; };
const calImgSave = async (request, env, evId) => {
  const ctype = (request.headers.get("Content-Type") || "").split(";")[0].trim();
  if (!["image/jpeg", "image/png", "image/webp", "image/gif"].includes(ctype)) return { error: "Photos only (JPG, PNG, WebP or GIF)" };
  const buf = new Uint8Array(await request.arrayBuffer());
  if (!buf.length) return { error: "Empty photo" };
  if (buf.length > (ctype === "image/gif" ? 1450000 : 900000)) return { error: "That photo is too big — try a smaller one" };
  await calImgEnsure(env);
  if (evId) { const lim = String(evId).startsWith("album:") ? 400 : 40; const n = (await env.DB.prepare("SELECT COUNT(*) AS n FROM cal_images WHERE ev = ?").bind(evId).first()).n; if (n >= lim) return { error: `This event already has ${lim} photos` }; }
  let bin = ""; for (let i = 0; i < buf.length; i += 8192) bin += String.fromCharCode(...buf.subarray(i, i + 8192));
  const id = Array.from(crypto.getRandomValues(new Uint8Array(9)), (x) => (x % 36).toString(36)).join("");
  await env.DB.prepare("INSERT INTO cal_images (id, ev, ctype, b64, at) VALUES (?, ?, ?, ?, ?)").bind(id, evId || "", ctype, btoa(bin), Date.now()).run();
  return { id, url: `/api/cal-img/${id}` };
};
const calEditSnap = (ev) => ({ at: Date.now(), title: ev.title, date: ev.date, endDate: ev.endDate || "", altDates: ev.altDates || [], time: ev.time || "", place: ev.place || "", mapUrl: ev.mapUrl || "", desc: ev.desc || "", rsvpBy: ev.rsvpBy || "", rsvpHide: !!ev.rsvpHide, blocks: ev.blocks || null, theme: ev.theme || null, hosts: ev.hosts || null, form: ev.form || null });
// Check one person's answers against the form; returns {answers} or {error}.
// Which add-ons were ticked + the total owed: base ticket + priced choices in the answers + add-ons. Prices always come from the form, never the browser.
// 🐣 Early bird. The price someone signed up at stays theirs: it's kept on their entry as `base`.
const calPayNow = (pay) => (pay && pay.early && bmToronto() <= pay.early.until ? pay.early.amount : (pay && pay.amount) || "");
const calBaseNow = (ev) => (ev.form && ev.form.payment ? { base: calPayNow(ev.form.payment) } : {});
const calBaseOf = (form, ent, at) => { const pay = (form && form.payment) || {}; if (ent && ent.base !== undefined) return ent.base; if ((ent && ent.total != null) || !pay.early || !at) return pay.amount || ""; return new Date(at).toLocaleDateString("en-CA", { timeZone: "America/Toronto" }) <= pay.early.until ? pay.early.amount : pay.amount || ""; };
const calAddonSelection = (form, ids, answers, atBase) => {
  const pay = (form && form.payment) || {}, list = Array.isArray(pay.addons) ? pay.addons : [];
  const picked = list.filter((a) => (Array.isArray(ids) ? ids : []).map(String).includes(a.id));
  const base = parseFloat(String((atBase !== undefined ? atBase : calPayNow(pay)) || "").replace(/[^0-9.]/g, ""));
  const tipId = pay.tip ? (Array.isArray(ids) ? ids : []).map(String).find((x) => /^tip:\d{1,3}(\.\d{1,2})?$/.test(x)) : "", tip = tipId ? Math.min(500, Number(tipId.slice(4))) : 0; if (tip > 0) picked.push({ id: `tip:${tip}`, label: `Tip for ${pay.tipTo || "the organizer"}: $${tip}`, price: tip });
  let sum = picked.reduce((t, a) => t + a.price, 0);
  for (const f of (form && form.fields) || []) if (f.prices) { const v = answers && answers[f.id]; for (const o of Array.isArray(v) ? v : [v]) if (typeof o === "string" && f.prices[o] > 0) sum += f.prices[o]; }
  const total = Number.isFinite(base) ? base + sum : (calPriced(form) || picked.length ? sum : null);
  return { ids: picked.map((a) => a.id), labels: picked.map((a) => a.label), tip, total: total == null ? null : Math.round(total * 100) / 100 };
};
// ---- Card payments through Stripe Checkout (Stripe's own page offers Apple Pay / Google Pay). Needs the secrets STRIPE_SECRET_KEY + STRIPE_WEBHOOK_SECRET; without them the site works as before.
// Card / Apple Pay / Google Pay ALWAYS add Stripe's fee on top so 4DS receives the full price: charged = (price + 0.30) / (1 - 2.9%). Same formula as calFee() in index.html.
const CAL_FEE_PCT = 0.029, CAL_FEE_FIXED = 0.30;
const calCardFee = (total) => Math.round(((total + CAL_FEE_FIXED) / (1 - CAL_FEE_PCT) - total) * 100) / 100;
const calStripeSession = async (env, ev, uid, payerName, total, mins) => { // embedded Stripe Checkout (card · Apple Pay · Google Pay) for one sign-up
  const mk = (uiMode) => new URLSearchParams({ mode: "payment", ui_mode: uiMode, ...(uiMode === "embedded" ? { redirect_on_completion: "never" } : { return_url: `${env.SITE_ORIGIN || "https://4dasistas.ca"}/?paid=1${ev.backHash || `#/form/${ev.slug || ev.id}`}` }), client_reference_id: uid, "metadata[ev]": ev.id, "metadata[uid]": uid,
    "line_items[0][quantity]": "1", "line_items[0][price_data][currency]": "cad", "line_items[0][price_data][unit_amount]": String(Math.round(total * 100)), "line_items[0][price_data][product_data][name]": String(ev.title).slice(0, 120), "line_items[1][quantity]": "1", "line_items[1][price_data][currency]": "cad", "line_items[1][price_data][unit_amount]": String(Math.round(calCardFee(total) * 100)), "line_items[1][price_data][product_data][name]": "Card processing fee (Stripe)", "payment_intent_data[description]": `${ev.title} — ${payerName}`.slice(0, 250), ...(mins ? { expires_at: String(Math.floor(Date.now() / 1000) + mins * 60) } : {}) });
  for (const m of ["embedded_page", "embedded"]) {
    const sr = await fetch("https://api.stripe.com/v1/checkout/sessions", { method: "POST", headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, "Content-Type": "application/x-www-form-urlencoded" }, body: mk(m) });
    const sj = await sr.json().catch(() => ({})); if (sr.ok && sj.client_secret) return sj.client_secret;
    console.error("Stripe checkout failed", m, sr.status, JSON.stringify(sj).slice(0, 300));
  }
  return "";
};
const calInviteCode = async (env, ev) => (await hmacHex(`invite:${env.ADMIN_PASSWORD || ""}`, String(ev.id))).slice(0, 12); // secret invite link code for invite-only events (nothing stored)
const calGuestPayTok = (env, evId, gid) => hmacHex(`guestpay:${env.ADMIN_PASSWORD || ""}`, `${evId}:${gid}`);
const stripeOn = (env) => /^sk_/.test(String(env.STRIPE_SECRET_KEY || "")) && !!env.STRIPE_WEBHOOK_SECRET && /^pk_/.test(String(env.STRIPE_PUBLISHABLE_KEY || ""));
const stripeVerify = async (env, raw, header) => {
  const hp = String(header || "").split(",").map((s) => s.trim().split("=")), t = (hp.find((p) => p[0] === "t") || [])[1], sigs = hp.filter((p) => p[0] === "v1").map((p) => p[1]);
  if (!t || !sigs.length || !env.STRIPE_WEBHOOK_SECRET || Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const exp = await hmacHex(env.STRIPE_WEBHOOK_SECRET, `${t}.${raw}`);
  return sigs.some((s) => sameSig(s, exp));
};
// "Payment received" message: a push for members, an email for guests who left an email address. Sent when the organiser ticks Paid or when Stripe confirms a card payment.
const CAL_ADMIN_MAIL = "admin@4dasistas.ca";
const okEmail = (v) => { const t = String(v || "").trim().toLowerCase(); return /^[^@\s]{1,64}@[^@\s]+\.[^@\s]{2,}$/.test(t) ? t.slice(0, 120) : ""; };
const calFirst = (n) => String(n || "").trim().split(/\s+/)[0] || "there";
// What an event's ticket shows (see regmail.js): poster or day, date, time and place. Rows are [label, HTML, plain text for the inbox preview].
const calTicketBits = (env, ev, pick, showPlace) => {
  const o = calOpts(ev), one = o.find((x) => x.date === pick) || (o.length || ev.tbd || !ev.date ? null : { date: ev.date, endDate: ev.endDate || "" }), at = (d, f) => new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { ...f, timeZone: "UTC" });
  const when = ev.tbd ? "To be announced" : one && !one.endDate ? at(one.date, { weekday: "long", month: "long", day: "numeric", year: "numeric" }) : calWhen(ev, pick), rows = [];
  if (when) rows.push(["Date", escapeHtml(when)]);
  if (ev.time) rows.push(["Time", escapeHtml(ev.time)]);
  if (ev.place && showPlace) rows.push(["Place", `${escapeHtml(ev.place)}<br>${rmLink(escapeHtml(ev.mapUrl || `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(ev.place)}`), "Open the map")}`, escapeHtml(ev.place)]);
  return { title: escapeHtml(ev.title), img: escapeHtml(calShareImage(env, ev)), day: one ? { m: at(one.date, { month: "short" }), d: at(one.date, { day: "numeric" }), w: at(one.date, { weekday: "long" }) } : null, rows };
};
// 📧 Registration confirmation: one email to the person who signed up (no copy to the admin: the separate 'Sign-up' notification already goes to the admin).
const calConfirmEmail = (env, ctx, ev, p) => ctx.waitUntil((async () => {
  try {
    if (!env.RESEND_API_KEY || !p.email) return;
    const origin = env.SITE_ORIGIN || "https://4dasistas.ca", url = `${origin}/#/form/${ev.slug || ev.id}`, pay = (ev.form && ev.form.payment) || null, wl = p.status === "waitlist";
    const mineUrl = p.gid ? `${origin}/?reg=${encodeURIComponent(ev.id)}&g=${encodeURIComponent(p.gid)}&t=${await calGuestPayTok(env, ev.id, p.gid)}#/form/${ev.slug || ev.id}` : "";
    const money = (n) => `$${Number(n).toFixed(2).replace(/\.00$/, "")}`, first = escapeHtml(calFirst(p.name)), fields = (ev.form && ev.form.fields) || [];
    const ansVal = (v) => Array.isArray(v) ? v.join(", ") : (v && typeof v === "object" ? String(v.address || "") : (/^data:image\//.test(String(v)) ? "(signed)" : String(v)));
    const answered = fields.filter((f) => f.type !== "agree" && p.answers && p.answers[f.id] !== undefined && String(ansVal(p.answers[f.id])).trim() !== "");
    const isPlan = (f) => (p.mode === "reminder" || p.mode === "updated") && (f.type === "choice" || f.type === "multi"); // on reminders and updates their choices come first
    const qa = (list) => list.map((f) => [escapeHtml(calPlain(f.label)), escapeHtml(ansVal(p.answers[f.id]))]);
    const due = !wl && pay && p.total > 0 && !p.paid, stub = [["Name", escapeHtml(p.name)]];
    if (p.addons && p.addons.length) stub.push(["Add-ons", escapeHtml(p.addons.join(", "))]);
    if (p.total != null && pay) stub.push(["Total", `${escapeHtml(money(p.total))} CAD${p.paid && p.total > 0 ? " · paid ✓" : ""}`]);
    if (fields.some((f) => f.type === "agree" || f.type === "signature")) stub.push(["Terms", "Agreed &amp; signed ✓"]);
    const t = calTicketBits(env, ev, calPickOf(ev, p.answers).pick, !wl);
    const ticket = rmTicket({ ...t, link: escapeHtml(url), pill: wl ? "On the waitlist" : "You're going ✓", stub });
    const changes = p.mode === "updated" && p.changes && p.changes.length ? rmBox("What changed", p.changes.map((c) => escapeHtml(c)).join("<br>")) : "";
    const payBit = p.receiptId ? rmBox("Payment", "We got your e-Transfer receipt (attached). An organizer will check it and confirm.") : due ? rmBox("Payment", `${calCardOn(env, ev) ? "If you haven't paid yet, you can pay by card, Apple Pay or Google Pay from your event page." : "Please pay using the details on your event page."}${payEtTo(pay) ? ` You can ${calCardOn(env, ev) ? "also " : ""}e-Transfer <strong>${payEtTo(pay)}</strong>, then add your receipt on the event page.` : ""}${pay.link ? `<br>Payment link: ${rmLink(escapeHtml(pay.link), escapeHtml(pay.link))}` : ""}${pay.note && !pay.noEt ? `<div style="margin-top:8px;white-space:pre-wrap">${escapeHtml(pay.note)}</div>` : ""}`) : "";
    const heading = p.mode === "updated" ? "Your sign-up was updated" : p.mode === "reminder" ? `See you soon, ${first}!` : wl ? "You're on the waitlist" : `You're in, ${first}!`;
    const intro = p.customMsg ? `<div style="text-align:left">${escapeHtml(String(p.customMsg).replace(/\{name\}/gi, calFirst(p.name))).replace(/\n/g, "<br>")}</div>`
      : p.mode === "updated" ? `Hi ${first}, here's what your sign-up looks like now.` : p.mode === "reminder" ? "A friendly reminder about the event you signed up for." : wl ? `Hi ${first}, this event is full right now. We'll email you each time a spot opens, and the first person to take it gets it.` : "Thank you for signing up. Here's your ticket.";
    const html = regMail(origin, { icon: p.mode === "updated" ? "updated" : p.mode === "reminder" ? "reminder" : wl ? "waitlist" : "going", heading, intro, preheader: [escapeHtml(ev.title), ...t.rows.map((r) => r[2] || r[1])].join(" · "),
      body: changes + ticket + rmList("Your plan", qa(answered.filter(isPlan))) + payBit, more: rmList("Your answers", qa(answered.filter((f) => !isPlan(f)))),
      buttons: rmBtn(escapeHtml(url), "Open the event page") + (mineUrl ? rmBtn(escapeHtml(mineUrl), "View or change my answers", true) : ""),
      after: mineUrl ? "The “View or change my answers” link is just for you, so please don't share it." : "",
      footer: "Keep this email as your confirmation. Questions? Just reply, or write to admin@4dasistas.ca." });
    const att = await receiptFiles(env, p.receiptId, p.name);
    const rs = await postResend(env, { from: env.FROM_EMAIL || "4DASISTAS <updates@4dasistas.ca>", to: [p.email], subject: p.subject ? String(p.subject).slice(0, 150) : p.mode === "updated" ? `Updated: ${ev.title}` : p.mode === "reminder" ? `Reminder: ${ev.title}` : `${wl ? "Waitlist" : "Registration confirmed"}: ${ev.title}`, html, reply_to: CAL_ADMIN_MAIL, ...(att.length ? { attachments: att } : {}) });
    return rs.ok;
  } catch (e) { console.error("registration email failed", String(e && e.message || e)); }
})());
// 💛 A cancelled spot, or a cancelled event (dates = every date this person had, for a repeating event).
const regCancelMail = (env, ev, o) => {
  const origin = env.SITE_ORIGIN || "https://4dasistas.ca", t = calTicketBits(env, ev, o.pick, false), several = (o.dates || []).length > 1;
  if (several) t.rows = [["Dates", escapeHtml(o.dates.join(" · "))], ...t.rows.filter((x) => x[0] !== "Date")];
  return regMail(origin, { icon: "cancelled", heading: o.heading, preheader: [escapeHtml(ev.title), ...t.rows.map((x) => x[1])].join(" · "), intro: `Hi ${escapeHtml(calFirst(o.name))}, ${o.intro}`,
    body: rmTicket({ ...t, img: "", day: several ? null : t.day, link: origin, pill: "Cancelled", off: true }) + (o.note ? rmBox("A note from us", escapeHtml(o.note).replace(/\n/g, "<br>")) : "") + (o.paid ? rmBox("Already paid?", "Reply to this email about your payment.") : ""),
    buttons: rmBtn(origin, "See upcoming events"), after: "We hope to see you at another event soon!", footer: "Questions? Just reply, or write to admin@4dasistas.ca." });
};
const regPaidHtml = (env, ev, r, amt) => {
  const origin = env.SITE_ORIGIN || "https://4dasistas.ca";
  const link = escapeHtml(`${origin}/#/form/${ev.slug || ev.id}`), t = calTicketBits(env, ev, r.pick, true);
  return regMail(origin, { icon: "paid", heading: "Payment received", preheader: [amt && escapeHtml(amt), escapeHtml(ev.title)].filter(Boolean).join(" · "), intro: `Thank you, ${escapeHtml(calFirst(r.name))}! Your payment came through and you're all set.`,
    body: rmTicket({ ...t, link, pill: "Paid ✓", stub: [["Name", escapeHtml(r.name || "")], ...(amt ? [["Paid", escapeHtml(amt)]] : []), ["How", r.paidVia === "stripe" ? "Card / Apple Pay / Google Pay (Stripe)" : "Confirmed by the organizer"], ["When", escapeHtml(new Date().toLocaleString("en-CA", { timeZone: "America/Toronto", dateStyle: "medium", timeStyle: "short" }))]] }),
    buttons: rmBtn(link, "Open the event page"), footer: "Keep this email as your receipt. Questions? Just reply, or write to admin@4dasistas.ca." });
};
// Admin → email previews: made-up sign-ups through the real emails.
const REG_KINDS = [["reg-going", "🎟️ Event sign-up: registered"], ["reg-poster", "🎟️ Event sign-up: with a poster"], ["reg-waitlist", "⏳ Event sign-up: waitlist"], ["reg-spot", "🎉 Waitlist: a spot opened up"], ["reg-reminder", "⏰ Event reminder"], ["reg-updated", "✏️ Sign-up updated"], ["reg-paid", "💚 Payment received"], ["reg-cancelled", "💛 Spot cancelled"], ["reg-eventoff", "💛 Event cancelled"]];
const regMailSample = async (penv, kind) => {
  const cap = penv.__capture, wait = []; const ctx = { waitUntil: (x) => wait.push(x) }, who = { name: "Aaliyah K.", email: "preview@example.com" };
  const ev = { id: "sample", slug: "sample", title: "Matcha & Murder Mystery Night", date: "2027-01-08", time: "6pm", place: "Downtown, Toronto, Ontario", form: { payment: { amount: "12", note: "" }, fields: [{ id: "a", type: "choice", label: "Which team are you joining?", options: ["Detectives"] }, { id: "b", type: "text", label: "Any allergies we should know about?" }, { id: "c", type: "agree", label: "I agree" }] } };
  if (kind === "reg-poster") { const pic = (await readClubCal(penv).catch(() => [])).find((e) => calShareImage(penv, e)); if (pic) ev.theme = { cover: calShareImage(penv, pic).split("/").pop() }; }
  const p = { ...who, gid: "g:sample", answers: { a: "Detectives", b: "Nuts" }, total: 12, status: "going" };
  if (kind === "reg-paid") cap.push({ html: regPaidHtml(penv, ev, { name: who.name, paidVia: "stripe" }, "$12.67 CAD (includes the card processing fee)") });
  else if (kind === "reg-spot") cap.push({ html: calSpotMail(penv, ev, { name: who.name, room: 1, url: `${penv.SITE_ORIGIN || "https://4dasistas.ca"}/#/`, due: "$12 CAD" }) });
  else if (kind === "reg-cancelled") cap.push({ html: regCancelMail(penv, ev, { name: who.name, heading: "Your spot was cancelled", intro: "we're so sorry, we can't keep your spot for this event, so your registration has been cancelled.", note: "The venue lowered how many people can come." }) });
  else if (kind === "reg-eventoff") cap.push({ html: regCancelMail(penv, ev, { name: who.name, heading: "This event is cancelled", intro: "we're sorry, this event is cancelled. You don't need to do anything.", paid: true }) });
  else calConfirmEmail(penv, ctx, ev, { ...p, ...(kind === "reg-waitlist" ? { status: "waitlist" } : kind === "reg-reminder" ? { mode: "reminder", paid: true } : kind === "reg-updated" ? { mode: "updated", paid: true, changes: ["Your team: Suspects → Detectives"] } : {}) });
  await Promise.all(wait); return cap[0];
};
// 💚 Payment confirmation: to the person who paid + a copy to admin@4dasistas.ca (the admin always gets it, even if we have no email for them).
const calPaidNotify = (env, ctx, ev, r, quiet) => ctx.waitUntil((async () => {
  const title = "Payment received 💚", text = `Thank you! Your payment for "${ev.title}" is confirmed — you're all set.`;
  if (!String(r.id).startsWith("g:")) { try { await sendPushToUser(env, r.id, { title, body: text, url: `/#/form/${ev.slug || ev.id}`, cat: "events" }); } catch {} }
  try {
    if (!env.RESEND_API_KEY) return;
    const entry = ((await readForm(env, ev.id))[r.id]) || {};
    let email = okEmail(r.email) || okEmail(entry.email);
    if (!email && !String(r.id).startsWith("g:")) { const u = await readUser(env, r.id); email = okEmail(u && u.email); }
    if (!email) email = okEmail(entry.contact);
    if (!email && quiet) return; // you marked it yourself: no copy to you, and nobody to send to
    const total = Number(r.paidAmount) > 0 ? Number(r.paidAmount) : Number(entry.total), amt = Number.isFinite(total) ? `$${total.toFixed(2).replace(/\.00$/, "")} CAD${Number(r.paidAmount) > 0 && Number(entry.total) > 0 && r.paidAmount > entry.total ? " (includes the card processing fee)" : ""}` : "";
    const html = regPaidHtml(env, ev, r, amt);
    await postResend(env, { from: env.FROM_EMAIL || "4DASISTAS <updates@4dasistas.ca>", to: [email || CAL_ADMIN_MAIL], ...(email && !quiet ? { bcc: [CAL_ADMIN_MAIL] } : {}), subject: `Payment received: ${ev.title}${email ? "" : " — " + (r.name || "")}`, html, reply_to: CAL_ADMIN_MAIL });
  } catch (e) { console.error("payment email failed", String(e && e.message || e)); }
})());
// Contact questions on a sign-up form ("First and Last Name", "Email Address", "Phone Number"): a signed-in member's profile answers them.
const calContactKind = (f) => {
  if (!f || (f.type !== "text" && f.type !== "number")) return "";
  const t = calPlain(f.label).toLowerCase().replace(/\([^)]*\)/g, "").replace(/[^a-z&+\/ -]/g, " ").replace(/\s+/g, " ").trim().replace(/^your /, "").replace(/^e-/, "e");
  if (/^(full name|name|first (and|&|\+|\/) ?last name)$/.test(t)) return "name";
  if (t === "first name") return "first";
  if (t === "last name") return "last";
  if (/^e ?mail( address)?$/.test(t)) return "email";
  if (/^(phone|cell|cell ?phone|mobile|whatsapp|phone ?\/ ?whatsapp)( number| no)?$/.test(t)) return "phone";
  return "";
};
const calContactValue = (f, me) => {
  const k = calContactKind(f), parts = String((me && me.name) || "").trim().split(/\s+/);
  let v = k === "name" ? parts.join(" ") : k === "first" ? parts[0] : k === "last" ? parts.slice(1).join(" ") : k === "email" ? (me && me.email) : k === "phone" ? (me && me.phone) : "";
  v = String(v || "");
  if (f.type === "number") v = k === "phone" ? v.replace(/\D/g, "") : "";
  return v;
};
const calMeFill = (form, raw, me) => {
  const out = { ...(raw || {}) };
  for (const f of (form && form.fields) || []) if (!out[f.id]) { const v = calContactValue(f, me); if (v) out[f.id] = v; }
  return out;
};
// Every form ends with an optional comment box (shown to members, saved with their answers).
const CAL_COMMENT_FIELD = { id: "_comment", type: "longtext", label: "Anything else you'd like to add? (optional)", required: false };
const calWithComment = (form) => form && Array.isArray(form.fields) && !form.fields.some((f) => f.id === "_comment") ? { ...form, fields: [...form.fields, CAL_COMMENT_FIELD] } : form;
const checkCalAnswers = (form, raw) => {
  form = calWithComment(form);
  const answers = {};
  for (const fld of form.fields) {
    let v = raw && raw[fld.id];
    if (fld.type === "multi") v = (Array.isArray(v) ? v : []).map(String).filter((o) => fld.options.includes(o));
    if (fld.type === "multi") { if (fld.locked) v = [...new Set([...fld.locked, ...v])]; } // locked choices are included for everyone; the picks stay a list
    else if (fld.type === "choice") v = fld.options.includes(String(v)) ? String(v) : "";
    else if (fld.type === "yesno") v = v === "Yes" || v === "No" ? v : "";
    else if (fld.type === "number") v = v === "" || v == null ? "" : (Number.isFinite(Number(v)) ? String(Number(v)).slice(0, 20) : "");
    else if (fld.type === "date") v = /^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) ? String(v) : "";
    else if (fld.type === "agree") v = v === true || v === "yes" || v === "Agreed" ? "Agreed" : "";
    else if (fld.type === "signature") v = /^data:image\/png;base64,[A-Za-z0-9+\/=]{20,40000}$/.test(String(v || "")) ? String(v) : ""; // a small drawn PNG, nothing else
    else if (fld.type === "location") { // a place picked on the map (Canada only): {address, lat, lng}; the pin is dropped if the coordinates aren't in Canada
      const o = v && typeof v === "object" ? v : null, lat = Number(o && o.lat), lng = Number(o && o.lng), address = cleanCalText(o && o.address, 200);
      v = address ? { address, ...(Number.isFinite(lat) && Number.isFinite(lng) && lat >= 41 && lat <= 84 && lng >= -142 && lng <= -52 ? { lat: Math.round(lat * 1e5) / 1e5, lng: Math.round(lng * 1e5) / 1e5 } : {}) } : "";
    }
    else v = String(v || "").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, " ").trim().slice(0, fld.type === "longtext" ? 1000 : 200);
    if (fld.type === "multi" && fld.maxPick && v.filter((o) => !(fld.locked || []).includes(o)).length > fld.maxPick) return { error: `Please pick at most ${fld.maxPick}${fld.locked && fld.locked.length ? " more" : ""} for: ${calPlain(fld.label).slice(0, 80)}` };
    const empty = Array.isArray(v) ? !v.length : v === "";
    if (fld.required && empty) return { error: fld.type === "agree" ? `Please agree to: ${calPlain(fld.label).slice(0, 80)}` : fld.type === "signature" ? "Please sign the form" : `Please answer: ${calPlain(fld.label)}` };
    if (!empty) answers[fld.id] = v;
  }
  return { answers };
};
// Limited choices (time slots, activities): how many people already picked each, and whether a new answer would overfill one.
const calCapsUsed = (form, map, exceptPid) => {
  const used = {};
  for (const f of (form && form.fields) || []) if (f.caps) { used[f.id] = {}; for (const o of Object.keys(f.caps)) used[f.id][o] = 0; }
  for (const [pid, ent] of Object.entries(map || {})) {
    if (pid === exceptPid || (ent && ent.cancelledAt) || calHoldOld(ent)) continue; // someone who cancelled frees their picks
    const a = (ent && ent.answers) || {};
    for (const f of form.fields) { if (!f.caps) continue; const v = a[f.id], arr = Array.isArray(v) ? v : (!v ? [] : f.type === "multi" ? (f.options || []).filter((o) => `,${v},`.includes(`,${o},`)) : [v]); /* older "pick several" answers were saved as one comma-joined string */ for (const o of arr) if (o in used[f.id]) used[f.id][o]++; }
  }
  return used;
};
const calCapsPre = async (env, ev, pid, answers) => {
  const form = ev && ev.form; if (!form || !(form.fields || []).some((f) => f.caps)) return "";
  let map = {}; try { map = (await readForm(env, ev.id)) || {}; } catch {}
  const used = calCapsUsed(form, map, pid);
  for (const f of form.fields) {
    if (!f.caps) continue; const v = answers && answers[f.id], arr = Array.isArray(v) ? v : (v ? [v] : []);
    for (const o of arr) if (f.caps[o] && used[f.id][o] >= f.caps[o]) return f.unique ? `Sorry, “${o}” is already taken — please pick another one.` : `Sorry, “${o}” just filled up — please pick another one.`;
  }
  return "";
};
// "One person per choice" (jersey numbers…): the pick is claimed in D1, so two people pressing Submit at the same moment can't both get it.
let _picksReady = null;
const calClaimPicks = async (env, ev, pid, answers) => {
  const fields = ((ev.form && ev.form.fields) || []).filter((f) => f.unique); if (!fields.length || !env.DB) return "";
  if (!_picksReady) _picksReady = env.DB.prepare("CREATE TABLE IF NOT EXISTS cal_picks (ev TEXT NOT NULL, fid TEXT NOT NULL, opt TEXT NOT NULL, pid TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (ev, fid, opt))").run().catch((e) => { _picksReady = null; throw e; });
  await _picksReady;
  let map = {}; try { map = (await readForm(env, ev.id)) || {}; } catch {}
  const picksOf = (ent, fid) => { const v = ent && !ent.cancelledAt && !calHoldOld(ent) && ent.answers && ent.answers[fid]; return Array.isArray(v) ? v : v ? [v] : []; };
  const mine = [], added = [];
  for (const f of fields) {
    const v = answers && answers[f.id];
    for (const o of Array.isArray(v) ? v : v ? [v] : []) {
      const get = () => env.DB.prepare("SELECT pid, at FROM cal_picks WHERE ev = ? AND fid = ? AND opt = ?").bind(ev.id, f.id, o).first();
      const held = await get();
      // a claim whose owner no longer has that pick (cancelled, changed their answer, sign-up never finished) is let go after 2 minutes
      if (held && held.pid !== pid && Date.now() - held.at > 120000 && !picksOf(map[held.pid], f.id).includes(o)) await env.DB.prepare("DELETE FROM cal_picks WHERE ev = ? AND fid = ? AND opt = ? AND pid = ?").bind(ev.id, f.id, o, held.pid).run();
      const r = await env.DB.prepare("INSERT OR IGNORE INTO cal_picks (ev, fid, opt, pid, at) VALUES (?, ?, ?, ?, ?)").bind(ev.id, f.id, o, pid, Date.now()).run();
      const now = await get();
      if (!now || now.pid !== pid) {
        for (const [fid, opt] of added) await env.DB.prepare("DELETE FROM cal_picks WHERE ev = ? AND fid = ? AND opt = ? AND pid = ?").bind(ev.id, fid, opt, pid).run();
        return `Sorry, “${o}” was just taken — please pick another one.`;
      }
      mine.push([f.id, o]); if (r && r.meta && r.meta.changes > 0) added.push([f.id, o]);
    }
  }
  for (const f of fields) { // changed their number: the old one is free again
    const keep = mine.filter((m) => m[0] === f.id).map((m) => m[1]);
    const rows = (await env.DB.prepare("SELECT opt FROM cal_picks WHERE ev = ? AND fid = ? AND pid = ?").bind(ev.id, f.id, pid).all()).results || [];
    for (const r of rows) if (!keep.includes(r.opt)) await env.DB.prepare("DELETE FROM cal_picks WHERE ev = ? AND fid = ? AND opt = ? AND pid = ?").bind(ev.id, f.id, r.opt, pid).run();
  }
  return "";
};
const calMovePicks = async (env, evId, from, to) => { try { await env.DB.prepare("UPDATE cal_picks SET pid = ? WHERE ev = ? AND pid = ?").bind(to, evId, from).run(); } catch {} };
// The form as sent to people: each limited choice also says how many spots are left.
const PHONE_MSG = "Please add your phone / WhatsApp number so the organizers can reach you about this event";
const calFormWithLeft = async (env, ev, ent) => {
  let form = calWithComment(ev && ev.form); if (!form) return null;
  form = { ...form, needPhone: true }; // every event needs a phone number: organizers have to be able to reach people about payment and changes
  if (form.payment && form.payment.noEt && !stripeOn(env)) { const { noEt, ...p } = form.payment; form = { ...form, payment: p }; }
  if (form.payment && form.payment.early) { const p = form.payment, on = bmToronto() <= p.early.until, mineP = ent && !ent.hold ? calBaseOf(form, ent) : undefined; form = { ...form, payment: { ...p, amount: mineP !== undefined ? mineP : calPayNow(p), early: { ...p.early, on, regular: p.amount } } }; }
  if (!(form.fields || []).some((f) => f.caps)) return form;
  let map = {}; try { map = (await readForm(env, ev.id)) || {}; } catch {}
  const used = calCapsUsed(form, map, "");
  return { ...form, fields: form.fields.map((f) => f.caps ? { ...f, _left: Object.fromEntries(Object.keys(f.caps).map((o) => [o, Math.max(0, f.caps[o] - (used[f.id][o] || 0))])) } : f) };
};
// ---- BIG EVENTS: capacity + waitlist, safe concurrent sign-ups, reminders ----
// Spots are claimed with ONE atomic D1 statement (table cal_spots) so two people can never take the last spot; everyone past the limit is "waitlist" (first come, first served).
// The event list itself is a single KV doc, so every sign-up re-reads it fresh and re-checks after writing (calMutate) — and KV allows ~1 write/second per key, so a rush retries with a short back-off.
let _spotsReady = null;
const spotsEnsure = async (env) => {
  if (!env.DB) return false;
  if (!_spotsReady) _spotsReady = env.DB.prepare("CREATE TABLE IF NOT EXISTS cal_spots (event_id TEXT NOT NULL, pid TEXT NOT NULL, at INTEGER, PRIMARY KEY (event_id, pid))").run().catch((e) => { _spotsReady = null; throw e; });
  await _spotsReady; return true;
};
const calCap = (ev) => Math.max(0, Number(ev && ev.capacity) || 0);
const calGoingN = (ev) => (ev.rsvps || []).filter((r) => r.status === "going").length;
const calWaitPos = (ev, pid) => { const w = (ev.rsvps || []).filter((r) => r.status === "waitlist").sort((a, b) => (a.at || 0) - (b.at || 0)); const i = w.findIndex((r) => r.id === pid); return i < 0 ? 0 : i + 1; };
const CAL_HOLD_MS = 35 * 60000; // someone on the waitlist is paying (card form open, or sending their e-Transfer): the spot is theirs for 35 minutes (Stripe's form closes after 31)
const calHolding = (r) => !!(r && r.status === "waitlist" && r.holdAt && Date.now() - r.holdAt < CAL_HOLD_MS);
const calCapInfo = (ev) => { const cap = calCap(ev); return cap ? { capacity: cap, spotsLeft: Math.max(0, cap - calGoingN(ev) - (ev.rsvps || []).filter(calHolding).length), waitCount: (ev.rsvps || []).filter((r) => r.status === "waitlist").length } : { capacity: 0 }; };
// What visitors may see: real numbers only when the "spots left" setting says so. Otherwise nothing is sent but "it's full".
const calPublicCap = (ev) => {
  const info = calCapInfo(ev), mode = ev.spotsAlert && ev.spotsAlert.mode;
  if (mode === "real" || (!mode && !info.capacity)) return info;
  return info.capacity && !info.spotsLeft ? { capacity: 1, spotsLeft: 0, countHidden: true } : { capacity: 0, countHidden: true };
};
// Take a spot (atomic). force = an admin adding/accepting someone: always allowed, even over the limit.
const calClaimSpot = async (env, ev, pid, force) => {
  const cap = calCap(ev); if (!cap || !(await spotsEnsure(env))) return true;
  for (const r of (ev.rsvps || []).filter((x) => x.status === "waitlist" && x.holdAt && !calHolding(x) && x.id !== pid)) await calReleaseSpot(env, ev.id, r.id); // opened the card form and never paid
  if (force) { await env.DB.prepare("INSERT OR IGNORE INTO cal_spots (event_id, pid, at) VALUES (?, ?, ?)").bind(ev.id, pid, Date.now()).run(); return true; }
  await env.DB.prepare("INSERT OR IGNORE INTO cal_spots (event_id, pid, at) SELECT ?, ?, ? WHERE (SELECT COUNT(*) FROM cal_spots WHERE event_id = ?) < ?").bind(ev.id, pid, Date.now(), ev.id, cap).run();
  return !!(await env.DB.prepare("SELECT 1 AS x FROM cal_spots WHERE event_id = ? AND pid = ?").bind(ev.id, pid).first());
};
const calSpotStatus = async (env, ev, pid) => ((await calClaimSpot(env, ev, pid, false)) ? "going" : "waitlist");
const calReleaseSpot = async (env, evId, pid) => { try { if (await spotsEnsure(env)) await env.DB.prepare("DELETE FROM cal_spots WHERE event_id = ? AND pid = ?").bind(evId, pid).run(); } catch {} };
// Rebuild the claims from the event's current "going" list (used when the limit is first set or changed).
const calSyncSpots = async (env, ev) => {
  if (!(await spotsEnsure(env))) return;
  const stmts = [env.DB.prepare("DELETE FROM cal_spots WHERE event_id = ?").bind(ev.id)];
  if (calCap(ev)) for (const r of (ev.rsvps || []).filter((x) => x.status === "going" || calHolding(x))) stmts.push(env.DB.prepare("INSERT OR IGNORE INTO cal_spots (event_id, pid, at) VALUES (?, ?, ?)").bind(ev.id, r.id, r.at || Date.now()));
  await env.DB.batch(stmts);
};
const sleepMs = (n) => new Promise((r) => setTimeout(r, n));
// ---- Readable event links: 4dasistas.ca/#/form/big-dinner instead of a random id. Slug = the title; a clash adds the date. Old random-id links and old slugs keep working. ----
const CAL_SLUG_RESERVED = new Set(["tbd", "form", "new", "paid", "rsvp", "attendees", "interest", "message"]);
const calSlugify = (t) => String(t || "").replace(/^.*\/form\//i, "").replace(/[?#].*$/, "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50).replace(/-+$/g, "");
const calMakeSlug = (all, ev) => {
  const taken = (x) => CAL_SLUG_RESERVED.has(x) || all.some((e) => e !== ev && e.id !== ev.id && (e.slug === x || (e.oldSlugs || []).includes(x))) || /^[0-9a-f]{8}-[0-9a-f]{4}-/.test(x);
  const base = calSlugify(ev.title) || "event";
  for (const c of [base, ev.date ? `${base}-${ev.date}` : ""]) if (c && !taken(c)) return c;
  for (let i = 2; i < 100; i++) { const c = `${base}-${i}`; if (!taken(c)) return c; }
  return `${base}-${crypto.randomUUID().slice(0, 4)}`;
};
const calEnsureSlugs = (all) => { let changed = false; for (const e of all) if (!e.slug) { e.slug = calMakeSlug(all, e); changed = true; } return changed; };
const calFind = (all, key) => {
  key = String(key || "");
  const hit = all.find((e) => e.id === key || e.slug === key) || all.find((e) => (e.oldSlugs || []).includes(key));
  if (hit) return hit;
  // Forgiving: a whole pasted link, a stray ?utm/#, capitals, or a few extra characters tacked on the end (e.g. "...-talk-23") still finds the event
  let k = key; try { k = decodeURIComponent(k); } catch {}
  k = k.replace(/[?#&].*$/, "").replace(/^.*\/form\//i, "").replace(/\/+$/, "").trim().toLowerCase();
  if (!k) return null;
  const same = all.find((e) => e.id === k || e.slug === k || (e.oldSlugs || []).includes(k));
  if (same) return same;
  const slugs = (e) => [e.slug, ...(e.oldSlugs || [])].filter(Boolean);
  const near = all.filter((e) => slugs(e).some((sl) => sl.length >= 6 && (k.startsWith(sl + "-") || (k.length >= 6 && sl.startsWith(k)))));
  return near.length === 1 ? near[0] : null;
};
const calBackfillSlugs = (env) => calWithLock(env, "cal:events", async () => { const all = await readClubCal(env); if (calEnsureSlugs(all)) await writeClubCal(env, all); }).catch(() => {});
// A tiny lock in D1 (one atomic statement) so two sign-ups never read-modify-write the same KV doc at once. Expires by itself after 8s.
let _lockReady = null;
const calWithLock = async (env, key, fn) => {
  let held = false;
  try {
    if (env.DB) {
      if (!_lockReady) _lockReady = env.DB.prepare("CREATE TABLE IF NOT EXISTS cal_locks (k TEXT PRIMARY KEY, exp INTEGER NOT NULL)").run().catch((e) => { _lockReady = null; throw e; });
      await _lockReady;
      for (let i = 0; i < 50 && !held; i++) {
        const r = await env.DB.prepare("INSERT INTO cal_locks (k, exp) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET exp = excluded.exp WHERE cal_locks.exp < ?").bind(key, Date.now() + 8000, Date.now()).run();
        if (r && r.meta && r.meta.changes > 0) held = true; else await sleepMs(100 + (i % 5) * 40);
      }
    }
  } catch (e) { console.log("calWithLock", String(e && e.message)); }
  try { return await fn(); }
  finally { if (held) await env.DB.prepare("DELETE FROM cal_locks WHERE k = ?").bind(key).run().catch(() => {}); }
};
// Fresh read → change → write → check it stuck (KV is one doc for all events, so two sign-ups at once could otherwise overwrite each other).
const calMutate = (env, evId, fn, verify) => calWithLock(env, "cal:events", () => calMutateRaw(env, evId, fn, verify));
const calMutateRaw = async (env, evId, fn, verify) => {
  for (let i = 0; i < 5; i++) {
    try {
      const all = await readClubCal(env), ev = all.find((e) => e.id === evId); if (!ev) return null;
      fn(ev); await writeClubCal(env, all);
      const chk = (await readClubCal(env)).find((e) => e.id === evId);
      if (chk && (!verify || verify(chk))) return chk;
    } catch (e) { console.log("calMutate retry", String(e && e.message)); }
    await sleepMs(350 * (i + 1));
  }
  return null;
};
// Paying by e-Transfer: a NEW sign-up only goes through with a screenshot of the e-Transfer. Not needed when it's free, when they pay by card right after, or when the event is full (waitlist: pay once there's a spot).
const RECEIPT_MSG = "Please upload a screenshot of your e-Transfer to finish signing up. (Don't see where? Refresh the page.)";
// Ways to pay for THIS event: the organizer can switch card or e-Transfer off. e-Transfer always stays when a card can't take the payment.
const calCardOn = (env, ev) => stripeOn(env) && !(ev.form && ev.form.payment && ev.form.payment.noCard);
const CARD_ONLY_MSG = "This event is paid by card, Apple Pay or Google Pay. (Don't see it? Refresh the page.)", ET_ONLY_MSG = "This event is paid by e-Transfer. (Don't see it? Refresh the page.)";
const calEtOff = (env, ev, total) => !!(ev.form && ev.form.payment && ev.form.payment.noEt) && stripeOn(env) && total >= 0.5;
const calReceiptDue = (ev, body, env, answers) => {
  const form = ev.form; if (!form || !form.payment || form.payment.later) return false; const b = body || {}, total = calAddonSelection(form, b.addons, answers).total;
  if (!(total > 0 || (total == null && form.payment.required))) return false;
  if (calCardOn(env, ev) && total >= 0.5 && b.payHow === "card") return false; // by card: see calHold
  const cap = calCapInfo(ev); return !(cap.capacity && !cap.spotsLeft);
};
// Paying by card: the sign-up is only HELD (status "unpaid": no spot, not counted, no confirmation) until Stripe says the money went through.
const calHold = (ev, body, env, answers) => { const form = ev.form, b = body || {}; if (!form || !form.payment || form.payment.later || b.payHow !== "card" || !calCardOn(env, ev)) return false; if (!(calAddonSelection(form, b.addons, answers).total >= 0.5)) return false; const cap = calCapInfo(ev); return !(cap.capacity && !cap.spotsLeft); };
const calHoldOld = (ent) => !!(ent && ent.hold && Date.now() - ent.hold > 45 * 60000); // they walked away: their time slot / number is free again
// The held sign-up is real now (paid by card, or they switched to an e-Transfer receipt): confirm it to them and to the organizer.
const calHoldDone = async (env, ctx, ev, r, o) => {
  const map = (await readForm(env, ev.id).catch(() => ({}))) || {}, ent = map[r.id] || map[r.was] || {}, pid = map[r.id] ? r.id : r.was && map[r.was] ? r.was : r.id;
  if (ent.hold) { const { hold, ...rest } = ent; await calFormPut(env, ev.id, pid, rest); }
  const sel = calAddonSelection(ev.form, ent.addons, ent.answers, calBaseOf(ev.form, ent)), email = okEmail(ent.email) || okEmail(r.email) || (o.took ? await calMailOf(env, ent, r) : "");
  notifyAdminOfFormSignup(env, ctx, ev, { name: r.name || ent.name, contact: [ent.contact, email].filter(Boolean).join(" · ") }, ent.answers || {}, sel, { payHow: o.paid ? "card" : "etransfer", paidNow: !!o.paid, receiptId: o.receiptId, took: !!o.took });
  calConfirmEmail(env, ctx, ev, { ...(String(r.id).startsWith("g:") ? { gid: r.id } : {}), answers: ent.answers || {}, receiptId: o.receiptId, paid: !!o.paid, name: r.name || ent.name, email, status: r.status, total: ent.total, addons: sel.labels });
};
// Stripe says this was paid (its message to us, or our own check right after they pay). Safe to run twice.
const calCardPaid = async (env, ctx, evId, uid, cents) => {
  let newly = false, held = false, took = false, rr = null;
  const upd = await calMutate(env, evId, (e) => { const r = (e.rsvps || []).find((x) => x.id === uid || x.was === uid); if (!r) return; rr = r; if (r.paid) return; if (r.status === "unpaid" || r.status === "waitlist") { took = r.status === "waitlist"; r.status = "going"; held = true; delete r.holdAt; delete r.wl; } r.paid = true; r.paidVia = "stripe"; r.paidAt = Date.now(); r.log = [...(Array.isArray(r.log) ? r.log : []), { at: Date.now(), what: "Paid by card (Stripe)" }].slice(-30); if (cents > 0) r.paidAmount = cents / 100; delete r.claimedPaid; newly = true; });
  if (!rr) { sendAdminEmail(env, ctx, "⚠️ Card payment without a sign-up", emailShell(env, { emoji: "⚠️", title: "A card payment has no sign-up", preheader: "Please check Stripe", body: `<p style="margin:0 0 10px">Someone paid ${cents > 0 ? `<strong>$${(cents / 100).toFixed(2)}</strong> ` : ""}by card, but their sign-up isn't on the event any more (it may have been removed or the event cancelled). Look it up in Stripe, then add or refund them.</p>`, footer: `Event ${escapeHtml(String(evId))}` })); return false; }
  if (newly && upd) { if (held) { await calClaimSpot(env, upd, rr.id, true); await calHoldDone(env, ctx, upd, rr, { paid: true, took }); } calPaidNotify(env, ctx, upd, rr); }
  return true;
};
const calSessionPaid = async (env, ctx, evId, pid, sid) => { // right after paying: ask Stripe directly instead of waiting for its message
  if (!/^cs_[A-Za-z0-9_]{10,120}$/.test(String(sid || ""))) return false;
  try { const r = await fetch(`https://api.stripe.com/v1/checkout/sessions/${sid}`, { headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}` } }), j = await r.json(); if (!r.ok || j.payment_status !== "paid" || !j.metadata || j.metadata.ev !== evId || j.metadata.uid !== pid) return false; return await calCardPaid(env, ctx, evId, pid, Number(j.amount_total) || 0); } catch (e) { console.error("session check", String(e)); return false; }
};
// → { r } (the picture, or null when none is needed) or { error }
const calReceiptIn = (ev, body, env, answers) => { const sent = body && body.receipt, r = sent ? receiptRead(sent) : null; if (sent && !r) return { error: "That picture couldn't be read. Please try another screenshot (JPG or PNG).", needReceipt: true }; { const f = ev.form, cap = calCapInfo(ev); if (f && f.payment && !f.payment.later && (body || {}).payHow !== "card" && !(cap.capacity && !cap.spotsLeft) && calEtOff(env, ev, calAddonSelection(f, (body || {}).addons, answers).total)) return { error: CARD_ONLY_MSG }; } return !r && calReceiptDue(ev, body, env, answers) ? { error: RECEIPT_MSG, needReceipt: true } : { r }; };
const calAddRsvp = (env, evId, entry) => calMutate(env, evId, (ev) => { ev.rsvps = (ev.rsvps || []).filter((r) => r.id !== entry.id).concat([entry]); }, (chk) => (chk.rsvps || []).some((r) => r.id === entry.id));
const calDropRsvp = (env, evId, pid) => calMutate(env, evId, (ev) => { ev.rsvps = (ev.rsvps || []).filter((r) => r.id !== pid); }, (chk) => !(chk.rsvps || []).some((r) => r.id === pid));
// A person's saved form answers live in one KV map per event; same fresh-write-verify treatment. Returns the merged map.
// When the organiser renames a time slot / activity, move everyone's saved picks to the new wording (same position, or the closest wording).
const calNorm = (t) => String(t || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const calSim = (a, b) => { const A = new Set(calNorm(a).split(" ").filter(Boolean)), B = new Set(calNorm(b).split(" ").filter(Boolean)); if (!A.size || !B.size) return 0; let n = 0; A.forEach((w) => { if (B.has(w)) n++; }); return n / Math.max(A.size, B.size); };
const calMigrateAnswers = (env, evId, oldForm, newForm) => calWithLock(env, "calform:" + evId, async () => {
  if (!oldForm || !newForm) return 0;
  const maps = {};
  for (const nf of newForm.fields || []) {
    if ((nf.type !== "choice" && nf.type !== "multi") || nf.unique || nf.id === CAL_DQ) continue;
    const of = (oldForm.fields || []).find((x) => x.id === nf.id && x.type === nf.type); if (!of) continue;
    const O = of.options || [], N = nf.options || [], gone = O.filter((o) => !N.includes(o)), fresh = N.filter((o) => !O.includes(o)); if (!gone.length || !fresh.length) continue;
    const m = {}, used = new Set();
    for (const o of gone) {
      let to = "";
      if (O.length === N.length && N[O.indexOf(o)] && fresh.includes(N[O.indexOf(o)])) to = N[O.indexOf(o)];
      else { let best = 0; for (const c of fresh) { if (used.has(c)) continue; const sc = calSim(o, c); if (sc > best) { best = sc; to = c; } } if (best < 0.5) to = ""; }
      if (to) { m[o] = to; used.add(to); }
    }
    if (Object.keys(m).length) maps[nf.id] = m;
  }
  if (!Object.keys(maps).length) return 0;
  let map = {}; try { map = (await readForm(env, evId)) || {}; } catch {}
  let n = 0;
  for (const ent of Object.values(map)) for (const [fid, m] of Object.entries(maps)) {
    const v = ent && ent.answers && ent.answers[fid]; if (v === undefined) continue;
    if (Array.isArray(v)) { const nv = [...new Set(v.map((x) => m[x] || x))]; if (nv.join("|") !== v.join("|")) { ent.answers[fid] = nv; n++; } }
    else if (m[v]) { ent.answers[fid] = m[v]; n++; }
  }
  if (n) await writeForm(env, evId, map);
  return n;
});
const calFormPut = (env, evId, pid, entry) => calWithLock(env, "calform:" + evId, () => calFormPutRaw(env, evId, pid, entry));
const calFormPutRaw = async (env, evId, pid, entry) => {
  for (let i = 0; i < 5; i++) {
    try {
      let map = {}; try { map = (await readForm(env, evId)) || {}; } catch {}
      map[pid] = entry; await writeForm(env, evId, map);
      let chk = {}; try { chk = (await readForm(env, evId)) || {}; } catch {}
      if (chk[pid]) return chk;
    } catch (e) { console.log("calFormPut retry", String(e && e.message)); }
    await sleepMs(350 * (i + 1));
  }
  return { [pid]: entry };
};
// ⏳ THE WAITLIST. When a spot opens, everyone waiting gets an email with their own "Take my spot" link; the first to take it (and pay, if the event costs something) gets it.
// Whoever takes a spot stops getting these; everyone else hears about the next one too. ev.wlRound = how many times spots have opened, ev.wlOpen = spots open when we last looked, r.wlR / wlN / wlAt = the last round, how many emails, when.
const calSpotTok = (env, evId, pid) => hmacHex(`spot:${env.ADMIN_PASSWORD || ""}`, `${evId}:${pid}`);
const calHadSpot = (r) => !!r && (r.status === "going" || calHolding(r));
const calRoom = (ev) => (calCap(ev) ? calCapInfo(ev).spotsLeft : 999);
const calPaying = (ev) => (ev.rsvps || []).filter((r) => r.status === "unpaid" && Date.now() - (r.at || 0) < CAL_HOLD_MS).length; // new people with the card form open right now
const calWho = (r) => `${String(r.name || "").trim().toLowerCase()}|${String(r.email || "").trim().toLowerCase()}`;
const calMailOf = async (env, ent, r) => { const e = okEmail(ent && ent.email) || okEmail(r.email) || okEmail(ent && ent.contact); if (e || String(r.id).startsWith("g:")) return e; const u = await readUser(env, r.id).catch(() => null); return okEmail(u && u.email); };
const WL_GAP = 10 * 60000; // two people cancelling at once = one email, not two within ten minutes
// Works out who is due an email now (and marks them, when mark = true). Same rules for the look before and the real thing.
const calWaitDue = (ev, freed, mark) => {
  const now = Date.now(), room = calRoom(ev), before = JSON.stringify([ev.wlRound || 0, ev.wlOpen || 0]);
  let changed = false; // opened the card form (or signed up again) and never paid: back in line
  for (const r of ev.rsvps || []) { if (r.status === "waitlist" && r.holdAt && !calHolding(r)) { delete r.holdAt; if (room > 0) { freed = true; r.wlSkip = (ev.wlRound || 0) + 1; } changed = true; } else if (r.status === "unpaid" && r.wl && now - (r.at || 0) > CAL_HOLD_MS) { r.status = "waitlist"; r.at = r.wl; delete r.wl; changed = true; } }
  if (room > 0 && (freed || room > (ev.wlOpen || 0))) ev.wlRound = (ev.wlRound || 0) + 1;
  ev.wlOpen = room; const round = ev.wlRound || 0, todo = [];
  if (room > 0) {
    const inAlready = new Set((ev.rsvps || []).filter((r) => r.status === "going" && r.email).map(calWho));
    for (const r of ev.rsvps || []) {
      if (r.status !== "waitlist" || r.holdAt || r.wlR === round || r.wlSkip === round || (r.wlAt && now - r.wlAt < WL_GAP) || (r.email && inAlready.has(calWho(r)))) continue;
      todo.push(r.id); if (mark) { r.wlR = round; r.wlAt = now; r.wlN = (r.wlN || 0) + 1; }
    }
  }
  return { todo, room, dirty: changed || todo.length > 0 || before !== JSON.stringify([ev.wlRound || 0, ev.wlOpen || 0]) };
};
const calSpotMail = (env, ev, p) => {
  const origin = env.SITE_ORIGIN || "https://4dasistas.ca", t = calTicketBits(env, ev, p.pick, false), n = p.room, url = escapeHtml(p.url);
  return regMail(origin, { icon: "going", heading: "A spot just opened up!", preheader: [escapeHtml(ev.title), ...t.rows.map((r) => r[2] || r[1])].join(" · "),
    intro: `Hi ${escapeHtml(calFirst(p.name))}, ${n === 1 ? "there's one spot open" : n < 900 ? `there are ${n} spots open` : "there's room"} at this event. It goes to whoever takes it first.`,
    body: rmTicket({ ...t, link: url, pill: n === 1 ? "1 spot open" : n < 900 ? `${n} spots open` : "Spots open", stub: p.due ? [["To pay", escapeHtml(p.due)]] : [] }),
    buttons: rmBtn(url, "Take my spot"), after: `${p.due ? "You pay when you take the spot. " : ""}If it's gone by the time you open this, you stay on the waitlist and we'll email you the next time. Don't need it any more? You can leave the waitlist from the same page.`,
    footer: "The link is just for you, so please don't share it. Questions? Just reply, or write to admin@4dasistas.ca." });
};
const calDueNow = (env, ev, r, ent) => { // what this person still has to do about payment before the spot is theirs
  const pay = ev.form && ev.form.payment, raw = ent && ent.total != null ? ent.total : r.due, total = raw == null || !Number.isFinite(Number(raw)) ? null : Number(raw);
  const owes = !!pay && !r.paid && !r.volunteer && !r.receipt && (total > 0 || (total == null && !!pay.required)), need = owes && !pay.later;
  const card = need && calCardOn(env, ev) && total >= 0.5 && total <= 5000, et = need && !(card && calEtOff(env, ev, total));
  return { pay, total, owes, need, card, et };
};
// freed = someone who had a spot just left. Safe to run any time: it only writes and emails when there is something to do.
const calWaitRun = async (env, ctx, evId, freed) => {
  try {
    const peek = (await readClubCal(env)).find((e) => e.id === evId); if (!peek || peek.tbd || calLast(peek) < bmToronto() || !(peek.rsvps || []).some((r) => r.status === "waitlist" || r.wl)) return;
    if (!calWaitDue(JSON.parse(JSON.stringify(peek)), freed, false).dirty) return;
    let due = { todo: [], room: 0 }, gone = [];
    const ev = await calMutate(env, evId, (e) => { gone = (e.rsvps || []).filter((r) => r.status === "waitlist" && r.holdAt && !calHolding(r)).map((r) => r.id); due = calWaitDue(e, freed, true); }); if (!ev) return;
    for (const id of gone) await calReleaseSpot(env, evId, id);
    if (!due.todo.length) return;
    const map = (await readForm(env, evId).catch(() => ({}))) || {}, origin = env.SITE_ORIGIN || "https://4dasistas.ca", mails = [];
    for (const id of due.todo) {
      const r = (ev.rsvps || []).find((x) => x.id === id); if (!r) continue; const ent = map[id] || map[r.was] || {}, to = await calMailOf(env, ent, r); if (!to) continue;
      const d = calDueNow(env, ev, r, ent), url = `${origin}/?spot=${encodeURIComponent(evId)}&g=${encodeURIComponent(id)}&t=${await calSpotTok(env, evId, id)}#/form/${ev.slug || ev.id}`;
      mails.push({ id, mail: { from: env.FROM_EMAIL || "4DASISTAS <updates@4dasistas.ca>", to: [to], subject: `A spot opened up: ${ev.title}`, html: calSpotMail(env, ev, { name: r.name, pick: r.pick, room: due.room, url, due: d.need && d.total > 0 ? `$${d.total.toFixed(2).replace(/\.00$/, "")} CAD` : "" }), reply_to: CAL_ADMIN_MAIL } });
    }
    const bad = [];
    if (env.RESEND_API_KEY) for (let i = 0; i < mails.length; i += 100) { const part = mails.slice(i, i + 100); let okd = false; try { const rs = await postResendMany(env, part.map((x) => x.mail)); okd = rs.ok; if (!okd) console.error("waitlist emails", rs.status, (await rs.text()).slice(0, 200));
      if (!okd && rs.status >= 400 && rs.status < 500 && rs.status !== 429) { okd = true; for (const [k, x] of part.entries()) { if (k >= 25) { bad.push(x.id); continue; } if (k) await sleepMs(550); const one = await postResend(env, x.mail).catch(() => null); if (!one || !one.ok) bad.push(x.id); } } // one wrong address must not stop everyone else's email
    } catch (e) { console.error("waitlist emails", String(e)); } if (!okd) bad.push(...part.map((x) => x.id)); }
    if (bad.length) await calMutate(env, evId, (e) => { for (const r of e.rsvps || []) if (bad.includes(r.id)) { r.wlN = Math.max(0, (r.wlN || 1) - 1); delete r.wlAt; r.wlF = (r.wlF || 0) + 1; if (r.wlF < 4) delete r.wlR; } }); // tried again a few minutes later, three more times at most
    for (const id of due.todo.filter((x) => !String(x).startsWith("g:")).slice(0, 10)) await sendPushToUser(env, id, { title: "A spot opened up! 🎉", body: `${ev.title}: first to take it gets it.`, url: `/#/form/${ev.slug || ev.id}`, cat: "events" }).catch(() => {});
  } catch (e) { console.error("waitlist run failed", String(e && e.stack || e)); }
};
const calWaitCron = async (env, ctx) => { const today = bmToronto(); for (const e of await readClubCal(env)) if (!e.tbd && calLast(e) >= today && (e.rsvps || []).some((r) => r.status === "waitlist" || r.wl)) await calWaitRun(env, ctx, e.id, false); };
const calLetInMail = async (env, ctx, ev, r) => { // the organizer let someone in from the waitlist: they get their "You're in" email
  const map = (await readForm(env, ev.id).catch(() => ({}))) || {}, ent = map[r.id] || map[r.was] || {}, sel = calAddonSelection(ev.form, ent.addons, ent.answers, calBaseOf(ev.form, ent));
  calConfirmEmail(env, ctx, ev, { ...(String(r.id).startsWith("g:") ? { gid: r.id } : {}), answers: ent.answers || {}, paid: !!(r.paid || r.receipt), name: r.name || ent.name, email: await calMailOf(env, ent, r), status: "going", total: ent.total, addons: sel.labels });
};
// The "Take my spot" pop-up (GET) and its buttons (POST). The private token in the email says who it is, so nobody has to log in.
const calSpotApi = async (request, url, env, ctx, ev, rate, out) => {
  const M = request.method; let b = {}; if (M === "POST") { try { b = (await request.json()) || {}; } catch {} } else if (M !== "GET") return out({ error: "Not found" }, 404);
  const g = String((M === "GET" ? url.searchParams.get("g") : b.g) || ""), t = String((M === "GET" ? url.searchParams.get("t") : b.t) || "");
  if (!/^(g:)?[\w-]{4,40}$/.test(g) || !sameSig(t, await calSpotTok(env, ev.id, g))) return out({ error: "This link isn't valid. Please use the link from your email." }, 403);
  const r = (ev.rsvps || []).find((x) => x.id === g) || (ev.rsvps || []).find((x) => x.was === g), past = calLast(ev) < bmToronto();
  if (!r) return out({ error: "You're not on the waitlist for this event any more. You can sign up again on the event page.", gone: true }, 404);
  const map = (await readForm(env, ev.id).catch(() => ({}))) || {}, ent = map[r.id] || map[r.was] || {}, d = calDueNow(env, ev, r, ent), mineNow = calHolding(r), room = calRoom(ev), busy = calPaying(ev), open = mineNow || room - busy > 0;
  const event = { title: ev.title, date: ev.date, endDate: ev.endDate || "", altDates: calOpts(ev).slice(1), time: ev.time || "" };
  if (M === "GET") return out({ ok: true, name: r.name || ent.name || "", status: r.status, event, past, open, left: Math.min(99, Math.max(0, room - busy)), busy: !open && room > 0, need: d.need, card: d.card, et: d.et, total: d.total, payLater: d.owes && !d.need, ...(d.need ? { form: { fields: [], payment: { ...d.pay, addons: [], amount: d.total != null ? String(d.total) : d.pay.amount } } } : {}) });
  if (!rate()) return out({ error: "Slow down a little — try again in a minute" }, 429);
  if (b.session) return out({ ok: true, paid: !!(r.paid || (await calSessionPaid(env, ctx, ev.id, r.id, b.session)) || (r.was && (await calSessionPaid(env, ctx, ev.id, r.was, b.session)))) });
  if (r.status === "going") return b.action === "leave" ? out({ error: "You already have a spot. To cancel it, open the event page." }, 409) : out({ ok: true, status: "going" });
  if (r.status !== "waitlist") return out({ error: "You're not on the waitlist for this event any more." }, 409);
  if (b.action === "leave") { await calNoteCancel(env, ctx, ev, r.id, r); await calDropRsvp(env, ev.id, r.id); ctx.waitUntil(calAfterRemoval(env, ctx, ev.id, r.id, mineNow)); return out({ ok: true, left: true }); }
  if (past) return out({ error: "This event has already happened" }, 400);
  const FULL = { error: busy && room > 0 ? "Someone is paying for that spot right now. Try again in about half an hour. If they don't finish, it can be yours." : "Someone just took that spot. You're still on the waitlist, and we'll email you the next time one opens.", full: true };
  if (b.receipt && !open) FULL.error = "The spot was taken before your screenshot arrived. You're still on the waitlist. If you already sent the money, email admin@4dasistas.ca and we'll sort it out.";
  if (!open) return out(FULL, 409);
  const byCard = d.need && b.payHow === "card", sending = d.need && d.et && b.action === "hold"; let pic = null;
  if (byCard && !d.card) return out({ error: ET_ONLY_MSG }, 400);
  if (d.need && !byCard && !sending) { if (!d.et) return out({ error: CARD_ONLY_MSG }, 400); if (!b.receipt) return out({ error: "Please add a screenshot of your e-Transfer to take the spot.", needReceipt: true }, 400); pic = receiptRead(b.receipt); if (!pic) return out({ error: "That picture couldn't be read. Please try another screenshot (JPG or PNG).", needReceipt: true }, 400); }
  let got = await calClaimSpot(env, ev, r.id, false);
  if (!got) { await sleepMs(2500); const now = (await readClubCal(env)).find((e) => e.id === ev.id); if (now && calRoom(now) - calPaying(now) > 0) { await calSyncSpots(env, now); got = await calClaimSpot(env, now, r.id, false); } } // the list says there's room but the spot counter disagrees: count again
  if (!got) return out(FULL, 409);
  const undo = async (msg, code) => { await calReleaseSpot(env, ev.id, r.id); return out({ error: msg }, code); };
  if (byCard || sending) {
    const held = await calMutate(env, ev.id, (e) => { const x = (e.rsvps || []).find((q) => q.id === r.id); if (x && x.status === "waitlist") x.holdAt = Date.now(); e.wlOpen = calRoom(e); }, (e) => { const x = (e.rsvps || []).find((q) => q.id === r.id); return !!x && (x.status !== "waitlist" || !!x.holdAt); });
    if (!held) return undo("That didn't save. Please try again.", 503);
    if (sending) return out({ ok: true, held: true });
    const cs = await calStripeSession(env, ev, r.id, r.name || "Guest", d.total, 31);
    if (!cs) { await calMutate(env, ev.id, (e) => { const x = (e.rsvps || []).find((q) => q.id === r.id); if (x) delete x.holdAt; }); return undo("Couldn't open the card form. Please try again.", 502); }
    return out({ ok: true, clientSecret: cs, pk: env.STRIPE_PUBLISHABLE_KEY || "" });
  }
  let rid = ""; if (pic) { try { rid = await receiptSave(env, ev.id, r.id, pic); } catch (e) { console.error("receipt", String(e)); return undo("Your screenshot didn't save. Please try again.", 503); } }
  const done = await calMutate(env, ev.id, (e) => { const x = (e.rsvps || []).find((q) => q.id === r.id); if (!x) return; x.status = "going"; delete x.holdAt; if (rid) { x.claimedPaid = Date.now(); x.receipt = rid; } x.log = [...(Array.isArray(x.log) ? x.log : []), { at: Date.now(), what: rid ? "Took a waitlist spot and uploaded an e-Transfer receipt" : "Took a waitlist spot" }].slice(-30); e.wlOpen = calRoom(e); }, (e) => (e.rsvps || []).some((x) => x.id === r.id && x.status === "going"));
  if (!done) return undo("That didn't save. Please try again.", 503);
  await calHoldDone(env, ctx, done, done.rsvps.find((x) => x.id === r.id), { took: true, receiptId: rid || undefined });
  return out({ ok: true, status: "going" });
};
// ❌ A member cancelled their spot: keep their sign-up marked "cancelled", tell the main admin with an on-screen notice (until she taps Got it) AND an email.
const ADMIN_NOTES_KEY = "adminnotes";
const readAdminNotes = async (env) => { try { const a = JSON.parse((await env.SITE_DATA.get(ADMIN_NOTES_KEY)) || "[]"); return Array.isArray(a) ? a : []; } catch { return []; } };
const calNoteCancel = async (env, ctx, ev, uid, prev) => {
  try {
    if (!prev) return; // wasn't signed up: nothing was cancelled
    let map = {}; try { map = (await readForm(env, ev.id)) || {}; } catch {}
    const name = String((map[uid] && map[uid].name) || prev.name || "Someone");
    if (map[uid]) { map[uid].cancelledAt = Date.now(); await writeForm(env, ev.id, map); }
    const notes = await readAdminNotes(env);
    notes.unshift({ id: crypto.randomUUID(), at: Date.now(), kind: "cancel", evId: ev.id, evTitle: ev.title || "", evDate: ev.date || "", name, was: prev.status || "going" });
    await env.SITE_DATA.put(ADMIN_NOTES_KEY, JSON.stringify(notes.slice(0, 100)));
    const origin = env.SITE_ORIGIN || "https://4dasistas.ca";
    sendAdminEmail(env, ctx, `Cancelled: ${name} → ${ev.title}`, emailShell(env, { emoji: "❌", title: "Registration cancelled", preheader: `${name} → ${ev.title}`, body: `<p style="margin:0 0 6px"><strong>${escapeHtml(name)}</strong> cancelled ${prev.status === "waitlist" ? "their waitlist spot" : "their spot"} for</p><p style="margin:0 0 14px"><strong>${escapeHtml(ev.title)}</strong>${ev.date ? " · " + escapeHtml(ev.date) : ""}</p>${emailBtn(`${origin}/#/admin`, "Open the attendee list")}`, footer: "They are shown as Cancelled in the attendee list. If there's a waitlist, everyone on it gets an email when a spot opens." }));
  } catch (e) { console.error("calNoteCancel failed", String(e && e.message)); }
};
const calAfterRemoval = async (env, ctx, evId, pid, hadSpot) => { await calReleaseSpot(env, evId, pid); await calWaitRun(env, ctx, evId, !!hadSpot); };
// Automatic reminders (run from the hourly cron): 2 days before and the morning of (Toronto 8am–8pm), plus ~2 hours before the start
// when the event has a time like "6:30 PM" — to everyone going who has the app/push on.
// A few people per run (each push costs several subrequests) with progress kept in KV, so a big event is covered within a few hours.
// 📧 Custom emails to attendees: save as a draft, schedule, or send. Kept per event in KV `emailq:<eventId>`; the hourly cron sends the scheduled ones that are due.
const emailQKey = (id) => `emailq:${id}`;
const readEmailQ = async (env, id) => { try { const a = JSON.parse((await env.SITE_DATA.get(emailQKey(id))) || "[]"); return Array.isArray(a) ? a : []; } catch { return []; } };
const sendEventEmailOne = async (env, ctx, ev, map, uid, o) => {
  const ent = map[uid], r = (ev.rsvps || []).find((x) => x.id === uid);
  if (!ent || !r) return { error: "That sign-up wasn't found" };
  let email = okEmail(ent.email) || okEmail(ent.contact);
  if (!email && !String(uid).startsWith("g:")) { const u = await readUser(env, uid); email = okEmail(u && u.email); }
  if (!email) return { error: "We don't have an email address for them" };
  const pay = (ev.form && ev.form.payment) || {};
  calConfirmEmail(env, ctx, ev, { mode: ["updated", "reminder"].includes(o.mode) ? o.mode : "", customMsg: String(o.message || "").slice(0, 3000), subject: String(o.subject || "").replace(/[\r\n]+/g, " ").trim(), changes: [], answers: ent.answers, name: ent.name, email, status: r.status, paid: !!r.paid, total: ent.total, addons: (pay.addons || []).filter((a) => (ent.addons || []).includes(a.id)).map((a) => a.label) });
  return { ok: true, to: email };
};
const emailQRun = async (env, ctx) => {
  let keys = []; try { keys = (await env.SITE_DATA.list({ prefix: "emailq:" })).keys || []; } catch { return; }
  if (!keys.length) return;
  const events = await readClubCal(env), now = Date.now();
  for (const k of keys) {
    const evId = k.name.slice(7); let q = await readEmailQ(env, evId);
    const due = q.filter((x) => x.status === "scheduled" && x.sendAt && x.sendAt <= now);
    if (!due.length) continue;
    due.forEach((x) => { x.status = "sending"; }); await env.SITE_DATA.put(emailQKey(evId), JSON.stringify(q)); // claim first, so a second cron run can't send it twice
    const ev = events.find((e) => e.id === evId); let map = {}; try { map = (await readForm(env, evId)) || {}; } catch {}
    for (const x of due) {
      let sent = 0, skipped = 0;
      if (ev) for (const uid of (x.userIds || []).slice(0, 300)) { const r = await sendEventEmailOne(env, ctx, ev, map, String(uid), x).catch(() => ({ error: "failed" })); if (r.ok) sent++; else skipped++; }
      x.status = "sent"; x.sentAt = Date.now(); x.sent = sent; x.skipped = skipped;
    }
    await env.SITE_DATA.put(emailQKey(evId), JSON.stringify(q));
  }
};
const calStartMin = (t) => { const m = String(t || "").match(/(\d{1,2})(?::(\d{2}))?\s*(a\.?m|p\.?m)?/i); if (!m) return null; let h = Number(m[1]) % 12; const ap = (m[3] || "").toLowerCase(); if (ap.startsWith("p") || (!ap && h >= 1 && h < 8)) h += 12; return h * 60 + Number(m[2] || 0); };
// What the reminder queue needs from here (see reminders.js).
const torontoMin = () => { const [h, m] = new Date().toLocaleString("en-GB", { timeZone: "America/Toronto", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).split(":").map(Number); return h * 60 + m; };
const remArgs = (ev, r, ent, w) => ({ mode: "reminder", customMsg: w.message, subject: w.subject, answers: (ent && ent.answers) || {}, name: (ent && ent.name) || r.name || "", status: "going", paid: !!r.paid, total: ent ? ent.total : undefined, ...(ent && String(r.id).startsWith("g:") ? { gid: r.id } : {}), addons: (((ev.form && ev.form.payment) || {}).addons || []).filter((a) => ((ent && ent.addons) || []).includes(a.id)).map((a) => a.label) });
const remRun = async (env, ev, p) => { let job = null; calConfirmEmail(env, { waitUntil: (x) => { job = x; } }, ev, p); return job; };
const remKit = () => ({ today: bmToronto, nowMin: torontoMin, startMin: calStartMin, calEach, readClubCal, readForm, when: (ev) => calWhen(ev),
  mail: async (env, ev, r, ent, w) => { // "sent" | "noemail" | "failed"
    let email = okEmail(ent && ent.email) || okEmail(ent && ent.contact) || okEmail(r.email);
    if (!email && !String(r.id).startsWith("g:")) { const u = await readUser(env, r.id); email = okEmail(u && u.email); }
    if (!email) return "noemail";
    const p = { ...remArgs(ev, r, ent, w), email }; let ok = await remRun(env, ev, p);
    if (ok === false) { await sleepMs(1500); ok = await remRun(env, ev, p); } // refused (too many at once): one more try
    return ok ? "sent" : "failed";
  },
  preview: async (env, ev, r, ent, w) => { const cap = []; await remRun({ ...env, __capture: cap, RESEND_API_KEY: "preview" }, ev, { ...remArgs(ev, r, ent, w), email: "preview@example.com" }); return { subject: (cap[0] || {}).subject || "", html: (cap[0] || {}).html || "", name: r.name || "" }; },
  tell: async (env, list) => {
    if (!env.RESEND_API_KEY || !env.ADMIN_NOTIFY_EMAIL) return; const n = list.length;
    const res = await postResend(env, { from: env.FROM_EMAIL || "4DASISTAS <updates@4dasistas.ca>", to: [env.ADMIN_NOTIFY_EMAIL], subject: n === 1 ? `Send this reminder? ${list[0].title}` : `${n} event reminders are waiting for your OK`,
      html: emailShell(env, { emoji: "⏰", title: n === 1 ? "A reminder is waiting for your OK" : `${n} reminders are waiting for your OK`, preheader: list.map((x) => x.title).join(", ").slice(0, 200), body: `${list.map((x) => `<p style="margin:0 0 12px"><strong>${escapeHtml(x.title)}</strong><br><span style="color:#776867">${escapeHtml(x.when[0].toUpperCase() + x.when.slice(1))} · ${x.n} going</span></p>`).join("")}<p style="margin:16px 0 4px">${emailBtn((env.SITE_ORIGIN || "https://4dasistas.ca") + "/#/admin", "Send or skip →")}</p>`, footer: "Nothing is sent to anyone until you tap Send on the Submissions page." }) });
    if (!res.ok) console.error("reminder notice refused", res.status);
  } });
const calSendReminders = async (env, ctx) => {
  const hr = Number(new Date().toLocaleString("en-CA", { timeZone: "America/Toronto", hour: "2-digit", hour12: false })) % 24;
  const daytime = hr >= 8 && hr < 20;
  const nowMin = hr * 60 + Number(new Date().toLocaleString("en-CA", { timeZone: "America/Toronto", minute: "2-digit" }));
  const todayT = new Date().toLocaleDateString("en-CA", { timeZone: "America/Toronto" });
  const soonT = new Date(Date.parse(todayT + "T12:00:00Z") + 2 * 86400000).toISOString().slice(0, 10);
  let budget = 10;
  const ydayT = new Date(Date.parse(todayT + "T12:00:00Z") - 86400000).toISOString().slice(0, 10);
  if (hr >= 10 && hr < 20) for (const ev of calEach(await readClubCal(env))) { // 💗 the day after: "How was it?" to everyone who went
    if (budget <= 0) break; if (ev.tbd || ev.date !== ydayT) continue;
    const key = `evrem:${ev.id}${ev.remKey || ""}:review`; let st = {}; try { st = JSON.parse((await env.SITE_DATA.get(key)) || "{}") || {}; } catch {} if (st.done) continue;
    const sent = new Set(st.sent || []), todo = (ev.rsvps || []).filter((r) => r.status === "going" && !String(r.id).startsWith("g:") && !sent.has(r.id)).slice(0, budget);
    for (const r of todo) { try { await sendPushToUser(env, r.id, { cat: "eventreminders", title: `How was ${ev.title}? 💗`, body: "Tap to rate it with hearts — and add your photos from the day 📸", url: "/#/rate", cat: "events" }); } catch {} sent.add(r.id); budget--; }
    const left = (ev.rsvps || []).filter((r) => r.status === "going" && !String(r.id).startsWith("g:") && !sent.has(r.id)).length;
    await env.SITE_DATA.put(key, JSON.stringify({ sent: [...sent], done: left === 0 }), { expirationTtl: 259200 });
  }
  for (const ev of calEach(await readClubCal(env))) {
    if (budget <= 0) break;
    if (ev.tbd || !ev.date || (ev.date !== todayT && ev.date !== soonT)) continue;
    const sm = ev.date === todayT ? calStartMin(ev.time) : null, hoursSoon = sm != null && nowMin > sm - 150 && nowMin <= sm - 45;
    if (!daytime && !hoursSoon) continue;
    const kind = hoursSoon ? "hours" : ev.date === todayT ? "day" : "soon", key = `evrem:${ev.id}${ev.remKey || ""}:${kind}`;
    let st = {}; try { st = JSON.parse((await env.SITE_DATA.get(key)) || "{}") || {}; } catch {}
    if (st.done) continue;
    if (kind === "day" && sm != null && nowMin > sm - 150) continue; // too close to the start: the "starting soon" one covers it
    const sent = new Set(st.sent || []);
    const todo = (ev.rsvps || []).filter((r) => r.status === "going" && !String(r.id).startsWith("g:") && !sent.has(r.id)).slice(0, budget);
    for (const r of todo) {
      const owes = ev.form && ev.form.payment && !r.paid;
      const when = kind === "day" ? "today" : "in 2 days";
      try { await sendPushToUser(env, r.id, { cat: "eventreminders", title: kind === "hours" ? `Starting soon: ${ev.title} ⏰` : kind === "day" ? `Today: ${ev.title} 🎉` : `${ev.title} is ${when}`, body: [ev.time ? `⏰ ${ev.time}` : "", ev.place ? `📍 ${ev.place}` : "", owes ? "💳 Don't forget to pay — details on the event page" : ""].filter(Boolean).join(" · ") || "Tap for the details", url: `/#/form/${ev.slug || ev.id}`, cat: "events" }); } catch {}
      sent.add(r.id); budget--;
    }
    const left = (ev.rsvps || []).filter((r) => r.status === "going" && !String(r.id).startsWith("g:") && !sent.has(r.id)).length;
    await env.SITE_DATA.put(key, JSON.stringify({ sent: [...sent], done: left === 0 }), { expirationTtl: 259200 });
  }
};
// 🔴 "X spots left" alert shown top-right on the event page: the real number, or a number the admin picks (null = off).
const calSpotsAlert = (v) => { if (!v || typeof v !== "object") return null; if (v.mode === "real") return { mode: "real" }; if (v.mode === "custom") { const n = Math.round(Number(v.n)); return Number.isFinite(n) && n >= 1 && n <= 999 ? { mode: "custom", n } : null; } return null; };
const calContactUrl = (v) => { const t = String(v || "").trim(); if (!t) return ""; if (/^@[\w.]{3,35}$/.test(t)) return "https://wa.me/" + t.slice(1).toLowerCase(); /* a WhatsApp username, e.g. @4dasistas */ const dg = t.replace(/[\s().-]/g, ""); if (/^\+?\d{7,15}$/.test(dg)) return "https://wa.me/" + dg.replace(/^\+/, "").replace(/^(\d{10})$/, "1$1"); if (/^[\w.+-]+@[\w-]+\.[\w.]+$/.test(t)) return "mailto:" + t; return calLinkOk(t); };
// Last day to RSVP: sign-ups stay open through that day (Toronto time). The organiser can keep the date off the page (rsvpHide); it still closes.
const calClosed = (ev) => !!(ev && !ev.tbd && /^\d{4}-\d{2}-\d{2}$/.test(ev.rsvpBy || "") && bmToronto() > ev.rsvpBy);
const calRsvpOut = (ev) => ({ rsvpBy: ev.rsvpHide ? "" : ev.rsvpBy || "", closed: calClosed(ev) });
const calFields = (b) => calNormDates(calFieldsRaw(b), b.altDates);
const calFieldsRaw = (b) => ({ rsvpHide: b.rsvpHide === true, mapUrl: b.mapUrl ? (isGoogleMapsUrl(b.mapUrl) || "") : "", title: cleanCalText(b.title, 80), potluck: typeof b.potluck === "boolean" ? b.potluck : undefined, date: String(b.date || ""), time: cleanCalText(b.time, 30), place: cleanCalText(b.place, 200), rsvpBy: /^\d{4}-\d{2}-\d{2}$/.test(String(b.rsvpBy || "")) ? String(b.rsvpBy) : "", desc: String(b.desc || "").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, " ").trim().slice(0, 3000), capacity: Math.max(0, Math.min(5000, parseInt(b.capacity, 10) || 0)), placePrivate: b.placePrivate === true, signup: ["rsvp", "form", "msg"].includes(b.signup) ? b.signup : "", contactUrl: calContactUrl(b.contactUrl), spotsAlert: calSpotsAlert(b.spotsAlert), priceText: cleanCalText(b.priceText, 30), inviteOnly: b.inviteOnly === true, waGroup: b.waGroup === true, volEvent: b.volEvent === true, endDate: (/^\d{4}-\d{2}-\d{2}$/.test(String(b.endDate || "")) && String(b.endDate) > String(b.date || "") && (Date.parse(String(b.endDate)) - Date.parse(String(b.date))) <= 30 * 86400000) ? String(b.endDate) : "" })
// 🔒 "Only people who signed up see the location": blank the place / map (and map blocks) for everyone else.
const calHidePlace = (ev, out, canSee) => { if (!ev.placePrivate || canSee) return { ...out, placePrivate: !!ev.placePrivate }; return { ...out, place: "", mapUrl: "", placeHidden: true, placePrivate: true, blocks: (out.blocks || []).filter((b) => b && b.type !== "map") }; };;
// 📅 "Pick your weekend": an event can be offered on several dates (altDates = the other ones; `date` is always the earliest). People choose one, or say any of them works.
// The choice is a normal form question (id "dateopt") that the server keeps in step with the dates; a copy sits on each sign-up as `pick` ("YYYY-MM-DD" or "any").
const CAL_DQ = "dateopt";
const calNormDates = (f, alt) => {
  const all = [{ date: f.date, endDate: f.endDate || "" }];
  if (isValidDateString(f.date)) for (const x of (Array.isArray(alt) ? alt : []).slice(0, 5)) {
    const d = String((x && x.date) || ""), e = String((x && x.endDate) || ""); if (!isValidDateString(d) || all.some((o) => o.date === d)) continue;
    all.push({ date: d, endDate: isValidDateString(e) && e > d && Date.parse(e) - Date.parse(d) <= 30 * 86400000 ? e : "" });
  }
  all.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  return { ...f, date: all[0].date, endDate: all[0].endDate, altDates: all.slice(1) };
};
const calOpts = (ev) => (ev && !ev.tbd && ev.date && Array.isArray(ev.altDates) && ev.altDates.length ? [{ date: ev.date, endDate: ev.endDate || "" }, ...ev.altDates] : []);
const calLast = (ev) => [ev.endDate || ev.date || "", ...calOpts(ev).map((o) => o.endDate || o.date)].sort().pop(); // the last day it could still be on
const calOptLabel = (o) => { const f = (d) => new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }); return f(o.date) + (o.endDate ? " – " + f(o.endDate) : ""); };
const calAnyLabel = (n) => (n > 2 ? "Any of these works for me" : "Either one works for me");
const calWhen = (ev, pick) => { const o = calOpts(ev), m = o.find((x) => x.date === pick); return m ? calOptLabel(m) : o.length ? o.map(calOptLabel).join(" or ") : ev && ev.date ? calOptLabel(ev) : ""; };
const calPickOf = (ev, answers) => { const o = calOpts(ev), v = o.length ? String((answers || {})[CAL_DQ] || "") : ""; if (!v) return {}; const m = o.find((x) => calOptLabel(x) === v); return { pick: m ? m.date : "any" }; };
const calSetPick = (env, ev, pid, answers) => { const p = calPickOf(ev, answers).pick; return p ? calMutate(env, ev.id, (e) => { const r = (e.rsvps || []).find((x) => x.id === pid); if (r) r.pick = p; }) : null; };
// The event as THIS person has it: on the dates they picked (if they're flexible: the next one still to come).
const calFor = (e, uid) => { const o = calOpts(e); if (!o.length) return e; const r = (e.rsvps || []).find((x) => x.id === uid), m = (r && o.find((x) => x.date === r.pick)) || o.find((x) => (x.endDate || x.date) >= bmToronto()) || o[o.length - 1]; return { ...e, date: m.date, endDate: m.endDate, altDates: [] }; };
// One entry per date, each with only the people who picked that date (flexible people are reminded once the organizer has chosen).
const calEach = (list) => list.flatMap((e) => { const o = calOpts(e); return o.length ? o.map((x) => ({ ...e, date: x.date, endDate: x.endDate, altDates: [], remKey: ":" + x.date, rsvps: (e.rsvps || []).filter((r) => r.pick === x.date) })) : [e]; });
const calDateForm = (ev) => { // keep the question on the form in step with the dates
  const o = calOpts(ev), f = ev.form, rest = ((f && f.fields) || []).filter((x) => x.id !== CAL_DQ);
  if (o.length && ev.signup !== "msg") {
    ev.form = { ...(f || { title: "Sign-up form", intro: "" }), fields: [{ id: CAL_DQ, type: "choice", label: "📅 Which dates work for you?", required: true, options: [...o.map(calOptLabel), calAnyLabel(o.length)] }, ...rest] };
    if (ev.signup === "rsvp") ev.signup = "form";
  } else if (f && rest.length !== f.fields.length) {
    if (rest.length || f.payment) ev.form = { ...f, fields: rest }; else { delete ev.form; if (ev.signup === "form") ev.signup = "rsvp"; }
  }
};
// The organizer changed the dates after people signed up: move everyone's choice along (same date, else the same place in the list).
const calMoveDates = async (env, ev, was) => {
  const now = calOpts(ev); if (!was.length || !now.length || JSON.stringify(was) === JSON.stringify(now)) return;
  const to = (d) => now.find((x) => x.date === d) || (was.length === now.length ? now[was.findIndex((x) => x.date === d)] : null);
  for (const r of ev.rsvps || []) if (r.pick && r.pick !== "any") { const t = to(r.pick); if (t) r.pick = t.date; else delete r.pick; }
  await calWithLock(env, "calform:" + ev.id, async () => {
    const map = (await readForm(env, ev.id)) || {}; let n = 0;
    for (const ent of Object.values(map)) { const v = ent && ent.answers && ent.answers[CAL_DQ]; if (!v) continue; const w = was.find((x) => calOptLabel(x) === v), t = w && to(w.date), nv = w ? (t ? calOptLabel(t) : "") : calAnyLabel(now.length); if (nv === v) continue; if (nv) ent.answers[CAL_DQ] = nv; else delete ent.answers[CAL_DQ]; n++; }
    if (n) await writeForm(env, ev.id, map);
  });
};
const isValidDateString = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s + "T00:00:00Z"));

const dateRange = (startDate, endDate) => {
  const out = [];
  let cur = new Date(startDate + "T00:00:00Z");
  const end = new Date(endDate + "T00:00:00Z");
  while (cur <= end && out.length < 31) {
    out.push(cur.toISOString().slice(0, 10));
    cur = new Date(cur.getTime() + 86400000);
  }
  return out;
};

const sanitizeEventSlots = (input, event) => {
  if (!Array.isArray(input)) return [];
  const validDates = new Set(event.dates);
  const out = new Set();
  for (const slot of input) {
    if (typeof slot !== "string") continue;
    const [date, halfHourStr] = slot.split("|");
    const halfHour = Number(halfHourStr);
    if (!validDates.has(date)) continue;
    if (!Number.isInteger(halfHour) || halfHour < event.startHour * 2 || halfHour >= event.endHour * 2) continue;
    out.add(`${date}|${halfHour}`);
  }
  return [...out];
};

// ---- In-site calendar event editor: commits straight to GitHub, same as Decap CMS ----
const GITHUB_OWNER = "lujaneyaffa";
const GITHUB_REPO = "4dasistas";
const GITHUB_API = "https://api.github.com";

// Blocks path-traversal (no "/" or "\" means an id can never introduce extra path
// segments) and control chars, rather than allowlisting characters — real event ids
// contain all sorts of emoji, curly apostrophes, etc. that a narrow allowlist would reject.
const CALENDAR_ID_RE = /^[^/\\\x00-\x1f]{1,150}$/;
const calendarFilePath = (id) => `data/calendar/${id}.json`;
const CALENDAR_SECTIONS = ["sports", "activities", "functions", "trips", "mosqueprograms", "supportprograms"];

const slugify = (title) => {
  const slug = String(title || "")
    .toLowerCase()
    .trim()
    .replace(/['’‘"“”]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return slug || "event";
};

const b64EncodeUnicode = (str) => btoa(unescape(encodeURIComponent(str)));
const b64DecodeUnicode = (str) => decodeURIComponent(escape(atob(str.replace(/\n/g, ""))));

const githubHeaders = (env) => ({
  Authorization: `Bearer ${env.GITHUB_TOKEN}`,
  "User-Agent": "4dasistas-admin-editor",
  Accept: "application/vnd.github+json",
});

const githubGetFile = async (env, path) => {
  const res = await fetch(
    `${GITHUB_API}/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${path}`,
    { headers: githubHeaders(env) }
  );
  if (!res.ok) return null;
  const data = await res.json();
  return { sha: data.sha, content: JSON.parse(b64DecodeUnicode(data.content)) };
};

const githubPutFile = async (env, path, content, sha, message) => {
  return fetch(`${GITHUB_API}/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${path}`, {
    method: "PUT",
    headers: { ...githubHeaders(env), "Content-Type": "application/json" },
    body: JSON.stringify({
      message,
      content: b64EncodeUnicode(JSON.stringify(content, null, 2) + "\n"),
      sha,
      branch: "main",
      committer: { name: "4DASISTAS Site Admin", email: "admin@4dasistas.ca" },
    }),
  });
};

const githubDeleteFile = async (env, path, sha, message) => {
  return fetch(`${GITHUB_API}/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${path}`, {
    method: "DELETE",
    headers: { ...githubHeaders(env), "Content-Type": "application/json" },
    body: JSON.stringify({
      message,
      sha,
      branch: "main",
      committer: { name: "4DASISTAS Site Admin", email: "admin@4dasistas.ca" },
    }),
  });
};

// A handful of pre-migration events kept their original (non-slug) id inside
// the file while the file itself was saved under a slugified name — e.g. id
// "MuslimahFarmerMarket" lives in muslimahfarmermarket.json. New events always
// have filename === id, so try that first and only fall back to the slug.
const resolveCalendarFile = async (env, id) => {
  const direct = calendarFilePath(id);
  let file = await githubGetFile(env, direct);
  if (file) return { file, path: direct };
  const slugPath = calendarFilePath(slugify(id));
  if (slugPath === direct) return null;
  file = await githubGetFile(env, slugPath);
  return file ? { file, path: slugPath } : null;
};

// ---- In-site resources/small-business editor: same GitHub-backed pattern as calendar events ----
const resourceFilePath = (id) => `data/resources/${id}.json`;
const RESOURCE_CATEGORIES = ["cafes", "shops", "restaurants", "beautycare", "wellness", "mentalhealth", "catering", "eventservices", "clothing", "legal", "communityorg"];

// Genres the admin added (keys start with "c-") or hid, kept with the editable names in the "labels" record.
const readLabels = async (env) => { try { return JSON.parse((await env.SITE_DATA.get("labels")) || "{}") || {}; } catch { return {}; } };
const resourceGenres = async (env) => {
  const o = await readLabels(env);
  const all = RESOURCE_CATEGORIES.concat((o.resourceCustom || []).map((c) => c[0]));
  const name = (k) => (o.resource || {})[k] || ((o.resourceCustom || []).find((c) => c[0] === k) || [])[1] || k;
  return { all, open: all.filter((k) => !(o.resourceHidden || []).includes(k)), name };
};

const resolveResourceFile = async (env, id) => {
  const direct = resourceFilePath(id);
  let file = await githubGetFile(env, direct);
  if (file) return { file, path: direct };
  const slugPath = resourceFilePath(slugify(id));
  if (slugPath === direct) return null;
  file = await githubGetFile(env, slugPath);
  return file ? { file, path: slugPath } : null;
};

const jsonResponse = (body, status = 200, corsHeaders = {}) => new Response(JSON.stringify(body), {
  status,
  headers: { "Content-Type": "application/json", ...corsHeaders },
});

const escapeHtml = (value) => String(value || "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&#039;");

const torontoDate = () => new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Toronto", year: "numeric", month: "2-digit", day: "2-digit",
}).format(new Date());

const weekdayForDate = (dateString) => new Date(`${dateString}T00:00:00Z`).getUTCDay();
const weekdayNumbers = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

// Monthly repeats: Nth (or last) weekday of the month, or a fixed day of the month.
const monthlyRuleMatches = (item, dateString) => {
  if (item.recurFrequency !== "monthly") return false;
  const start = item.recurStart || item.calDate || item.eventDate || "";
  if (start && dateString < start) return false;
  if (item.recurEnd && dateString > item.recurEnd) return false;
  const [y, m, d] = dateString.split("-").map(Number);
  if (item.monthlyType === "date") return d === Math.floor(Number(item.monthlyDate));
  const wd = weekdayNumbers[String(item.monthlyDay || "").toLowerCase()];
  if (wd === undefined || weekdayForDate(dateString) !== wd) return false;
  if (item.monthlyWeek === "last") return d + 7 > new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Math.ceil(d / 7) === Number(item.monthlyWeek);
};

const eventIsOnDate = (item, dateString) => {
  if (item.onHold || (item.skipDates || []).includes(dateString)) return false; // paused by the host / not on that date
  if (item.calDate === dateString || item.eventDate === dateString) return true;
  if (monthlyRuleMatches(item, dateString)) return true;
  if (!Array.isArray(item.days) || !item.days.length) return false;
  if (item.recurStart && dateString < item.recurStart) return false;
  if (item.recurEnd && dateString > item.recurEnd) return false;
  const every = Number(item.recurEvery) || 1;
  if (every > 1) {
    const anchor = item.recurStart || item.eventDate || item.calDate || "";
    if (anchor) {
      const wk = (ds) => Math.floor((Date.parse(`${ds}T00:00:00Z`) / 86400000 + 4) / 7);
      if ((((wk(dateString) - wk(anchor)) % every) + every) % every !== 0) return false;
    }
  }
  return item.days.some(day => weekdayNumbers[String(day).toLowerCase()] === weekdayForDate(dateString));
};

// Is this submission already on the calendar? Same day with a similar name, or the same day, start time and place (however it was named).
const DUP_STOP = new Set("the a an and or of for in at on to with by our us is event events day night only sisters sister womens women woman ladies lady muslim 4ds 4dasistas toronto gta mississauga brampton oakville".split(" "));
const dupWords = (t) => [...new Set(String(t || "").toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter((x) => x.length > 1 && !DUP_STOP.has(x)).map((x) => (x.length > 4 ? x.replace(/(ings?|s)$/, "") : x)))];
const dupScore = (a, b) => { const x = dupWords(a), y = new Set(dupWords(b)); return x.length && y.size ? x.filter((q) => y.has(q)).length / Math.min(x.length, y.size) : 0; };
const findPublishedTwins = (items, ev) => {
  const out = [], place = (v) => String(v || "").toLowerCase().split(",")[0].replace(/[^a-z0-9]+/g, " ").trim();
  for (const it of items) {
    if (!it || !it.title || !(eventIsOnDate(it, ev.date) || (it.extraDates || []).some((d) => (d && d.date ? d.date : d) === ev.date))) continue;
    const score = dupScore(ev.title, it.title), sameTime = !!ev.time && ev.time === it.time, a = place(ev.location), b = place(it.location);
    if (score >= 0.5 || (sameTime && (score >= 0.34 || (a.length > 5 && !ev.virtual && a === b)))) out.push({ title: it.title, date: ev.date, by: it.organizedBy || "" });
  }
  return out.slice(0, 3);
};
const publishedEvents = async (env) => {
  const by = new Map();
  for (const f of [...EVENT_FILES, "supportprograms"]) { try { const j = await (await fetchSiteFile(env, `/data/${f}.json`)).json(); for (const it of j.items || []) by.set(String(it.id), it); } catch {} }
  try { const { results } = await env.DB.prepare("SELECT data FROM fresh_items WHERE at > ?").bind(Date.now() - 2 * 864e5).all(); for (const r of results || []) { const x = JSON.parse(r.data); if (x.section !== "resources" && x.item) by.set(String(x.item.id), x.item); } } catch {}
  return [...by.values()];
};
const readTodayEvents = async (env) => {
  const origin = env.SITE_ORIGIN || "https://4dasistas.ca";
  const dateString = torontoDate();
  const events = [];
  for (const file of EVENT_FILES) {
    const response = await fetchSiteFile(env, `/data/${file}.json`);
    if (!response.ok) continue;
    const data = await response.json();
    for (const item of data.items || []) {
      if (file === "trips" && item.tripType === "international") continue;
      if (eventIsOnDate(item, dateString)) events.push({ ...item, category: file });
    }
  }
  return { dateString, events };
};

export default {
  async fetch(request, env, ctx) {
    const ADMIN_PASSWORD = env.ADMIN_PASSWORD; // REQUIRED Worker secret — auth fails closed when unset

    const corsHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS, DELETE",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Guest-Id, X-Guest-Name",
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders });
    }

    // An event's SHARE link (4dasistas.ca/form/<event>): a chat app reads this page's preview tags (it never sees anything after a "#"),
    // so the event's own photo, name and date show in the preview. A person who taps it goes straight to the event page.
    { const u1 = new URL(request.url); const m1 = u1.pathname.match(/^\/(?:(?:%23|#)\/)?form\/([^/]+)(?:\/([^/]+))?\/?$/i);
      if (m1 && (request.method === "GET" || request.method === "HEAD")) {
        const dec = (v) => { try { return decodeURIComponent(v || ""); } catch { return v || ""; } };
        let ev = null; try { ev = calFind(await readClubCal(env), dec(m1[1])); } catch {}
        const dest = `/#/form/${encodeURIComponent(dec(m1[1]))}${m1[2] ? "/" + encodeURIComponent(dec(m1[2])) : ""}${u1.search}`;
        return new Response(calSharePage(env, ev, `${u1.origin}${u1.pathname}`, dest), { headers: { "Content-Type": "text/html; charset=UTF-8", "Cache-Control": "no-store, must-revalidate" } });
      } }

    // The live sign-up list for people co-hosting an event (see cohost.js)
    { const pc = new URL(request.url).pathname;
      if (/^\/cohost\/[^/]+\/?$/.test(pc) && (request.method === "GET" || request.method === "HEAD")) return cohostPage();
      if (pc.startsWith("/api/cohost/")) return cohostApi(request, env, pc, (o, st = 200) => jsonResponse(o, st, { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" }), cohostKit(request.method === "POST" ? request.headers.get("CF-Connecting-IP") || "?" : undefined)); }

    // Instagram (and some chat apps) turn the "#" in 4dasistas.ca/#/form/xyz into "%23", which the browser then asks the server for as a path. Send those to the real page.
    { const u0 = new URL(request.url); const m0 = u0.pathname.match(/^\/(?:%23|#)\/(.+)$/i);
      if (m0 && request.method === "GET") return Response.redirect(`${u0.origin}/#/${m0[1].replace(/^\/+/, "")}`, 302); }

    const url = new URL(request.url);
    const path = url.pathname;

    // ---- Review page (opened from the notification email): edit / accept / deny a submitted event or resource ----
    const reviewPageMatch = path.match(/^\/review\/(event|resource)\/([^/]+)\/?$/);
    if (reviewPageMatch && request.method === "GET") {
      const kind = reviewPageMatch[1], id = decodeURIComponent(reviewPageMatch[2]);
      const sig = url.searchParams.get("sig") || "";
      const page = (body, status = 200) => new Response(`<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Review · 4DASISTAS</title><style>*{box-sizing:border-box}body{margin:0;background:#fef7f4;color:#373d3b;font-family:-apple-system,Segoe UI,Arial,sans-serif;line-height:1.55}header{background:#ce8491;border-bottom:2px solid #76220b;padding:18px 16px;text-align:center}header a{font-family:Georgia,'Times New Roman',serif;font-size:28px;letter-spacing:4px;font-weight:700;color:#fff;text-decoration:none}header div{font-size:11px;letter-spacing:1.6px;color:#fde9ea;margin-top:2px}main{max-width:560px;margin:18px auto 60px;padding:22px 20px;background:#fff;border:2px solid #76220b;border-radius:20px;box-shadow:4px 4px 0 #76220b;width:calc(100% - 24px)}h1{font-size:22px;margin:0 0 6px;color:#76220b}label{display:block;font-size:13px;color:#776867;margin:14px 0 4px}input,select{width:100%;padding:12px;border-radius:12px;border:2px solid #76220b;font-size:16px;background:#fff;font-family:inherit}input[type=checkbox]{width:22px;height:22px;margin-right:8px;vertical-align:middle}.row{display:flex;gap:10px;flex-wrap:wrap;margin-top:22px}button{flex:1;min-height:50px;border:2px solid #76220b;border-radius:999px;font-size:16px;font-weight:700;color:#fff;cursor:pointer;font-family:inherit}.ok{background:#2a7a4a}.no{background:#b3261e}.note{padding:12px 14px;border-radius:14px;background:#f2d8d7;color:#76220b;margin:14px 0;white-space:pre-wrap}.msg{margin-top:16px;font-weight:700}a{color:#76220b}</style></head><body><header><a href="/">4DASISTAS</a><div>CLUBS · EVENTS · SQUADS · GTA</div></header><main>${body}</main></body></html>`, { status, headers: { "Content-Type": "text/html; charset=UTF-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
      if (!sameSig(sig, await reviewSig(env, kind, id))) return page("<h1>Link not valid</h1><p>This review link isn't valid. Open the site, log in as admin and use the Submitted events / resources card instead.</p>", 403);
      const raw = await env.SITE_DATA.get(`${kind === "event" ? "eventsug" : "ressug"}:${id}`);
      if (!raw) return page("<h1>Already handled</h1><p>This submission has already been accepted, denied or dismissed.</p>");
      let sug; try { sug = JSON.parse(raw); } catch { return page("<h1>Could not read that submission</h1>", 500); }
      const a = url.searchParams.get("a") || "";
      const e = escapeHtml;
      const genres = await resourceGenres(env);
      const fields = kind === "event"
        ? `<label>Event name</label><input id="f_title" value="${e(sug.name)}"><label>Date</label><input id="f_date" type="date" value="${e(sug.date)}"><label>City</label><input id="f_city" value="${e(sug.virtual ? "" : sug.city)}"><label><input id="f_virtual" type="checkbox" ${sug.virtual ? "checked" : ""}>Virtual event</label><label>Link</label><input id="f_link" value="${e(sug.link)}"><label>Show it under which Calendar tab?</label><select id="f_section">${[["functions", "Functions (markets, festivals, gatherings)"], ["activities", "Activities"], ["sports", "Sports"], ["trips", "Trips"], ["mosqueprograms", "Knowledge (mosque programs)"], ["supportprograms", "Support programs"]].map(([k, l]) => `<option value="${k}" ${k === (GENRE_TO_SECTION[sug.genre] || "functions") ? "selected" : ""}>${e(l)}</option>`).join("")}</select>`
        : `<label>Name</label><input id="f_title" value="${e(sug.title)}"><label>Type</label>${sug.type === "other" ? `<div class="note" style="margin:4px 0">They chose “Other”: <strong>${e(sug.typeOther || "")}</strong> — pick the closest type below.</div>` : ""}<select id="f_type">${sug.type === "other" ? '<option value="">Pick a type…</option>' : ""}${genres.all.map((k) => `<option value="${k}" ${k === sug.type ? "selected" : ""}>${e(genres.name(k))}</option>`).join("")}</select><label>Link (Instagram / WhatsApp)</label><input id="f_link" value="${e(sug.link)}"><label>City</label><input id="f_city" value="${e(sug.virtual ? "" : sug.city)}"><label><input id="f_virtual" type="checkbox" ${sug.virtual ? "checked" : ""}>Virtual / online only</label>`;
      const moreNote = kind === "event" ? `<div class="note" style="margin:4px 0"><strong>Also sent:</strong> ${[sug.endDate && `ends ${sug.endDate}`, sug.allDay ? "all day" : sug.time && `${sug.time}${sug.endTime ? "–" + sug.endTime : ""}`, sug.repeat && sug.repeat !== "none" && `repeats ${sug.repeat}${(sug.days || []).length ? " on " + sug.days.join("/") : ""}${sug.repeat === "monthly" ? ` (${sug.mWeek} ${sug.mDay})` : ""}${sug.recurEnd ? " until " + sug.recurEnd : ""}`, (sug.extraDates || []).length && `extra dates: ${sug.extraDates.join(", ")}`, sug.organizer && `by ${sug.organizer}`, sug.sport && `sport: ${sug.sport}`].filter(Boolean).map((x) => e(x)).join(" · ") || "nothing extra"}</div>` : "";
      const audNote = kind === "event" ? `<div class="note" style="margin:4px 0"><strong>Who is it for?</strong><br>${EVENT_AUDIENCES.map((a) => `<label style="display:inline-block;margin:2px 10px 2px 0"><input type="checkbox" class="f_aud" value="${e(a)}" ${(sug.audience || []).includes(a) ? "checked" : ""}> ${e(a)}</label>`).join("")}</div>` : "";
      const genreNote = kind === "event" && sug.genre ? `<div class="note" style="margin:4px 0"><strong>Genre:</strong> ${e(sug.genre === "other" ? `Other — ${sug.genreOther || ""}` : sug.genre)}</div>` : "";
      const comments = genreNote + audNote + moreNote + (sug.comments ? `<div class="note"><strong>Comments from the submitter</strong>\n${e(sug.comments)}</div>` : "") + (sug.email ? `<div class="note"><strong>Submitter's email</strong> (they'll be told the outcome): ${e(sug.email)}</div>` : "");
      return page(`<h1>${kind === "event" ? "Event" : "Resource"} submitted</h1><p style="margin:0;color:#776867">Change anything below, then accept or deny.</p>${comments}${fields}<label>If you deny: reason (emailed to the submitter — optional)</label><textarea id="f_reason" rows="3" maxlength="500" placeholder="e.g. We only list events in the GTA" style="width:100%;padding:10px;border-radius:10px;border:2px solid #76220b;font:inherit"></textarea><div class="row"><button class="ok" id="btnAccept">✅ Accept &amp; publish</button><button class="no" id="btnDeny">❌ Deny</button></div><div class="msg" id="msg"></div>
<script>
const KIND=${JSON.stringify(kind)},ID=${JSON.stringify(id)},SIG=${JSON.stringify(sig)},PRE=${JSON.stringify(a)};
const $=i=>document.getElementById(i);
function vals(){const o={title:$('f_title').value,link:$('f_link').value,city:$('f_city').value,virtual:$('f_virtual').checked};if(KIND==='event'){o.date=$('f_date').value;o.section=$('f_section').value;o.audience=[...document.querySelectorAll('.f_aud:checked')].map(x=>x.value)}else o.type=$('f_type').value;return o}
async function act(action,dupOk){
  if(action==='deny'&&!confirm('Deny this submission'+(${JSON.stringify(!!sug.email)}?' and email the submitter':'')+'?'))return;
  document.querySelectorAll('button').forEach(b=>b.disabled=true);$('msg').style.color='#373d3b';$('msg').textContent='Working…';
  try{const r=await fetch('/api/review/'+KIND+'/'+encodeURIComponent(ID),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({sig:SIG,action,fields:vals(),reason:$('f_reason').value,confirmDup:!!dupOk})});const d=await r.json().catch(()=>({}));
    if(r.status===409&&d.similar){if(confirm('This looks like it is already on the calendar:\\n\\n'+d.similar.map(x=>'• '+x.title+(x.by?', by '+x.by:'')).join('\\n')+'\\n\\nAdd it anyway?'))return act(action,true);throw new Error('Not added. It looks like it is already on the calendar. You can press Deny.')}
    if(!r.ok)throw new Error(d.error||'Something went wrong');
    $('msg').style.color=action==='accept'?'#2a7a4a':'#b3261e';$('msg').textContent=action==='accept'?'Approved — it is on the site now.':'Denied and removed.'+(${JSON.stringify(!!sug.email)}?' The submitter was emailed.':'');
  }catch(e){$('msg').style.color='#b3261e';$('msg').textContent=e.message;document.querySelectorAll('button').forEach(b=>b.disabled=false)}
}
$('btnAccept').onclick=()=>act('accept');$('btnDeny').onclick=()=>act('deny');
if(PRE==='deny')$('btnDeny').scrollIntoView({block:'center'});if(PRE==='edit')$('f_title').focus();
</script>`);
    }
    const reviewActionMatch = path.match(/^\/api\/review\/(event|resource)\/([^/]+)\/?$/);
    if (reviewActionMatch && request.method === "POST") {
      const kind = reviewActionMatch[1], id = decodeURIComponent(reviewActionMatch[2]);
      let body;
      try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      if (!sameSig(body.sig, await reviewSig(env, kind, id))) return jsonResponse({ error: "This review link isn't valid" }, 403, corsHeaders);
      const kvKey = `${kind === "event" ? "eventsug" : "ressug"}:${id}`;
      const raw = await env.SITE_DATA.get(kvKey);
      if (!raw) return jsonResponse({ error: "Already handled" }, 404, corsHeaders);
      if (body.action === "deny") { const why = String(body.reason || "").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, " ").trim().slice(0, 500); await sugArchive(env, kind, raw, "rejected", why); await emailSubmitterDecision(env, kind, raw, "rejected", why); await env.SITE_DATA.delete(kvKey); return jsonResponse({ ok: true }, 200, corsHeaders); }
      if (body.action !== "accept") return jsonResponse({ error: "Unknown action" }, 400, corsHeaders);
      if (!env.GITHUB_TOKEN) return jsonResponse({ error: "Server misconfigured: GITHUB_TOKEN is not set" }, 500, corsHeaders);
      let sug; try { sug = JSON.parse(raw); } catch { return jsonResponse({ error: "Could not read that submission" }, 500, corsHeaders); }
      // "quick" = the one-tap Approve button: publish exactly what was sent in
      const f = body.quick ? { title: sug.name || sug.title, date: sug.date, city: sug.virtual ? "" : sug.city, virtual: !!sug.virtual, link: sug.link, type: sug.type, audience: sug.audience || [], section: GENRE_TO_SECTION[sug.genre] || "functions" }
        : body.fields && typeof body.fields === "object" ? body.fields : {};
      const clean = (v, max) => String(v || "").replace(/[\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
      const title = clean(f.title, 120);
      const virtual = f.virtual === true;
      const city = virtual ? "Virtual" : clean(f.city, 160);
      let link = "";
      try { const u = new URL(String(f.link || "").trim()); if (u.protocol === "https:" || u.protocol === "http:") link = u.href.slice(0, 500); } catch {}
      if (title.length < 2) return jsonResponse({ error: "Please add a name" }, 400, corsHeaders);
      if (!link) return jsonResponse({ error: "Please add a valid link (https://…)" }, 400, corsHeaders);
      if (city.length < 2) return jsonResponse({ error: "Please add the city (or tick Virtual)" }, 400, corsHeaders);
      let content, filePath, baseSlug;
      if (kind === "event") {
        const date = clean(f.date, 10);
        if (!isValidDateString(date)) return jsonResponse({ error: "Please pick a valid date" }, 400, corsHeaders);
        if (!CALENDAR_SECTIONS.includes(f.section)) return jsonResponse({ error: "Please pick a Calendar tab" }, 400, corsHeaders);
        const longDate = new Date(date + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
        const audienceType = (Array.isArray(f.audience) ? f.audience : sug.audience || []).filter((a) => EVENT_AUDIENCES.includes(a));
        const rp = sug.repeat || "none";
        content = { title, section: f.section, eventDate: date, date: longDate, location: city, virtual, link, desc: sug.comments || "", ...(audienceType.length ? { audienceType } : {}),
          ...(sug.organizer ? { organizedBy: sug.organizer } : {}), ...(sug.endDate ? { endDate: sug.endDate } : {}), ...(sug.allDay ? { allDay: true } : {}), ...(sug.time ? { time: sug.time } : {}), ...(sug.endTime ? { endTime: sug.endTime } : {}),
          ...(rp === "weekly" || rp === "biweekly" ? { days: sug.days || [], recurEvery: rp === "biweekly" ? 2 : 1 } : {}), ...(rp === "monthly" ? { recurFrequency: "monthly", monthlyType: "weekday", monthlyWeek: sug.mWeek || "1", monthlyDay: sug.mDay || "sat" } : {}),
          ...(rp !== "none" && sug.recurEnd ? { recurEnd: sug.recurEnd } : {}), ...((sug.extraDates || []).length ? { extraDates: sug.extraDates.map((d) => ({ date: d })) } : {}), ...(sug.sport && f.section === "sports" ? { sportKey: sug.sport } : {}) };
        baseSlug = slugify(title);
        filePath = calendarFilePath;
        if (body.confirmDup !== true) {
          const twins = findPublishedTwins(await publishedEvents(env), { title, date, time: content.time || "", location: city, virtual });
          if (twins.length) return jsonResponse({ error: "This looks like it is already on the calendar", similar: twins }, 409, corsHeaders);
        }
      } else {
        if (!(await resourceGenres(env)).all.includes(f.type)) return jsonResponse({ error: "Please pick a type" }, 400, corsHeaders);
        const isIg = /(^|\.)instagram\.com$/i.test(new URL(link).hostname.replace(/^www\./, ""));
        content = { title, type: f.type, category: f.type, location: city, desc: sug.comments || "", ownedBy: "Community submission", ...(isIg ? { instagram: link } : { website: link }) };
        baseSlug = slugify(title);
        filePath = resourceFilePath;
      }
      if (!CALENDAR_ID_RE.test(baseSlug)) return jsonResponse({ error: "Could not derive a valid id from the name" }, 400, corsHeaders);
      // if this exact thing is already published (approved twice, or sent in twice), don't make a second copy
      let finalSlug = baseSlug, twin = false;
      for (let n = 2; ; n++) {
        const ex = await githubGetFile(env, filePath(finalSlug));
        if (!ex) break;
        const c = ex.content || {};
        if (c.title === content.title && c.eventDate === content.eventDate && c.link === content.link && c.website === content.website && c.instagram === content.instagram) { twin = true; break; }
        if (n > 50) return jsonResponse({ error: "Could not find a unique id for this name" }, 500, corsHeaders);
        finalSlug = `${baseSlug}-${n}`;
      }
      const section = kind === "event" ? content.section : "resources";
      if (!twin) {
        let res = await githubPutFile(env, filePath(finalSlug), content, undefined, `Create "${title}" from a community submission (approved via email)`);
        if (res.status === 409) res = await githubPutFile(env, filePath(finalSlug), content, undefined, `Create "${title}" from a community submission (approved via email)`);
        if (!res.ok) return jsonResponse({ error: "GitHub commit failed", detail: (await res.text().catch(() => "")).slice(0, 200) }, 502, corsHeaders);
        // show it on the site straight away, without waiting for the rebuild (the app merges /api/fresh into what it loaded)
        try {
          await env.DB.prepare("CREATE TABLE IF NOT EXISTS fresh_items (id TEXT PRIMARY KEY, at INTEGER, data TEXT)").run();
          await env.DB.prepare("INSERT OR REPLACE INTO fresh_items (id, at, data) VALUES (?, ?, ?)").bind(finalSlug, Date.now(), JSON.stringify({ section, item: { ...content, id: finalSlug } })).run();
        } catch (err) { console.warn("fresh item not saved", err); }
      }
      await sugArchive(env, kind, raw, "accepted");
      await emailSubmitterDecision(env, kind, sug, "accepted");
      await env.SITE_DATA.delete(kvKey);
      return jsonResponse({ ok: true, id: finalSlug, section, item: { ...content, id: finalSlug } }, 200, corsHeaders);
    }

    if (path === "/api/fresh" && request.method === "GET") {
      let items = [];
      try { const { results } = await env.DB.prepare("SELECT data FROM fresh_items WHERE at > ? ORDER BY at").bind(Date.now() - 2 * 864e5).all(); items = (results || []).map((r) => JSON.parse(r.data)); } catch {}
      return jsonResponse({ items }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
    }

    // Clean shareable links for the two public forms: 4dasistas.ca/submit-event and 4dasistas.ca/add-resource. Like the club
    // links, a chat app's preview crawler reads THIS page's tags (it never runs JS / sees a #hash); a person who clicks is bounced
    // straight into the normal site, on the right form, with the full navigation around it.
    const shareFormMatch = path.match(/^\/(submit-event|add-resource)\/?$/);
    if (shareFormMatch && request.method === "GET") {
      const isEvent = shareFormMatch[1] === "submit-event";
      const title = isEvent ? "Submit an event — 4DASISTAS" : "Add a resource — 4DASISTAS";
      const desc = isEvent ? "Know an event we should add to the 4DASISTAS calendar? Send it in — an admin reviews every one." : "Know a business or resource we should add to the 4DASISTAS directory? Send it in — an admin reviews every one.";
      const pageUrl = `https://4dasistas.ca/${shareFormMatch[1]}`;
      const dest = `/#/${shareFormMatch[1]}`;
      const html = `<!DOCTYPE html><html lang="en"><head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(desc)}">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(desc)}">
<meta property="og:image" content="https://4dasistas.ca/assets/og-4ds.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:url" content="${escapeHtml(pageUrl)}">
<meta property="og:type" content="website">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="https://4dasistas.ca/assets/og-4ds.png">
<meta http-equiv="refresh" content="0; url=${escapeHtml(dest)}">
<script>location.replace(${JSON.stringify(dest)});</script>
</head><body>Opening 4DASISTAS… <a href="${escapeHtml(dest)}">Tap here</a> if nothing happens.</body></html>`;
      return new Response(html, { headers: { "Content-Type": "text/html; charset=UTF-8", "Cache-Control": "no-store, must-revalidate", ...corsHeaders } });
    }
    // A club's shared link (4dasistas.ca/clubs/<slug>) gets its own preview title/description/image when
    // pasted into Instagram/WhatsApp/iMessage. Hash routes (#/clubs/<slug>) can't do this — a share-card
    // crawler fetches the URL and reads its HTML, it never runs JS to see location.hash. This page is a
    // real, crawlable path only for that purpose; a real visitor gets bounced straight into the app.
    // The Clubs page itself (4dasistas.ca/clubs): a preview card showing the club icons, then straight on to the app's Clubs page.
    if (/^\/clubs\/?$/.test(path) && request.method === "GET") {
      const title = "Join a club — 4DASISTAS", desc = "See every 4DASISTAS club, who's in it and what they've been up to. Create an account and request to join.";
      const img = "https://4dasistas.ca/assets/og-clubs.png?v=1", dest = "/#/clubs";
      const html = `<!DOCTYPE html><html lang="en"><head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(desc)}">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(desc)}">
<meta property="og:image" content="${img}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:url" content="https://4dasistas.ca/clubs">
<meta property="og:type" content="website">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="${img}">
<meta http-equiv="refresh" content="0; url=${dest}">
<script>location.replace(${JSON.stringify(dest)});</script>
</head><body>Opening 4DASISTAS… <a href="${dest}">Tap here</a> if nothing happens.</body></html>`;
      return new Response(html, { headers: { "Content-Type": "text/html; charset=UTF-8", "Cache-Control": "no-store, must-revalidate", ...corsHeaders } });
    }
    const clubPathMatch = path.match(/^\/clubs\/([a-z0-9-]+)\/?$/);
    if (clubPathMatch && request.method === "GET") {
      const club = (await readClubRoster(env)).find((c) => c.slug === clubPathMatch[1]);
      const meta = club ? { title: club.title, emoji: club.emoji || "✨", desc: club.desc || "" } : null;
      if (meta) {
        const title = `${meta.emoji} ${meta.title} Club — 4DASISTAS`;
        const pageUrl = `https://4dasistas.ca/clubs/${clubPathMatch[1]}`;
        const dest = `/#/clubs/${clubPathMatch[1]}`;
        const html = `<!DOCTYPE html><html lang="en"><head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(meta.desc)}">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(meta.desc)}">
<meta property="og:image" content="https://4dasistas.ca/assets/og-4ds.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:url" content="${escapeHtml(pageUrl)}">
<meta property="og:type" content="website">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="https://4dasistas.ca/assets/og-4ds.png">
<meta name="twitter:title" content="${escapeHtml(title)}">
<meta name="twitter:description" content="${escapeHtml(meta.desc)}">
<meta http-equiv="refresh" content="0; url=${escapeHtml(dest)}">
<script>location.replace(${JSON.stringify(dest)});</script>
</head><body>Opening the ${escapeHtml(meta.title)} Club… <a href="${escapeHtml(dest)}">Tap here</a> if nothing happens.</body></html>`;
        return new Response(html, { headers: { "Content-Type": "text/html; charset=UTF-8", "Cache-Control": "no-store, must-revalidate", ...corsHeaders } });
      }
    }

    // Public, live club roster — the frontend uses this instead of (or as a freshness check against)
    // the static data/clubs.json, so an admin's add/edit/remove shows up immediately, not only after
    // the next full site deploy.
    // Public, non-sensitive: which Worker build is live, and whether the club-file sync is healthy (used to diagnose deploys).
    if (path === "/api/health" && request.method === "GET") {
      const roster = await readClubRoster(env);
      return jsonResponse({ build: WORKER_BUILD, d1Bound: !!env.DB, clubs: roster.map((c) => c.title), clubFile: _fileClubsStatus }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
    }
    // Public: how many members each (visible) club has. Just numbers, no names.
    if (path === "/api/club-counts" && request.method === "GET") {
      const counts = {};
      for (const c of (await readClubRoster(env)).filter((x) => x && !x.hidden)) { try { counts[c.id] = (await readClubMemberIds(env, c.id)).length; } catch { counts[c.id] = 0; } }
      return jsonResponse({ counts }, 200, { ...corsHeaders, "Cache-Control": "public, max-age=300" });
    }
    if (path === "/api/clubs" && request.method === "GET") {
      const all = await readClubRoster(env);
      // A club the admin has hidden for a while is left out for the public; the logged-in admin still gets it (marked hidden) so it can be shown again.
      const leaders = await readClubLeaders(env);
      const adminToo = (all.some((c) => c && c.hidden) || Object.keys(leaders).length) && await isAdminRequest(env, request).catch(() => false);
      const out = [];
      for (const c of (adminToo ? all : all.filter((x) => !(x && x.hidden)))) {
        const lid = leaders[c.id]; let leader = "";
        if (lid) { try { const u = await readUser(env, lid); if (u && (await readClubMemberIds(env, c.id)).includes(lid)) { const parts = String(u.name || "").trim().split(/\s+/); leader = parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.` : parts[0] || ""; } } catch {} }
        out.push(leader ? { ...c, leader, ...(adminToo ? { leaderId: lid } : {}) } : c);
      }
      return jsonResponse({ clubs: out }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
    }

    const readSubs = async () => { try { const a = JSON.parse((await env.SITE_DATA.get(SUBSCRIBER_INDEX_KEY)) || "[]"); return Array.isArray(a) ? a : []; } catch { return []; } };
    const subPage = (title, body) => new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)} — 4DASISTAS</title></head><body style="margin:0;background:#fef7f4;font-family:Arial,Helvetica,sans-serif;color:#373d3b"><div style="background:#ce8491;padding:18px;text-align:center;color:#fff;font:700 26px Georgia,serif;letter-spacing:.12em">4DASISTAS</div><div style="max-width:480px;margin:22px auto;padding:0 16px"><div style="background:#fff;border:2px solid #76220b;border-radius:18px;padding:20px">${body}</div></div></body></html>`, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", ...corsHeaders } });
    const subBtn = (label, action, token, bg, color) => `<form method="POST" action="/api/manage-subscription" style="margin:10px 0 0"><input type="hidden" name="token" value="${escapeHtml(token)}"><input type="hidden" name="action" value="${action}"><button style="width:100%;padding:13px;border-radius:999px;border:2px solid #76220b;background:${bg};color:${color};font:700 16px Arial;cursor:pointer">${label}</button></form>`;
    if (path === "/api/subscribe" && request.method === "POST") {
      let email;
      try { email = String((await request.json()).email || "").trim().toLowerCase(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return jsonResponse({ error: "Valid email required" }, 400, corsHeaders);
      const index = await readSubs();
      const existing = index.find(subscriber => subscriber.email === email);
      if (existing) { if (existing.paused) { delete existing.paused; await env.SITE_DATA.put(SUBSCRIBER_INDEX_KEY, JSON.stringify(index)); } return jsonResponse({ ok: true }, 200, corsHeaders); }
      const token = crypto.randomUUID();
      index.push({ email, token, createdAt: Date.now() });
      await env.SITE_DATA.put(SUBSCRIBER_INDEX_KEY, JSON.stringify(index));
      return jsonResponse({ ok: true }, 201, corsHeaders);
    }
    // One-tap unsubscribe (the email's footer link) pauses the daily list and points to the manage page, where it can be turned back on or the email removed.
    if (path === "/api/unsubscribe" && request.method === "GET") {
      const token = url.searchParams.get("token") || "";
      const index = await readSubs(), me = index.find((x) => x.token === token);
      if (me) { me.paused = true; await env.SITE_DATA.put(SUBSCRIBER_INDEX_KEY, JSON.stringify(index)); }
      return subPage("Unsubscribed", `<h2 style="margin:0 0 8px">You're unsubscribed ✅</h2><p>You won't get the daily “What's on today” email any more.</p>${me ? `<p style="margin:14px 0 0"><a href="/api/manage-subscription?token=${encodeURIComponent(token)}" style="color:#76220b;font-weight:700">Changed your mind? Manage your subscription →</a></p>` : ""}`);
    }
    if (path === "/api/manage-subscription" && (request.method === "GET" || request.method === "POST")) {
      let token = url.searchParams.get("token") || "", action = "";
      if (request.method === "POST") { try { const f = await request.formData(); token = String(f.get("token") || token); action = String(f.get("action") || ""); } catch {} }
      const index = await readSubs(), me = index.find((x) => x.token === token);
      if (!me) return subPage("Subscription", `<h2 style="margin:0 0 8px">We couldn't find that subscription</h2><p>It may already have been removed. You can subscribe again any time from <a href="/" style="color:#76220b;font-weight:700">4dasistas.ca</a>.</p>`);
      let note = "";
      if (action === "pause") { me.paused = true; note = "Paused — you won't get the daily email."; }
      else if (action === "resume") { delete me.paused; note = "You're subscribed again 🎉"; }
      else if (action === "delete") {
        await env.SITE_DATA.put(SUBSCRIBER_INDEX_KEY, JSON.stringify(index.filter((x) => x.token !== token)));
        return subPage("Removed", `<h2 style="margin:0 0 8px">Your email was removed 🗑️</h2><p>We've deleted ${escapeHtml(me.email)} from the daily list.</p>`);
      }
      if (action) await env.SITE_DATA.put(SUBSCRIBER_INDEX_KEY, JSON.stringify(index));
      return subPage("Manage subscription", `<h2 style="margin:0 0 6px">Manage your subscription ⚙️</h2><p style="margin:0 0 4px">Daily “What's on today” email to <strong>${escapeHtml(me.email)}</strong></p><p style="margin:0 0 10px">Status: <strong style="color:${me.paused ? "#b3261e" : "#2a7a4a"}">${me.paused ? "Paused" : "Subscribed"}</strong></p>${note ? `<p style="background:#e6f4ea;border-radius:10px;padding:8px 10px">${escapeHtml(note)}</p>` : ""}${me.paused ? subBtn("Turn it back on", "resume", token, "#ce8491", "#fff") : subBtn("Pause the daily email", "pause", token, "#fff", "#76220b")}${subBtn("Remove my email completely", "delete", token, "#fdecea", "#b3261e")}`);
    }

    // ---- Club Members Schedule (public sign-in/profile/event-availability routes) ----

    const cmMembersMatch = path.match(/^\/api\/clubs\/([^/]+)\/members\/?$/);
    const userByIdMatch = path.match(/^\/api\/users\/([^/]+)\/?$/);
    const cmEventsMatch = path.match(/^\/api\/clubs\/([^/]+)\/events\/?$/);
    const cmEventResponsesMatch = path.match(/^\/api\/clubs\/([^/]+)\/events\/([^/]+)\/responses\/?$/);
    const cmEventResponseByMemberMatch = path.match(/^\/api\/clubs\/([^/]+)\/events\/([^/]+)\/responses\/([^/]+)\/?$/);

    // Global sign-in: username+PIN identifies one person, independent of any club.
    if (path === "/api/login" && request.method === "POST") {
      let body;
      try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      let username = sanitizeUsername(body.username);
      const pin = String(body.pin || "").trim();
      // A phone number works as a login name too (it's resolved to the account's username, so the same rate limits apply).
      { const rawU = String(body.username || "").trim();
        if (/^[\d\s().+-]{7,20}$/.test(rawU) && bmDigits(rawU).length >= 10) {
          const r = await usernameForPhone(env, bmDigits(rawU), ctx);
          if (r === "ambiguous") return jsonResponse({ error: "More than one account uses that number — please log in with your username" }, 400, corsHeaders);
          if (r) username = r;
        }
        const em = rawU.includes("@") ? okEmail(rawU) : "";
        if (em) { const same = (await listAllUsers(env)).filter((u) => okEmail(u.email) === em); if (same.length === 1) username = same[0].username; else if (same.length > 1) return jsonResponse({ error: "More than one account uses that email — please log in with your username" }, 400, corsHeaders); }
      }
      if (!username || !pin) return jsonResponse({ error: "Username (or phone number) and PIN are required" }, 400, corsHeaders);

      // Usernames are now predictable (firstname.initial), and PINs are only 4 digits - without a
      // limit here, an unlimited number of guesses would make the PIN effectively no protection at
      // all. Cap both by IP (stops one attacker hammering many accounts) and by the username itself
      // (stops many IPs/a botnet focusing on one account) - every attempt counts, not just failures,
      // so the limit can't be probed around by checking which responses increment it.
      const ip = request.headers.get("CF-Connecting-IP") || "unknown";
      const hourSlot = Math.floor(Date.now() / 3600000);
      const loginIpKey = `loginrate:ip:${ip}:${hourSlot}`;
      const loginUserKey = `loginrate:user:${username}:${hourSlot}`;
      const nIp = await rateTouch(env, loginIpKey, 3700), nUser = nIp === null ? null : await rateTouch(env, loginUserKey, 3700);
      if (nIp !== null && nUser !== null) { // D1 counters (no KV writes)
        if (nIp > LOGIN_MAX_ATTEMPTS_PER_IP_PER_HOUR) return jsonResponse({ error: "Too many login attempts from this connection — please try again in an hour" }, 429, corsHeaders);
        if (nUser > LOGIN_MAX_ATTEMPTS_PER_USERNAME_PER_HOUR) return jsonResponse({ error: "Too many attempts for this account — please try again in an hour, or ask an admin to reset your PIN" }, 429, corsHeaders);
      } else {
      const [loginIpCount, loginUserCount] = await Promise.all([env.SITE_DATA.get(loginIpKey), env.SITE_DATA.get(loginUserKey)]);
      if (Number(loginIpCount || 0) >= LOGIN_MAX_ATTEMPTS_PER_IP_PER_HOUR) {
        return jsonResponse({ error: "Too many login attempts from this connection — please try again in an hour" }, 429, corsHeaders);
      }
      if (Number(loginUserCount || 0) >= LOGIN_MAX_ATTEMPTS_PER_USERNAME_PER_HOUR) {
        return jsonResponse({ error: "Too many attempts for this account — please try again in an hour, or ask an admin to reset your PIN" }, 429, corsHeaders);
      }
      await Promise.all([
        env.SITE_DATA.put(loginIpKey, String(Number(loginIpCount || 0) + 1), { expirationTtl: 3700 }),
        env.SITE_DATA.put(loginUserKey, String(Number(loginUserCount || 0) + 1), { expirationTtl: 3700 }),
      ]);
      }

      const userId = await findUserIdByUsername(env, username);
      const user = userId ? await readUser(env, userId) : null;
      if (!user || user.pinHash !== await sha256Hex(pin)) {
        return jsonResponse({ error: "Username or PIN is incorrect" }, 401, corsHeaders);
      }
      user.lastLoginAt = Date.now();
      user.lastSeenAt = user.lastLoginAt;
      if (!(await touchMember(env, user.id, true))) await writeUser(env, user); // (D1 when available — no KV write)
      const token = await createMemberSession(env, user.id);
      const clubs = await allClubIdsContaining(env, user.id);
      return jsonResponse({ ...publicUser(user), clubs, waitlist: visibleWaitlist(user, clubs), token }, 200, corsHeaders);
    }

    // Forgot PIN: they type the phone number, email or username they signed up with. If that account has an email on file we mail a
    // one-hour reset link there (never to an address typed in the form). The reply is always the same, so it can't be used to find out who has an account.
    if (path === "/api/forgot-pin" && request.method === "POST") {
      let body; try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const raw = String(body.identifier || "").trim().slice(0, 120);
      if (!raw) return jsonResponse({ error: "Enter the phone number or email you signed up with" }, 400, corsHeaders);
      const ip = request.headers.get("CF-Connecting-IP") || "unknown";
      const hr = Math.floor(Date.now() / 3600000);
      const nIp = await rateTouch(env, `forgotrate:ip:${ip}:${hr}`, 3700), nId = await rateTouch(env, `forgotrate:id:${raw.toLowerCase()}:${hr}`, 3700);
      if ((nIp !== null && nIp > 8) || (nId !== null && nId > 3)) return jsonResponse({ error: "Too many requests — please try again in an hour" }, 429, corsHeaders);
      let user = null, ambiguous = false;
      const em = okEmail(raw);
      if (em) user = (await listAllUsers(env)).find((u) => okEmail(u.email) === em) || null;
      else if (/^[\d\s().+-]{7,20}$/.test(raw) && bmDigits(raw).length >= 10) {
        const r = await usernameForPhone(env, bmDigits(raw), ctx);
        if (r === "ambiguous") ambiguous = true; else if (r) { const id = await findUserIdByUsername(env, r); user = id ? await readUser(env, id) : null; }
      } else { const un = sanitizeUsername(raw); const id = un ? await findUserIdByUsername(env, un) : null; user = id ? await readUser(env, id) : null; }
      const origin = env.SITE_ORIGIN || "https://4dasistas.ca";
      const to = user ? okEmail(user.email) : "";
      if (user && to && env.RESEND_API_KEY) {
        const tok = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "");
        await env.SITE_DATA.put(`pinreset:${await sha256Hex(tok)}`, JSON.stringify({ userId: user.id, at: Date.now() }), { expirationTtl: 3600 });
        const link = `${origin}/#/reset-pin/${tok}`;
        const html = emailShell(env, { emoji: "🔑", title: "Reset your PIN", preheader: "Choose a new PIN for your 4DASISTAS login",
          body: `<p style="margin:0 0 10px">Hi ${escapeHtml(String(user.name || "").split(" ")[0])}, tap the button to choose a new PIN. Your login name is <strong>${escapeHtml(user.username)}</strong>.</p><p style="margin:16px 0 4px">${emailBtn(link, "Choose a new PIN →")}</p>`,
          footer: "This link works for 1 hour. If you didn't ask for it, you can ignore this email — your PIN stays the same." });
        ctx.waitUntil(postResend(env, { from: env.FROM_EMAIL || "4DASISTAS <updates@4dasistas.ca>", to: [to], subject: "Reset your 4DASISTAS PIN", html }).catch(() => {}));
      } else if (user && bmDigits(user.phone).length >= 10 && env.WHATSAPP_TOKEN && env.WHATSAPP_PHONE_ID) {
        // No email, but a phone number: send the same link as a WhatsApp message (approved template; body {{1}} = first name, {{2}} = link).
        const tok = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "");
        await env.SITE_DATA.put(`pinreset:${await sha256Hex(tok)}`, JSON.stringify({ userId: user.id, at: Date.now() }), { expirationTtl: 3600 });
        let digits = bmDigits(user.phone); if (digits.length === 10) digits = "1" + digits;
        const link = `${origin}/#/reset-pin/${tok}`;
        const r = await fetch(`https://graph.facebook.com/v21.0/${env.WHATSAPP_PHONE_ID}/messages`, { method: "POST", headers: { "Authorization": `Bearer ${env.WHATSAPP_TOKEN}`, "Content-Type": "application/json" },
          body: JSON.stringify({ messaging_product: "whatsapp", to: digits, type: "template", template: { name: env.WHATSAPP_TEMPLATE || "pin_reset", language: { code: env.WHATSAPP_LANG || "en" }, components: [{ type: "body", parameters: [{ type: "text", text: String(user.name || "there").split(" ")[0] }, { type: "text", text: link }] }] } }) }).catch((e) => ({ ok: false, text: async () => String(e) }));
        if (!r.ok) { console.error("WhatsApp send failed", r.status, (await r.text()).slice(0, 300)); sendAdminEmail(env, ctx, `PIN reset requested: ${user.name}`, emailShell(env, { emoji: "🔑", title: "Someone forgot their PIN", body: `<p style="margin:0">${escapeHtml(user.name)} asked for a PIN reset but the WhatsApp message failed to send. Reset it from the admin page.</p>` })); }
      } else if (user && bmDigits(user.phone).length >= 10) {
        // No email on file: the admin gets a button that opens WhatsApp to that member with a ready-to-send reset link (works for 24 hours).
        const tok = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "");
        await env.SITE_DATA.put(`pinreset:${await sha256Hex(tok)}`, JSON.stringify({ userId: user.id, at: Date.now() }), { expirationTtl: 86400 });
        let digits = bmDigits(user.phone); if (digits.length === 10) digits = "1" + digits;
        const msg = `Salam ${String(user.name || "").split(" ")[0]}! Here's your link to choose a new 4DS PIN (works for 24 hours): ${origin}/#/reset-pin/${tok}\nYour login name is ${user.username}`;
        sendAdminEmail(env, ctx, `PIN reset requested: ${user.name}`, emailShell(env, { emoji: "🔑", title: "Someone forgot their PIN",
          body: `<p style="margin:0 0 6px"><strong>${escapeHtml(user.name)}</strong> <span style="color:#776867">@${escapeHtml(user.username)}</span> asked for a PIN reset and has no email on file.</p><p style="margin:0 0 6px">Tap the button and press send in WhatsApp.</p><p style="margin:16px 0 4px">${emailBtn(`https://wa.me/${digits}?text=${encodeURIComponent(msg)}`, "Send the link on WhatsApp →", "#25a244")}</p>` }));
      } else if (user || ambiguous) {
        // No email on file (or two accounts share the number): nothing is sent to the requester — an admin is told so she can help.
        sendAdminEmail(env, ctx, `PIN reset requested: ${user ? user.name : raw}`, emailShell(env, { emoji: "🔑", title: "Someone forgot their PIN",
          body: `<p style="margin:0 0 6px">${user ? `<strong>${escapeHtml(user.name)}</strong> <span style="color:#776867">@${escapeHtml(user.username)}</span>` : `Someone typed <strong>${escapeHtml(raw)}</strong> (matches more than one account)`} asked for a PIN reset, but there's no email on file to send a link to.</p><p style="margin:0">Reset it from the admin page and message them the new PIN.</p>` }));
      }
      return jsonResponse({ ok: true }, 200, corsHeaders);
    }
    if (path === "/api/reset-pin" && request.method === "POST") {
      let body; try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const tok = String(body.token || ""), pin = String(body.pin || "").trim();
      if (!/^[a-f0-9]{64}$/.test(tok)) return jsonResponse({ error: "This reset link isn't valid — please request a new one" }, 400, corsHeaders);
      if (!/^\d{4}$/.test(pin)) return jsonResponse({ error: "PIN must be exactly 4 digits" }, 400, corsHeaders);
      const ip = request.headers.get("CF-Connecting-IP") || "unknown";
      const nIp = await rateTouch(env, `resetrate:ip:${ip}:${Math.floor(Date.now() / 3600000)}`, 3700);
      if (nIp !== null && nIp > 20) return jsonResponse({ error: "Too many attempts — please try again later" }, 429, corsHeaders);
      const key = `pinreset:${await sha256Hex(tok)}`;
      const rec = JSON.parse((await env.SITE_DATA.get(key)) || "null");
      const user = rec && rec.userId ? await readUser(env, rec.userId) : null;
      if (!user) return jsonResponse({ error: "This reset link has expired or was already used — please request a new one" }, 400, corsHeaders);
      user.pinHash = await sha256Hex(pin);
      await writeUser(env, user);
      await env.SITE_DATA.delete(key);
      // Someone who forgot their PIN has often used up their log-in tries: a fresh PIN gets fresh tries.
      try { const k = `loginrate:user:${user.username}:${Math.floor(Date.now() / 3600000)}`; await env.SITE_DATA.delete(k); if (env.DB) await env.DB.prepare("DELETE FROM rate_limits WHERE k = ?").bind(k).run(); } catch {}
      return jsonResponse({ ok: true, username: user.username }, 200, corsHeaders);
    }

    // Public self-signup (Sign Up form): creates the account, joins the chosen club, and signs them in.
    if (path === "/api/signup" && request.method === "POST") {
      let body;
      try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const name = String(body.name || "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 60);
      const pin = String(body.pin || "").trim();
      const clubId = String(body.clubId || "");
      if (!name) return jsonResponse({ error: "Please enter your name" }, 400, corsHeaders);
      const username = await generateUniqueUsername(env, name);
      if (!username) return jsonResponse({ error: "Please enter your first name and last initial (e.g. Amina K.)" }, 400, corsHeaders);
      if (!/^\d{4}$/.test(pin)) return jsonResponse({ error: "PIN must be exactly 4 digits" }, 400, corsHeaders);
      const clubIds = new Set((await readClubRoster(env)).map((c) => c.id));
      // clubId is optional - someone who already told us their club picks some other way (a paper/DM
      // form, or they're just not ready to pick yet) can create a login with no club attached; an
      // admin assigns their club(s) afterward from the member-edit screen.
      if (clubId && !clubIds.has(clubId)) return jsonResponse({ error: "Please pick a club from the list" }, 400, corsHeaders);
      // Organizers need ONE way to reach every member (phone/WhatsApp OR email, their choice). Same rule on the website and in the app.
      const suPhone = sanitizePhone(body.phone), suEmail = okEmail(body.email);
      if (body.email && String(body.email).trim() && !suEmail) return jsonResponse({ error: "Please check the email address" }, 400, corsHeaders);
      if (!suPhone && !suEmail && !(await isAdminRequest(env, request))) return jsonResponse({ error: "Please add a phone number or an email so organizers can reach you" }, 400, corsHeaders);

      return oneAccountAtATime(env, async () => {
      // The same person signing up again (forgot she has a login, lost her PIN, or typed her name a little differently) is sent to log in. Copies nobody ever used are folded into the new account.
      const same = await findSamePerson(env, { name, phone: suPhone, email: suEmail }); if (same.used) return jsonResponse({ error: sameAccountMsg(same.used), hasAccount: true }, 409, corsHeaders);
      const ip = request.headers.get("CF-Connecting-IP") || "unknown";
      const ipKey = `signuprate:${ip}:${Math.floor(Date.now() / 3600000)}`;
      const dayKey = `signupday:${new Date().toISOString().slice(0, 10)}`;
      const [ipCount, dayCount] = await Promise.all([env.SITE_DATA.get(ipKey), env.SITE_DATA.get(dayKey)]);
      if (Number(ipCount || 0) >= SIGNUP_MAX_PER_IP_PER_HOUR) return jsonResponse({ error: "Too many sign-ups from this connection — please try again in an hour" }, 429, corsHeaders);
      if (Number(dayCount || 0) >= SIGNUP_MAX_PER_DAY) return jsonResponse({ error: "Sign-ups are very busy right now — please message us on Instagram" }, 429, corsHeaders);

      if (await findUserIdByUsername(env, username)) return jsonResponse({ error: "That login was just taken — please try submitting again" }, 409, corsHeaders);

      // They may pick as many clubs as they like, in order. The first ones (2 by default) become join requests; the rest are saved for later.
      const picks = clubId ? [...new Set([clubId, ...(Array.isArray(body.waitlist) ? body.waitlist : []).map(String)])].filter((id) => clubIds.has(id)).slice(0, 30) : [];
      const startLimit = picks.length ? await clubStartLimit(env) : 2, requested = picks.slice(0, startLimit), waitlist = picks.slice(startLimit);
      const user = { id: crypto.randomUUID(), name, username, pinHash: await sha256Hex(pin), photo: sanitizePhoto(body.photo), waitlist, createdAt: Date.now() };
      user.lastLoginAt = user.createdAt; user.lastSeenAt = user.createdAt;
      { const sf = sanitizeSignupForm(body.form, "site"); if (sf) user.form = sf; }
      await refAttach(env, user, body.ref);
      if (suPhone) user.phone = suPhone;
      if (suEmail) user.email = suEmail;
      await writeUser(env, user);
      await reserveUsername(env, username, user.id);
      _memberSearchCache = null;
      // Signing up no longer drops anyone straight into a club - their #1 pick becomes a request an admin
      // approves (the account itself, and the form that goes to organizers, are unchanged).
      if (clubId) {
        const roster = await readClubRoster(env);
        for (const id of requested) {
          await env.SITE_DATA.put(joinReqKey(id, user.id), JSON.stringify({ at: Date.now() }));
          const club = roster.find((c) => c.id === id);
          if (club) notifyAdminOfJoinRequest(env, ctx, user, club);
        }
      } else {
        // signed up without asking for a club: still tell the admin there's a new member (the join-request email covers the other case)
        queueClubDaily(env, ctx, user);
      }
      await Promise.all([
        env.SITE_DATA.put(ipKey, String(Number(ipCount || 0) + 1), { expirationTtl: 3700 }),
        env.SITE_DATA.put(dayKey, String(Number(dayCount || 0) + 1), { expirationTtl: 90000 }),
      ]);
      const token = await createMemberSession(env, user.id);
      const clubs = await allClubIdsContaining(env, user.id);
      foldSpares(env, ctx, user.id, same.spare);
      return jsonResponse({ ...publicUser(user), clubs, pending: requested, waitlist: visibleWaitlist(user, clubs), token }, 201, corsHeaders);
      });
    }

    if (cmMembersMatch && request.method === "GET") {
      // Full names + usernames: signed-in members, the main admin and club admins only (the PUBLIC list is /public-members: first names only).
      let allowed = false;
      { const ah = request.headers.get("Authorization") || "", tk = ah.startsWith("Bearer ") ? ah.slice(7) : "";
        if (tk && (await env.SITE_DATA.get(`membersession:${tk}`))) allowed = true;
        const ck = request.headers.get("Cookie") || "", sm = ck.match(/(?:^|;\s*)session=([^;]+)/), lm = ck.match(/(?:^|;\s*)leadsession=([^;]+)/);
        if (!allowed && sm && (await env.SITE_DATA.get(`session:${sm[1]}`))) allowed = true;
        if (!allowed && lm && (await env.SITE_DATA.get(`leadsession:${lm[1]}`))) allowed = true; }
      if (!allowed) return jsonResponse({ error: "Log in to see the member list" }, 401, corsHeaders);
      const clubId = decodeURIComponent(cmMembersMatch[1]);
      const members = await resolveClubMembers(env, clubId);
      return jsonResponse({ members: members.map(publicUser) }, 200, corsHeaders);
    }

    // Public self-signup is intentionally disabled — only the admin panel creates members
    // (POST /api/admin/club-members/:clubId), so profiles can never be created by a random visitor.

    if (userByIdMatch && request.method === "GET") {
      const userId = decodeURIComponent(userByIdMatch[1]);
      const user = await readUser(env, userId);
      if (!user) return jsonResponse({ error: "Not found" }, 404, corsHeaders);
      return jsonResponse(publicUser(user), 200, corsHeaders);
    }

    if (userByIdMatch && request.method === "PUT") {
      const userId = decodeURIComponent(userByIdMatch[1]);
      let body;
      try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const authHeader = request.headers.get("Authorization") || "";
      const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : String(body.token || "");
      const ok = await verifyMemberToken(env, userId, token);
      if (!ok) return jsonResponse({ error: "Not signed in" }, 401, corsHeaders);
      const user = await readUser(env, userId);
      if (!user) return jsonResponse({ error: "Not found" }, 404, corsHeaders);
      if (body.photo !== undefined) { const ph = sanitizePhoto(body.photo); if (!ph) return jsonResponse({ error: "That picture didn't work. Please try another one, or choose an emoji." }, 400, corsHeaders); user.photo = ph; } // everyone has a picture or an emoji, so it can be changed but not emptied
      // Members can change their own last name and username (first name stays; the username is the login, so it needs the current PIN).
      if (body.lastName !== undefined) {
        const last = String(body.lastName || "").replace(/[^\p{L}'’.\- ]/gu, "").replace(/\s+/g, " ").trim().slice(0, 30);
        if (last.length < 1) return jsonResponse({ error: "Please enter your last name (or just your initial)" }, 400, corsHeaders);
        const first = String(user.name || "").trim().split(/\s+/)[0] || "";
        user.name = `${first} ${last}`.trim();
      }
      if (body.username !== undefined && sanitizeUsername(body.username) !== user.username) {
        const nu = sanitizeUsername(body.username);
        if (!nu) return jsonResponse({ error: "Usernames are 2–40 letters, numbers, dots, dashes or underscores" }, 400, corsHeaders);
        if (!user.mustChangePin) {
          const k = `loginrate:user:${user.username}:${Math.floor(Date.now() / 3600000)}`;
          const n = Number(await env.SITE_DATA.get(k) || 0);
          if (n >= LOGIN_MAX_ATTEMPTS_PER_USERNAME_PER_HOUR) return jsonResponse({ error: "Too many attempts — please try again in an hour" }, 429, corsHeaders);
          await env.SITE_DATA.put(k, String(n + 1), { expirationTtl: 3700 });
          if (user.pinHash !== await sha256Hex(String(body.currentPin || "").trim())) return jsonResponse({ error: "Enter your current PIN to change your username" }, 401, corsHeaders);
        }
        const owner = await findUserIdByUsername(env, nu);
        if (owner && owner !== user.id) return jsonResponse({ error: "That username is already taken" }, 409, corsHeaders);
        await reserveUsername(env, nu, user.id);
        await releaseUsername(env, user.username);
        user.username = nu;
      }
      if (Array.isArray(body.notifOff)) user.notifOff = [...new Set(body.notifOff.map(String))].filter((c) => NOTIF_CATS.includes(c));
      if (body.newPin !== undefined) {
        const newPin = String(body.newPin || "").trim();
        if (!/^\d{4}$/.test(newPin)) return jsonResponse({ error: "PIN must be exactly 4 digits" }, 400, corsHeaders);
        // The forced first-sign-in change (starting PIN 1234) needs nothing more. A voluntary change must
        // prove the CURRENT pin, or anyone holding a signed-in-but-unattended phone could change it and
        // lock the owner out. Those guesses share the login rate limit's per-username counter, so this
        // route can't be used to brute-force the 4-digit PIN around /api/login's cap.
        if (!user.mustChangePin) {
          const changeUserKey = `loginrate:user:${user.username}:${Math.floor(Date.now() / 3600000)}`;
          const changeCount = Number(await env.SITE_DATA.get(changeUserKey) || 0);
          if (changeCount >= LOGIN_MAX_ATTEMPTS_PER_USERNAME_PER_HOUR) {
            return jsonResponse({ error: "Too many attempts — please try again in an hour, or ask an admin to reset your PIN" }, 429, corsHeaders);
          }
          await env.SITE_DATA.put(changeUserKey, String(changeCount + 1), { expirationTtl: 3700 });
          if (user.pinHash !== await sha256Hex(String(body.currentPin || "").trim())) {
            return jsonResponse({ error: "Current PIN is incorrect" }, 401, corsHeaders);
          }
        }
        user.pinHash = await sha256Hex(newPin);
        user.mustChangePin = false;
      }
      await writeUser(env, user);
      return jsonResponse(publicUser(user), 200, corsHeaders);
    }

    if (cmEventsMatch && request.method === "GET") {
      const clubId = decodeURIComponent(cmEventsMatch[1]);
      return jsonResponse({ events: await readClubEvents(env, clubId) }, 200, corsHeaders);
    }

    if (cmEventResponsesMatch && request.method === "GET") {
      const clubId = decodeURIComponent(cmEventResponsesMatch[1]);
      const eventId = decodeURIComponent(cmEventResponsesMatch[2]);
      const [members, raw] = await Promise.all([
        resolveClubMembers(env, clubId),
        env.SITE_DATA.get(clubEventResponsesKey(clubId, eventId)),
      ]);
      const responses = raw ? JSON.parse(raw) : {};
      const aggregate = {};
      const byMember = [];
      for (const member of members) {
        const slots = responses[member.id] || [];
        if (slots.length) byMember.push({ id: member.id, name: member.name, username: member.username, slots });
        for (const slot of slots) aggregate[slot] = (aggregate[slot] || 0) + 1;
      }
      return jsonResponse({ members: byMember, aggregate }, 200, corsHeaders);
    }

    if (cmEventResponseByMemberMatch && request.method === "PUT") {
      const clubId = decodeURIComponent(cmEventResponseByMemberMatch[1]);
      const eventId = decodeURIComponent(cmEventResponseByMemberMatch[2]);
      const userId = decodeURIComponent(cmEventResponseByMemberMatch[3]);
      let body;
      try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const authHeader = request.headers.get("Authorization") || "";
      const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : String(body.token || "");
      const ok = await verifyMemberToken(env, userId, token);
      if (!ok) return jsonResponse({ error: "Not signed in" }, 401, corsHeaders);
      const memberIds = await readClubMemberIds(env, clubId);
      if (!memberIds.includes(userId)) return jsonResponse({ error: "Not a member of this club" }, 403, corsHeaders);
      const events = await readClubEvents(env, clubId);
      const event = events.find(e => e.id === eventId);
      if (!event) return jsonResponse({ error: "Event not found" }, 404, corsHeaders);
      const key = clubEventResponsesKey(clubId, eventId);
      const raw = await env.SITE_DATA.get(key);
      const responses = raw ? JSON.parse(raw) : {};
      responses[userId] = sanitizeEventSlots(body.slots, event);
      await env.SITE_DATA.put(key, JSON.stringify(responses));
      return jsonResponse({ slots: responses[userId] }, 200, corsHeaders);
    }

    // ---- Event-idea boards ----
    const ideasListMatch = path.match(/^\/api\/clubs\/([^/]+)\/ideas\/?$/);
    const ideaVoteMatch = path.match(/^\/api\/clubs\/([^/]+)\/ideas\/([^/]+)\/vote\/?$/);
    const ideaOneMatch = path.match(/^\/api\/clubs\/([^/]+)\/ideas\/([^/]+)\/?$/);
    // Who is acting? A signed-in member (Bearer token) or a guest who only gave a name (X-Guest-Id / X-Guest-Name).
    const ideaWho = async () => {
      const authHeader = request.headers.get("Authorization") || "";
      const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
      if (token) {
        const raw = await env.SITE_DATA.get(`membersession:${token}`);
        let userId = null;
        try { userId = raw ? JSON.parse(raw).userId : null; } catch { userId = null; }
        const user = userId ? await readUser(env, userId) : null;
        if (user) return { id: `m:${user.id}`, name: sanitizePersonName(user.name) || "Member" };
      }
      const gid = request.headers.get("X-Guest-Id") || "";
      let gname = "";
      try { gname = sanitizePersonName(decodeURIComponent(request.headers.get("X-Guest-Name") || "")); } catch { gname = ""; }
      if (/^[A-Za-z0-9_-]{16,64}$/.test(gid) && gname.length >= 2) return { id: `g:${gid}`, name: gname };
      // The site admin (the same /editor password session, not a club membership) can also vote / mark
      // availability as themselves, without joining as a guest first — many members don't have accounts
      // yet and Lujane needs to use these pages herself. Inlined (not the later isValidSession/
      // getSessionToken helpers below) because this runs earlier in the request than those are defined.
      const cookieHeader = request.headers.get("Cookie") || "";
      const sessionMatch = cookieHeader.match(/(?:^|;\s*)session=([^;]+)/);
      if (sessionMatch) {
        const raw = await env.SITE_DATA.get(`session:${sessionMatch[1]}`);
        if (raw) return { id: "admin", name: "Admin" };
      }
      return null;
    };
    const ideaClub = async (m) => { const id = decodeURIComponent(m[1]); return (await isKnownClubId(env, id)) ? id : null; };
    const refreshName = (ideas, who) => {
      for (const i of ideas) {
        if (i.by && typeof i.by === "object" && i.by.id === who.id) i.by.name = who.name;
        if (Array.isArray(i.votes)) for (const v of i.votes) if (v && typeof v === "object" && v.id === who.id) v.name = who.name;
      }
    };
    const ideaIp = request.headers.get("CF-Connecting-IP") || "unknown";
    // Only people actually IN a club (or the admin) may add options / vote on its board. Guests and
    // members of other clubs can still look at the board.
    const canActInClub = async (who, clubId) => {
      if (who.id === "admin") return true;
      if (!who.id.startsWith("m:")) return false;
      return (await readClubMemberIds(env, clubId)).includes(who.id.slice(2));
    };
    const NOT_IN_CLUB = "Only members of this club can vote or add ideas";

    // Public: current members of a club (first name + opaque id + the date they joined 4DASISTAS) — nothing else.
    const pubMembersMatch = path.match(/^\/api\/clubs\/([^/]+)\/public-members\/?$/);
    if (pubMembersMatch && request.method === "GET") {
      const cid = decodeURIComponent(pubMembersMatch[1]);
      if (!(await isKnownClubId(env, cid))) return jsonResponse({ error: "Unknown club" }, 404, corsHeaders);
      const members = [];
      for (const uid of (await readClubMemberIds(env, cid)).slice(0, 300)) {
        const u = await readUser(env, uid);
        if (!u || (u.archived && u.archived.reason !== "travelling")) continue;
        members.push({ p: await pubId(env, uid), first: pubName(u.name, u.username), joined: u.createdAt ? new Date(u.createdAt).toISOString().slice(0, 10) : "" });
      }
      members.sort((a, b) => a.first.localeCompare(b.first));
      return jsonResponse({ members }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
    }
    // Public: one person's joined date + the clubs they're in, reachable only through a club's member list or a past event's attendee list.
    if (path === "/api/public-profile" && request.method === "GET") {
      const evId = url.searchParams.get("event"), clubId = url.searchParams.get("club"), pid = String(url.searchParams.get("p") || "");
      let ids = [];
      if (evId) { const ev1 = (await readClubCal(env)).find((e) => e.id === evId); if (ev1 && !ev1.tbd && ev1.date < new Date().toISOString().slice(0, 10)) ids = (ev1.rsvps || []).filter((x) => x.status === "going" && !String(x.id).startsWith("g:")).map((x) => x.id); }
      else if (clubId) ids = await readClubMemberIds(env, clubId);
      for (const uid of ids) {
        if ((await pubId(env, uid)) !== pid) continue;
        const u = await readUser(env, uid); if (!u) break;
        const roster = await readClubRoster(env), mine = await allClubIdsContaining(env, uid);
        const todayIso = new Date().toISOString().slice(0, 10);
        const activities = (await readClubCal(env)).map((e) => calFor(e, uid)).filter((e) => !e.tbd && e.date < todayIso && (e.rsvps || []).some((x) => x.id === uid && x.status === "going"))
          .sort((a, b) => b.date.localeCompare(a.date)).map((e) => ({ title: e.title, date: e.date, clubs: calClubs(e).map((cid) => (roster.find((c) => c.id === cid) || {}).title).filter(Boolean) }));
        return jsonResponse({ first: pubName(u.name, u.username), joined: u.createdAt ? new Date(u.createdAt).toISOString().slice(0, 10) : "", clubs: mine.map((id) => (roster.find((c) => c.id === id) || {}).title).filter(Boolean), activities }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
      }
      return jsonResponse({ error: "Not found" }, 404, corsHeaders);
    }
    // ---- Find yourself (sign in from an event form): GET /api/member-search?q=ana  →  [{username, name:"Ana K."}] ----
    if (path === "/api/member-search" && request.method === "GET") {
      const q = String(url.searchParams.get("q") || "").trim().toLowerCase();
      if (q.length < 3) return jsonResponse({ results: [] }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
      const rk = `msrch:${request.headers.get("CF-Connecting-IP") || "unknown"}:${Math.floor(Date.now() / 3600000)}`;
      const used = Number(await env.SITE_DATA.get(rk) || 0);
      if (used >= 60) return jsonResponse({ error: "Too many searches — try again in a while" }, 429, corsHeaders);
      await env.SITE_DATA.put(rk, String(used + 1), { expirationTtl: 3700 });
      if (!_memberSearchCache || Date.now() - _memberSearchCache.at > 120000) _memberSearchCache = { at: Date.now(), people: (await listAllUsers(env)).filter((u) => u && u.username && u.name && !(u.archived && u.archived.reason !== "travelling")).map((u) => ({ username: u.username, name: String(u.name), low: String(u.name).toLowerCase() })) };
      const short = (n) => { const parts = n.split(/\s+/); return parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1].slice(0, 1).toUpperCase()}.` : parts[0]; };
      return jsonResponse({ results: _memberSearchCache.people.filter((p) => p.low.includes(q)).slice(0, 6).map((p) => ({ username: p.username, name: short(p.name) })) }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
    }
    // ---- Club calendar (public list; member details + RSVP) ----
    // ---- Event photos (uploaded by an admin or a page editor): stored in D1, served with long caching ----
    const imgMatch = path.match(/^\/api\/cal-img\/([a-z0-9]{8,24})$/);
    if (imgMatch && request.method === "GET") {
      const ck = new Request(`${url.origin}/api/cal-img/${imgMatch[1]}`), hit = await caches.default.match(ck);
      if (hit) return hit;
      await calImgEnsure(env);
      const f = await env.DB.prepare("SELECT ctype, b64 FROM cal_images WHERE id = ?").bind(imgMatch[1]).first();
      if (!f) return new Response("Not found", { status: 404, headers: corsHeaders });
      const res = new Response(Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0)), { status: 200, headers: { ...corsHeaders, "Content-Type": f.ctype || "image/jpeg", "Cache-Control": "public, max-age=31536000, immutable" } });
      ctx.waitUntil(caches.default.put(ck, res.clone()));
      return res;
    }
    // ---- "Anyone with this link can edit the page": a secret link per event (made/turned off by an admin). Editors change the page's CONTENT only: not who's signed up, the club, the spots or the payment details. ----
    const editMatch = path.match(/^\/api\/event-edit\/([a-f0-9]{24})(\/image)?\/?$/);
    if (editMatch) {
      const tok = editMatch[1], all0 = await readClubCal(env), ev0 = all0.find((e) => e.editToken === tok);
      if (!ev0) return jsonResponse({ error: "This edit link isn't active any more — ask the organiser for a new one" }, 404, corsHeaders);
      const view = (e) => ({ priceText: e.priceText || "", placePrivate: !!e.placePrivate, inviteOnly: !!e.inviteOnly, endDate: e.endDate || "", altDates: e.altDates || [], signup: e.signup || "", contactUrl: e.contactUrl || "", spotsAlert: e.spotsAlert || null, id: e.id, slug: e.slug || "", title: e.title, date: e.date, time: e.time || "", place: e.place || "", mapUrl: e.mapUrl || "", desc: e.desc || "", rsvpBy: e.rsvpBy || "", rsvpHide: !!e.rsvpHide, tbd: !!e.tbd, blocks: e.blocks || [], theme: e.theme || null, hosts: e.hosts || [], clubIds: calClubs(e), form: e.form ? { title: e.form.title, intro: e.form.intro || "", footer: e.form.footer || "", fields: e.form.fields } : null, hasPayment: !!(e.form && e.form.payment), clubTitle: calClubs(e).map((c) => (roster0.find((r) => r.id === c) || {}).title || "").filter(Boolean).join(" × ") });
      const roster0 = await readClubRoster(env);
      if (editMatch[2] === "/image" && request.method === "POST") { const r = await calImgSave(request, env, ev0.id); return r.error ? jsonResponse({ error: r.error }, 400, corsHeaders) : jsonResponse(r, 201, corsHeaders); }
      if (!editMatch[2] && request.method === "GET") return jsonResponse({ event: view(ev0) }, 200, corsHeaders);
      if (!editMatch[2] && request.method === "PUT") {
        let body = {}; try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
        if (String(body.mapUrl || "").trim() && !isGoogleMapsUrl(body.mapUrl)) return jsonResponse({ error: "That isn't a Google Maps link — in Google Maps tap Share → Copy link" }, 400, corsHeaders);
        const f = calFields({ ...ev0, title: body.title !== undefined ? body.title : ev0.title, date: body.date !== undefined ? body.date : ev0.date, time: body.time !== undefined ? body.time : ev0.time, place: body.place !== undefined ? body.place : ev0.place, mapUrl: body.mapUrl !== undefined ? body.mapUrl : ev0.mapUrl, desc: body.desc !== undefined ? body.desc : ev0.desc, rsvpBy: body.rsvpBy !== undefined ? body.rsvpBy : ev0.rsvpBy, capacity: calCap(ev0), priceText: body.priceText !== undefined ? body.priceText : ev0.priceText });
        if (f.title.length < 3) return jsonResponse({ error: "Give the event a name (3+ letters)" }, 400, corsHeaders);
        if (!ev0.tbd && !isValidDateString(f.date)) return jsonResponse({ error: "Pick a date" }, 400, corsHeaders);
        if (ev0.tbd) { f.date = ""; f.rsvpBy = ""; }
        const design = calDesignFields(body);
        let cf = null; const formGiven = body.form !== undefined;
        if (formGiven && body.form) { cf = sanitizeCalForm(body.form); if (cf) { for (const fl of cf.fields) { const was = ((ev0.form && ev0.form.fields) || []).find((x) => x.id === fl.id); if (was && was.prices) fl.prices = was.prices; else delete fl.prices; } delete cf.rsvpBy; delete cf.desc; if (ev0.form && ev0.form.payment) cf.payment = ev0.form.payment; else delete cf.payment; } } // editors never touch the payment details
        const newSlug = f.title !== ev0.title ? calMakeSlug(all0, { ...ev0, title: f.title, slug: "" }) : "";
        const hk = `calhist:${ev0.id}`; let hist = []; try { hist = JSON.parse((await env.SITE_DATA.get(hk)) || "[]"); } catch {}
        hist = [calEditSnap(ev0), ...hist].slice(0, 5); // the last 5 versions are kept so an admin can undo
        const out = await calMutate(env, ev0.id, (ev) => {
          Object.assign(ev, f); ev.histN = hist.length;
          if (newSlug && newSlug !== ev.slug) { ev.oldSlugs = [...new Set([...(ev.oldSlugs || []), ev.slug].filter(Boolean))].slice(-5); ev.slug = newSlug; }
          calApplyDesign(ev, design);
          if (formGiven && cf) ev.form = cf;
          calDateForm(ev);
          ev.editedAt = Date.now(); ev.editedVia = "link";
        });
        if (!out) return jsonResponse({ error: "Busy right now — try again in a moment" }, 503, corsHeaders);
        try { await env.SITE_DATA.put(hk, JSON.stringify(hist)); } catch {}
        return jsonResponse({ ok: true, event: view(out) }, 200, corsHeaders);
      }
      return jsonResponse({ error: "Not allowed" }, 405, corsHeaders);
    }

    const calMatch = path.match(/^\/api\/club-calendar(?:\/([^/]+)(\/rsvp|\/form|\/mine|\/attendees|\/interest|\/receipt|\/checkout|\/claim|\/potluck|\/spot)?)?\/?$/);
    if (path === "/api/stripe/webhook" && request.method === "POST") {
      const raw = await request.text();
      if (!(await stripeVerify(env, raw, request.headers.get("Stripe-Signature")))) return jsonResponse({ error: "Bad signature" }, 400, corsHeaders);
      let evt; try { evt = JSON.parse(raw); } catch { return jsonResponse({ error: "Bad body" }, 400, corsHeaders); }
      if (evt.type === "checkout.session.completed" || evt.type === "checkout.session.async_payment_succeeded") {
        const s = (evt.data && evt.data.object) || {}, md = s.metadata || {};
        if (s.payment_status === "paid" && md.ev && md.uid && String(md.ev).startsWith("steps:")) {
          if (await stepsEnsure(env)) {
            const rid = String(md.ev).slice(6), row = await env.DB.prepare("SELECT pay FROM step_participants WHERE round_id = ? AND user_id = ?").bind(rid, md.uid).first();
            if (row) { const rec = stepPayRead(row.pay) || {}; rec.paid = true; rec.paidVia = "stripe"; rec.paidAt = Date.now(); rec.log = [...(Array.isArray(rec.log) ? rec.log : []), { at: Date.now(), what: "Paid by card (Stripe)" }].slice(-30); if (Number(s.amount_total) > 0) rec.paidAmount = Number(s.amount_total) / 100; delete rec.claimed;
              await env.DB.prepare("UPDATE step_participants SET pay = ? WHERE round_id = ? AND user_id = ?").bind(JSON.stringify(rec), rid, md.uid).run(); _stepsPublicMemo = { at: 0, data: null }; }
            else console.error("steps payment with no sign-up", rid, md.uid);
          }
        } else if (s.payment_status === "paid" && md.ev && md.uid) {
          await calCardPaid(env, ctx, md.ev, md.uid, Number(s.amount_total) || 0);
        }
      }
      return jsonResponse({ received: true }, 200, corsHeaders);
    }
    if (calMatch) {
      const M = request.method;
      const roster = await readClubRoster(env);
      const clubTitle = (id) => (roster.find((c) => c.id === id) || {}).title || "";
      if (!calMatch[1] && M === "GET") {
        const calAll = await readClubCal(env); if (calEnsureSlugs(calAll)) ctx.waitUntil(calBackfillSlugs(env));
        const links = await bmCalLinks(env, calAll);
        const events = calAll.filter((e) => !e.tbd).sort((a, b) => a.date.localeCompare(b.date) || String(a.time).localeCompare(String(b.time)))
          .map((e) => ({ ...(links.get(e.id) || {}), id: e.id, slug: e.slug, clubId: e.clubId, clubIds: calClubs(e), clubTitle: calClubs(e).map(clubTitle).filter(Boolean).join(" × "), title: e.title, date: e.date, endDate: e.endDate || "", ...(calOpts(e).length ? { altDates: e.altDates } : {}), time: e.time || "", hasForm: !!e.form, publicForm: !!e.form }));
        // Idea bubbles that the admin gave a DATE also show on the calendars (cached ~2 minutes so this stays cheap).
        if (!_calIdeaCache || Date.now() - _calIdeaCache.at > 120000) {
          const items = [];
          for (const c of roster) for (const i of await readClubIdeas(env, c.id)) if (i && /^\d{4}-\d{2}-\d{2}$/.test(i.date || "")) items.push({ id: `idea:${c.id}:${i.id}`, kind: "idea", clubId: c.id, clubIds: [c.id], clubTitle: c.title || "", title: i.title, emoji: i.emoji || "", date: i.date, time: "", done: !!i.done });
          _calIdeaCache = { at: Date.now(), items };
        }
        // every dated event/idea, past ones too — the public calendar goes back to the very first event. An idea that already became a real event that day is shown once (as the event).
        const ideaItems = _calIdeaCache.items.filter((i) => !events.some((e) => e.date === i.date && e.clubIds.some((c) => (i.clubIds || [i.clubId]).includes(c)) && sameActivity(e.title, i.title)));
        return jsonResponse({ events: events.concat(ideaItems).sort((a, b) => a.date.localeCompare(b.date)) }, 200, corsHeaders);
      }
      // PUBLIC (privacy-minimal): who attended a PAST event — first names only; people with a profile get an opaque id so their joined date + clubs can be looked up.
      if (calMatch[1] && calMatch[2] === "/attendees" && M === "GET") {
        const ev0 = calFind(await readClubCal(env), calMatch[1]);
        if (!ev0) return jsonResponse({ error: "Event not found" }, 404, corsHeaders);
        if (ev0.tbd || (calOpts(ev0).length ? calLast(ev0) : ev0.date) >= new Date().toISOString().slice(0, 10)) return jsonResponse({ past: false, attendees: [] }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
        const out = [];
        for (const r of (ev0.rsvps || []).filter((x) => x.status === "going")) {
          if (String(r.id).startsWith("g:")) { out.push({ first: pubName(r.name) }); continue; } // no profile: a first name only
          const u = await readUser(env, r.id);
          out.push({ first: pubName(u ? u.name : r.name, u && u.username), p: await pubId(env, r.id) }); // members are listed by USERNAME
        }
        out.sort((a, b) => a.first.localeCompare(b.first));
        return jsonResponse({ past: true, attendees: out }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
      }
      // MEMBERS ONLY: the "to be scheduled" events of the clubs this member is in (no date yet — they show interest instead of RSVPing).
      if (calMatch[1] === "tbd" && !calMatch[2] && M === "GET") {
        const who = await ideaWho();
        if (!who || !who.id.startsWith("m:")) return jsonResponse({ events: [] }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
        const uid = who.id.slice(2), mineClubs = [];
        for (const c of roster) if ((await readClubMemberIds(env, c.id)).includes(uid)) mineClubs.push(c.id);
        const events = (await readClubCal(env)).filter((e) => e.tbd && calClubs(e).some((c) => mineClubs.includes(c)))
          .map((e) => ({ id: e.id, clubTitle: calClubs(e).map(clubTitle).filter(Boolean).join(" × "), title: e.title, time: e.time || "", place: e.placePrivate ? "" : (e.place || ""), desc: e.desc || "", interested: (e.interest || []).length, mine: (e.interest || []).some((i) => i.id === uid) }));
        return jsonResponse({ events }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
      }
      if (calMatch[1]) {
        const signedIn = await ideaWho();
        const all = await readClubCal(env); if (calEnsureSlugs(all)) ctx.waitUntil(calBackfillSlugs(env));
        const ev = calFind(all, calMatch[1]);
        if (!ev) return jsonResponse({ error: "Event not found" }, 404, corsHeaders);
        // Invite-only events: signing up needs the secret invite link (people already on the list, and the main admin, are fine)
        const linkCode = await calInviteCode(env, ev), linkOk = sameSig(url.searchParams.get("invite") || "", linkCode); // opened with the secret link
        const invOk = !ev.inviteOnly || (signedIn && signedIn.id === "admin") || linkOk || !!(signedIn && (ev.rsvps || []).some((r) => r.id === signedIn.id));
        if (calMatch[2] === "/potluck") { // 🍲 who's bringing what
          const isAdm = (signedIn && signedIn.id === "admin") || !!(await (async () => { const c = (request.headers.get("Cookie") || "").match(/(?:^|;\s*)session=([^;]+)/), raw = c && (await env.SITE_DATA.get(`session:${c[1]}`)); if (!raw) return false; try { const x = JSON.parse(raw); return !(x.expiresAt && Date.now() > x.expiresAt); } catch { return false; } })());
          return potluckApi(request, ev, env, { uid: signedIn && signedIn.id.startsWith("m:") ? signedIn.id.slice(2) : "", admin: isAdm, ok: linkOk, link: isAdm ? `${env.SITE_ORIGIN || "https://4dasistas.ca"}/form/${ev.slug || ev.id}/${linkCode}` : "" }, (o, st = 200) => jsonResponse(o, st, { ...corsHeaders, "Cache-Control": "no-store" }),
            { lastDay: calLast, today: () => bmToronto(), rateOk: () => ideaRateOk(ideaIp), cleanName: sanitizePersonName, clean: cleanCalText, same: sameSig, token: (e, id) => hmacHex(`potluck:${env.ADMIN_PASSWORD || ""}`, `${e}:${id}`) });
        }
        if (calMatch[2] === "/spot") return calSpotApi(request, url, env, ctx, ev, () => ideaRateOk(ideaIp), (o, st = 200) => jsonResponse(o, st, { ...corsHeaders, "Cache-Control": "no-store" }));
        // ?other=1 = "register someone else": handled like a visitor, so it never overwrites the signed-in person's own sign-up. The private /mine link works whoever is signed in.
        const who = url.searchParams.get("other") === "1" || calMatch[2] === "/mine" ? null : signedIn;
        if (calMatch[2] === "/receipt" && M === "POST") { // already signed up and paying by e-Transfer now: members by their login, guests by the private token of their sign-up
          let b = {}; try { b = await request.json(); } catch {}
          if (!ideaRateOk(ideaIp)) return jsonResponse({ error: "Slow down a little — try again in a minute" }, 429, corsHeaders);
          const gid = String(b.g || ""), pid = gid ? (/^g:[\w-]{4,20}$/.test(gid) && sameSig(String(b.t || ""), await calGuestPayTok(env, ev.id, gid)) ? gid : "") : signedIn && signedIn.id.startsWith("m:") ? signedIn.id.slice(2) : "";
          const reg = pid && (ev.rsvps || []).find((x) => x.id === pid); if (!reg) return jsonResponse({ error: "Sign up for the event first" }, 403, corsHeaders);
          if (reg.paid) return jsonResponse({ error: "You're already marked as paid" }, 400, corsHeaders);
          const pic = receiptRead(b.receipt); if (!pic) return jsonResponse({ error: "That picture couldn't be read. Please try another screenshot (JPG or PNG)." }, 400, corsHeaders);
          if (reg.status === "unpaid" && calEtOff(env, ev, Number(reg.due))) return jsonResponse({ error: CARD_ONLY_MSG }, 400, corsHeaders);
          const held = reg.status === "unpaid", st = held ? await calSpotStatus(env, ev, pid) : "";
          const rid = await receiptSave(env, ev.id, pid, pic), done = await calMutate(env, ev.id, (e) => { const x = (e.rsvps || []).find((q) => q.id === pid); if (x && !x.paid) { if (x.status === "unpaid") x.status = st || "going"; x.claimedPaid = Date.now(); x.receipt = rid; x.log = [...(Array.isArray(x.log) ? x.log : []), { at: Date.now(), what: "Uploaded an e-Transfer receipt" }].slice(-30); } });
          if (!done) return jsonResponse({ error: "That didn't save. Please try again." }, 503, corsHeaders);
          if (held) { await calHoldDone(env, ctx, done, { ...reg, status: st }, { receiptId: rid }); return jsonResponse({ ok: true, eventStatus: st }, 200, corsHeaders); }
          sendAdminEmail(env, ctx, `Receipt: ${reg.name || "Someone"} → ${ev.title}`, emailShell(env, { emoji: "🧾", title: "e-Transfer receipt uploaded", preheader: `${reg.name} → ${ev.title}`, body: `<p style="margin:0 0 10px"><strong>${escapeHtml(reg.name || "Someone")}</strong> uploaded their e-Transfer receipt for <strong>${escapeHtml(ev.title)}</strong>. It's attached. Check your bank, then mark them paid.</p>`, footer: "Admin → 4DS Calendar → the event → attendees." }), receiptFiles(env, rid, reg.name));
          return jsonResponse({ ok: true }, 200, corsHeaders);
        }
        if (calMatch[2] === "/claim" && M === "POST") { // someone who signed up without an account puts that sign-up on their 4DS profile (they prove it's theirs with the private token they were given)
          const uid = signedIn && signedIn.id.startsWith("m:") ? signedIn.id.slice(2) : ""; if (!uid) return jsonResponse({ error: "Please log in first" }, 401, corsHeaders);
          let b = {}; try { b = await request.json(); } catch {} const gid = String(b.g || "");
          if (!/^g:[\w-]{4,20}$/.test(gid) || !sameSig(String(b.t || ""), await calGuestPayTok(env, ev.id, gid))) return jsonResponse({ error: "That sign-up couldn't be matched to you" }, 403, corsHeaders);
          const mineG = (ev.rsvps || []).find((x) => x.id === gid), u = await readUser(env, uid); if (!u) return jsonResponse({ error: "Please log in first" }, 401, corsHeaders);
          if (!mineG) return (ev.rsvps || []).some((x) => x.was === gid && x.id === uid) ? jsonResponse({ ok: true }, 200, corsHeaders) : jsonResponse({ error: "We couldn't find that sign-up. It may have been cancelled." }, 404, corsHeaders);
          if ((ev.rsvps || []).some((x) => x.id === uid)) return jsonResponse({ error: "Your profile was already signed up for this event, so both sign-ups were kept.", already: true }, 409, corsHeaders);
          const done = await calMutate(env, ev.id, (e) => { const r = (e.rsvps || []).find((x) => x.id === gid); if (!r) return; r.id = uid; r.was = gid; r.name = u.name; delete r.guest; r.log = [...(Array.isArray(r.log) ? r.log : []), { at: Date.now(), what: "Added to their 4DS profile" }].slice(-30); }, (e) => (e.rsvps || []).some((x) => x.id === uid));
          if (!done) return jsonResponse({ error: "That didn't save. Please try again." }, 503, corsHeaders);
          const f = await readForm(env, ev.id); if (f[gid]) { const { guest, contact, ...rest } = f[gid]; { const ph = sanitizePhone(contact); if (ph && !u.phone) { u.phone = ph; await writeUser(env, u); } } if (!f[uid]) f[uid] = { ...rest, name: u.name }; delete f[gid]; await writeForm(env, ev.id, f); }
          await calMovePicks(env, ev.id, gid, uid); await receiptMove(env, gid, uid, ev.id).catch(() => {}); try { if (await spotsEnsure(env)) await env.DB.prepare("UPDATE OR REPLACE cal_spots SET pid = ? WHERE event_id = ? AND pid = ?").bind(uid, ev.id, gid).run(); } catch {}
          return jsonResponse({ ok: true }, 200, corsHeaders);
        }
        if (!invOk && M === "POST" && (calMatch[2] === "/form" || calMatch[2] === "/rsvp")) return jsonResponse({ error: "This event is invite only — ask the organizers for your invite link." }, 403, corsHeaders);
        if (!who || !(who.id.startsWith("m:") || (who.id === "admin" && M === "GET" && !calMatch[2]))) { // (the main admin without a member login fills forms like anyone else)
          // A PUBLICIZED event (publicForm): anyone can open its form straight away and submit it with just a name — no account needed.
          if (!calMatch[2] && M === "GET") return jsonResponse(calHidePlace(ev, { id: ev.id, slug: ev.slug, ...(potluckOn(ev) ? { potluck: true } : {}), cardPay: calCardOn(env, ev), inviteOnly: !!ev.inviteOnly, endDate: ev.endDate || "", altDates: calOpts(ev).slice(1), inviteOk: invOk, ...(linkOk ? { linkOk: true } : {}), signup: ev.signup || "", contactUrl: ev.contactUrl || "", spotsAlert: ev.spotsAlert || null, clubTitle: calClubs(ev).map(clubTitle).filter(Boolean).join(" × "), title: ev.title, date: ev.date, time: ev.time || "", place: ev.place || "", mapUrl: ev.mapUrl || "", desc: ev.desc || "", blocks: ev.blocks || [], theme: ev.theme || null, hosts: ev.hosts || [], clubIds: calClubs(ev), publicForm: !!ev.form, form: await calFormWithLeft(env, ev), priceText: ev.priceText || "", signup: ev.signup || "", guest: true, ...calPublicCap(ev), ...calRsvpOut(ev) }, false), 200, corsHeaders);
          if (ev.form && calMatch[2] === "/mine" && (M === "GET" || M === "POST")) { // a guest (no account) looks at their own answers and changes them, via the private link in their confirmation email
            let rb = {}; if (M === "POST") { try { rb = await request.json(); } catch { rb = {}; } }
            const gid = String((M === "GET" ? url.searchParams.get("g") : rb.g) || ""), tok = String((M === "GET" ? url.searchParams.get("t") : rb.t) || "");
            if (!/^g:[\w-]{4,20}$/.test(gid) || !sameSig(tok, await calGuestPayTok(env, ev.id, gid))) return jsonResponse({ error: "This link isn't valid — use the link from your confirmation email." }, 403, corsHeaders);
            let gmap = {}; try { gmap = (await readForm(env, ev.id)) || {}; } catch {}
            const ge = gmap[gid], gr = (ev.rsvps || []).find((x) => x.id === gid);
            if (!gr && (ev.rsvps || []).some((x) => x.was === gid)) return jsonResponse({ error: "This registration is on your 4DS profile now. Log in to see or change it." }, 404, corsHeaders);
            if (gr && gr.status === "unpaid") return jsonResponse({ error: "This sign-up isn't finished: the payment didn't go through yet.", unpaid: true }, 409, corsHeaders);
            if (!ge || !gr) return jsonResponse({ error: "We couldn't find your registration — it may have been cancelled. Please sign up again." }, 404, corsHeaders);
            if (M === "GET") return jsonResponse({ ok: true, name: ge.name, status: gr.status, ...(gr.status === "waitlist" ? { spot: { g: gid, t: await calSpotTok(env, ev.id, gid), open: calHolding(gr) || calRoom(ev) - calPaying(ev) > 0 } } : {}), addons: ge.addons || [], answers: ge.answers || {}, form: await calFormWithLeft(env, ev, ge), event: { title: ev.title, date: ev.date, endDate: ev.endDate || "", altDates: calOpts(ev).slice(1), time: ev.time || "" }, past: calLast(ev) < new Date().toISOString().slice(0, 10), pay: ev.form.payment && gr.status === "going" && !gr.paid && !gr.volunteer && (ge.total > 0 || ge.total == null) ? { receipt: !!gr.receipt, total: ge.total ?? null, card: calCardOn(env, ev) && ge.total >= 0.5 } : null }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
            if (!ideaRateOk(ideaIp)) return jsonResponse({ error: "Slow down a little — try again in a minute" }, 429, corsHeaders);
            if (calLast(ev) < new Date().toISOString().slice(0, 10)) return jsonResponse({ error: "This event has already happened" }, 400, corsHeaders);
            if (rb.action === "cancel") {
              await calNoteCancel(env, ctx, ev, gid, gr); await calDropRsvp(env, ev.id, gid); ctx.waitUntil(calAfterRemoval(env, ctx, ev.id, gid, calHadSpot(gr)));
              return jsonResponse({ ok: true, cancelled: true }, 200, corsHeaders);
            }
            const gchk = checkCalAnswers(ev.form, rb.answers); if (gchk.error) return jsonResponse({ error: gchk.error }, 400, corsHeaders);
            { const ce = (await calCapsPre(env, ev, gid, gchk.answers)) || (await calClaimPicks(env, ev, gid, gchk.answers)); if (ce) return jsonResponse({ error: ce }, 409, corsHeaders); }
            const gTot = calPriced(ev.form) ? calAddonSelection(ev.form, ge.addons, gchk.answers, calBaseOf(ev.form, ge)).total : null;
            if (gTot != null && gr.paid && gTot !== calAddonSelection(ev.form, ge.addons, ge.answers, calBaseOf(ev.form, ge)).total) return jsonResponse({ error: "You've already paid, and this change would alter your total. Please message the organizer to change your activities." }, 400, corsHeaders);
            await calFormPut(env, ev.id, gid, { ...ge, answers: gchk.answers, ...(gTot != null ? { total: gTot } : {}), at: ge.at || Date.now(), editedAt: Date.now() });
            await calSetPick(env, ev, gid, gchk.answers);
            { const vv = (v) => Array.isArray(v) ? v.join(", ") : (v && typeof v === "object" ? String(v.address || "") : (/^data:image\//.test(String(v)) ? "(signed)" : String(v)));
              const rows = ((ev.form && ev.form.fields) || []).filter((f) => f.type !== "agree" && gchk.answers[f.id] !== undefined).map((f) => emailRow(escapeHtml(calPlain(f.label)), `${ge.answers && JSON.stringify(ge.answers[f.id]) !== JSON.stringify(gchk.answers[f.id]) ? "✏️ " : ""}${escapeHtml(vv(gchk.answers[f.id]))}`)).join("");
              sendAdminEmail(env, ctx, `Answers changed: ${ev.title} — ${ge.name}`, emailShell(env, { emoji: "✏️", title: "A registration was changed", preheader: `${ge.name} · ${ev.title}`, body: `<p style="margin:0 0 10px"><strong>${escapeHtml(ge.name)}</strong> changed their answers for <strong>${escapeHtml(ev.title)}</strong> (${escapeHtml(ev.date)}). ✏️ marks what changed.</p>${emailTable(rows)}`, footer: "Open Admin → Event attendees to see everyone." })); }
            return jsonResponse({ ok: true, answers: gchk.answers }, 200, corsHeaders);
          }
          if (ev.form) { // ANY event with a form can be filled in without an account
            if (calMatch[2] === "/form" && M === "POST") {
              if (!ideaRateOk(ideaIp)) return jsonResponse({ error: "Slow down a little — try again in a minute" }, 429, corsHeaders);
              let fb; try { fb = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
              if (calClosed(ev)) return jsonResponse({ error: "Sign-ups for this event are closed" }, 400, corsHeaders);
              if (calLast(ev) < new Date().toISOString().slice(0, 10)) return jsonResponse({ error: "This event has already happened" }, 400, corsHeaders);
              if (fb && fb.pin !== undefined) {
                // Base member details came with the form: create the account (and sign them in), then record the sign-up as theirs.
                const chk0 = checkCalAnswers(ev.form, fb.answers);
                if (chk0.error) return jsonResponse({ error: chk0.error }, 400, corsHeaders);
                { const ce = await calCapsPre(env, ev, "", chk0.answers); if (ce) return jsonResponse({ error: ce }, 409, corsHeaders); }
                const hold0 = calHold(ev, fb, env, chk0.answers);
                const rc0 = calReceiptIn(ev, fb, env, chk0.answers); if (rc0.error) return jsonResponse(rc0, 400, corsHeaders);
                if (!okEmail(fb.email)) return jsonResponse({ error: "Please add your email so we can send your confirmation" }, 400, corsHeaders);
                if (!sanitizePhone(fb.phone)) return jsonResponse({ error: PHONE_MSG }, 400, corsHeaders);
                const tmpPid = `t:${crypto.randomUUID().slice(0, 10)}`;
                { const ce = await calClaimPicks(env, ev, tmpPid, chk0.answers); if (ce) return jsonResponse({ error: ce }, 409, corsHeaders); }
                const made = await createMemberFromForm(env, ctx, ideaIp, fb);
                if (made.error) { await calClaimPicks(env, ev, tmpPid, {}); return jsonResponse({ error: made.error }, made.status, corsHeaders); }
                await calMovePicks(env, ev.id, tmpPid, made.user.id);
                if (rc0.r) fb.receiptId = await receiptSave(env, ev.id, made.user.id, rc0.r);
                { const sel = calAddonSelection(ev.form, fb.addons, chk0.answers); await calFormPut(env, ev.id, made.user.id, { ...calBaseNow(ev), ...(hold0 ? { hold: Date.now() } : {}), name: made.user.name, email: made.user.email || "", answers: chk0.answers, at: Date.now(), ...(sel.ids.length ? { addons: sel.ids } : {}), ...(sel.total != null ? { total: sel.total } : {}) }); }
                const st0 = hold0 ? "unpaid" : await calSpotStatus(env, ev, made.user.id);
                { const c0 = await calAddRsvp(env, ev.id, { id: made.user.id, name: made.user.name, email: made.user.email || "", status: st0, ...calPickOf(ev, chk0.answers), due: calAddonSelection(ev.form, fb.addons, chk0.answers).total, at: Date.now(), viaForm: true, ...(fb.receiptId ? { claimedPaid: Date.now(), receipt: fb.receiptId } : {}) }); if (c0) ev.rsvps = c0.rsvps; }
                if (!hold0) notifyAdminOfFormSignup(env, ctx, ev, { name: made.user.name, phone: made.user.phone, contact: made.user.email || "", newAccount: true }, chk0.answers, calAddonSelection(ev.form, fb.addons, chk0.answers), fb);
                if (!hold0) { const sel = calAddonSelection(ev.form, fb.addons, chk0.answers); calConfirmEmail(env, ctx, ev, { answers: chk0.answers, receiptId: fb && fb.receiptId, name: made.user.name, email: made.user.email, status: st0, total: sel.total, addons: sel.labels }); }
                return jsonResponse({ ok: true, created: true, eventStatus: st0, ...(ev.placePrivate && st0 === "going" ? { place: ev.place || "", mapUrl: ev.mapUrl || "" } : {}), token: made.token, ...publicUser(made.user), clubs: [], waitlist: [] }, 201, corsHeaders);
              }
              const nm = sanitizePersonName(fb && fb.name);
              if (nm.length < 2) return jsonResponse({ error: "Please type your name" }, 400, corsHeaders);
              const contact = String((fb && fb.contact) || "").replace(/[\x00-\x1f\x7f<>]/g, " ").trim().slice(0, 80);
              const gEmail = okEmail(fb && fb.email); if (!gEmail) return jsonResponse({ error: "Please add your email so we can send your confirmation" }, 400, corsHeaders);
              if (!sanitizePhone(contact)) return jsonResponse({ error: PHONE_MSG }, 400, corsHeaders);
              const chk = checkCalAnswers(ev.form, fb && fb.answers);
              if (chk.error) return jsonResponse({ error: chk.error }, 400, corsHeaders);
              let map = {}; try { map = (await readForm(env, ev.id)) || {}; } catch {}
              if (Object.keys(map).length >= 1500) return jsonResponse({ error: "This form is full" }, 400, corsHeaders);
              const rc = calReceiptIn(ev, fb, env, chk.answers); if (rc.error) return jsonResponse(rc, 400, corsHeaders);
              const sameP = (r) => r.guest && map[r.id] && String(map[r.id].name || "").toLowerCase() === nm.toLowerCase() && String(map[r.id].email || "").toLowerCase() === gEmail.toLowerCase();
              const hold = calHold(ev, fb, env, chk.answers), prior = (ev.rsvps || []).find((r) => (r.status === "unpaid" || (r.status === "waitlist" && !calHolding(r) && calRoom(ev) - calPaying(ev) > 0)) && sameP(r)); // on the waitlist and a spot is open: this takes it · tried before but never paid: same sign-up, new try
              { const ce = await calCapsPre(env, ev, prior ? prior.id : "", chk.answers); if (ce) return jsonResponse({ error: ce }, 409, corsHeaders); }
              const gid = prior ? prior.id : `g:${crypto.randomUUID().slice(0, 10)}`;
              { const ce = await calClaimPicks(env, ev, gid, chk.answers); if (ce) return jsonResponse({ error: ce }, 409, corsHeaders); }
              if (!prior && (ev.rsvps || []).some((r) => r.status === "waitlist" && sameP(r))) return jsonResponse({ error: "You're already on the waitlist for this event. We'll email you each time a spot opens." }, 409, corsHeaders);
              if ((ev.rsvps || []).some((r) => r.status !== "unpaid" && !(prior && r.id === prior.id) && sameP(r))) return jsonResponse({ error: "You're already registered for this event — use the link in your confirmation email to change or cancel it." }, 409, corsHeaders);
              if (rc.r) { try { fb.receiptId = await receiptSave(env, ev.id, gid, rc.r); } catch (e) { console.error("receipt", String(e)); await calClaimPicks(env, ev, gid, {}); return jsonResponse({ error: "Your screenshot didn't save. Please try again." }, 503, corsHeaders); } }
              { const sel = calAddonSelection(ev.form, fb && fb.addons, chk.answers); await calFormPut(env, ev.id, gid, { ...calBaseNow(ev), ...(hold ? { hold: Date.now() } : {}), name: nm, contact, email: gEmail, answers: chk.answers, at: Date.now(), guest: true, ...(sel.ids.length ? { addons: sel.ids } : {}), ...(sel.total != null ? { total: sel.total } : {}) }); }
              const stG = hold ? "unpaid" : await calSpotStatus(env, ev, gid);
              await calAddRsvp(env, ev.id, { id: gid, name: nm, email: gEmail, status: stG, ...(prior && hold && (prior.wl || prior.status === "waitlist") ? { wl: prior.wl || prior.at || Date.now() } : {}), ...calPickOf(ev, chk.answers), due: calAddonSelection(ev.form, fb && fb.addons, chk.answers).total, at: Date.now(), guest: true, viaForm: true, ...(fb.receiptId ? { claimedPaid: Date.now(), receipt: fb.receiptId } : {}) }); // shows in the attendee list too
              if (!hold) notifyAdminOfFormSignup(env, ctx, ev, { name: nm, contact: contact + (gEmail ? " · " + gEmail : "") }, chk.answers, calAddonSelection(ev.form, fb && fb.addons, chk.answers), fb);
              if (!hold) { const sel = calAddonSelection(ev.form, fb && fb.addons, chk.answers); calConfirmEmail(env, ctx, ev, { gid, answers: chk.answers, receiptId: fb && fb.receiptId, name: nm, email: gEmail, status: stG, total: sel.total, addons: sel.labels }); }
              return jsonResponse({ ok: true, regId: gid, regTok: await calGuestPayTok(env, ev.id, gid), eventStatus: stG, ...(ev.form.payment && (stG === "going" || hold) ? { payId: gid, payTok: await calGuestPayTok(env, ev.id, gid) } : {}), ...(ev.placePrivate && stG === "going" ? { place: ev.place || "", mapUrl: ev.mapUrl || "" } : {}) }, 200, corsHeaders);
            }
            if (calMatch[2] === "/checkout" && M === "POST") { // a guest (no account) paying right after signing up
              if (!stripeOn(env)) return jsonResponse({ error: "Card payments aren't switched on yet" }, 503, corsHeaders);
              let pb; try { pb = await request.json(); } catch { pb = {}; }
              const gid = String((pb && pb.payId) || ""); if (!/^g:[\w-]{4,20}$/.test(gid) || !sameSig(String(pb.payTok || ""), await calGuestPayTok(env, ev.id, gid))) return jsonResponse({ error: "Sign up for the event first" }, 403, corsHeaders);
              const r = (ev.rsvps || []).find((x) => x.id === gid); if (!r) return jsonResponse({ error: "Sign up for the event first" }, 403, corsHeaders);
              if (pb.session) { const ok = r.paid || (await calSessionPaid(env, ctx, ev.id, gid, pb.session)); return jsonResponse({ ok: true, paid: !!ok, ...(ok && ev.placePrivate ? { place: ev.place || "", mapUrl: ev.mapUrl || "" } : {}) }, 200, corsHeaders); }
              if (r.paid) return jsonResponse({ error: "You're already marked as paid" }, 400, corsHeaders);
              if (!calCardOn(env, ev)) return jsonResponse({ error: ET_ONLY_MSG }, 400, corsHeaders);
              const total = Number((((await readForm(env, ev.id))[gid]) || {}).total);
              if (!Number.isFinite(total) || total < 0.5 || total > 5000) return jsonResponse({ error: "There's no card amount for this event — use the payment details above" }, 400, corsHeaders);
              const cs = await calStripeSession(env, ev, gid, r.name || "Guest", total);
              if (!cs) return jsonResponse({ error: "Couldn't open the card form — please try again" }, 502, corsHeaders);
              return jsonResponse({ ok: true, clientSecret: cs, pk: env.STRIPE_PUBLISHABLE_KEY || "" }, 200, corsHeaders);
            }
          }
          return jsonResponse({ error: "Log in or sign up to see event details and RSVP" }, 401, corsHeaders);
        }
        const uid = who.id.startsWith("m:") ? who.id.slice(2) : "";
        let inClub = false;
        if (uid) for (const cid of calClubs(ev)) if ((await readClubMemberIds(env, cid)).includes(uid)) { inClub = true; break; }
        const mine0 = (ev.rsvps || []).find((r) => r.id === uid), mine = mine0 && mine0.status !== "unpaid" ? mine0 : undefined; // held (not paid yet) = not signed up
        if (!calMatch[2] && M === "GET") {
          return jsonResponse(calHidePlace(ev, { id: ev.id, slug: ev.slug, ...(potluckOn(ev) ? { potluck: true } : {}), inviteOnly: !!ev.inviteOnly, endDate: ev.endDate || "", altDates: calOpts(ev).slice(1), inviteOk: invOk, ...(linkOk ? { linkOk: true } : {}), signup: ev.signup || "", contactUrl: ev.contactUrl || "", spotsAlert: ev.spotsAlert || null, clubId: ev.clubId, clubIds: calClubs(ev), clubTitle: calClubs(ev).map(clubTitle).filter(Boolean).join(" × "), title: ev.title, date: ev.date, time: ev.time || "", place: ev.place || "", mapUrl: ev.mapUrl || "", desc: ev.desc || "", blocks: ev.blocks || [], theme: ev.theme || null, hosts: ev.hosts || [], signup: ev.signup || "", ...calRsvpOut(ev),
            going: calPublicCap(ev).countHidden ? null : calGoingN(ev), mine: mine ? mine.status : null, myPick: (mine && mine.pick) || "", inClub,
            holdPay: !!(mine0 && !mine), publicForm: !!ev.form, form: await calFormWithLeft(env, ev, mine && ev.form && uid ? (await readForm(env, ev.id))[uid] : null), priceText: ev.priceText || "", ...calPublicCap(ev), waitPos: mine && mine.status === "waitlist" ? calWaitPos(ev, uid) : 0, ...(mine && mine.status === "waitlist" ? { spot: { g: uid, t: await calSpotTok(env, ev.id, uid), open: calHolding(mine) || calRoom(ev) - calPaying(ev) > 0 } } : {}), claimedPaid: !!(mine && mine.claimedPaid), receipt: !!(mine && mine.receipt), paid: !!(mine && mine.paid), volunteer: !!(mine && mine.volunteer), cardPay: calCardOn(env, ev), myAddons: ev.form && uid ? (((await readForm(env, ev.id))[uid] || {}).addons || []) : [], myAnswers: ev.form && uid ? (((await readForm(env, ev.id))[uid] || {}).answers || null) : null }, who.id === "admin" || !!(mine && mine.status === "going")), 200, corsHeaders);
        }
        if (calMatch[2] === "/form" && M === "POST") {
          if (!uid) return jsonResponse({ error: "Sign in as a member to fill the form" }, 403, corsHeaders);
          if (!ev.form) return jsonResponse({ error: "This event has no form" }, 404, corsHeaders);
          if (!ideaRateOk(ideaIp)) return jsonResponse({ error: "Slow down a little — try again in a minute" }, 429, corsHeaders);
          let fb; try { fb = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
          const meU = await readUser(env, uid);
          const newPhone = meU && !meU.phone ? sanitizePhone(fb && fb.phone) : ""; // a missing phone number typed on the form is saved to the profile
          if (!newPhone && !(meU && meU.phone)) return jsonResponse({ error: PHONE_MSG, needPhone: true }, 400, corsHeaders);
          const chk = checkCalAnswers(ev.form, calMeFill(ev.form, fb && fb.answers, { name: who.name, email: okEmail(fb && fb.email) || okEmail(meU && meU.email), phone: newPhone || (meU && meU.phone) }));
          if (chk.error) return jsonResponse({ error: chk.error }, 400, corsHeaders);
          { const ce = await calCapsPre(env, ev, uid, chk.answers); if (ce) return jsonResponse({ error: ce }, 409, corsHeaders); }
          let map = {}; try { map = (await readForm(env, ev.id)) || {}; } catch {}
          const wasIn = (ev.rsvps || []).find((r) => r.id === uid && r.status !== "unpaid"), hold = !wasIn && calHold(ev, fb, env, chk.answers), base = wasIn && map[uid] ? calBaseOf(ev.form, map[uid]) : calPayNow(ev.form.payment);
          if (!wasIn && calClosed(ev)) return jsonResponse({ error: "Sign-ups for this event are closed" }, 400, corsHeaders);
          if (!wasIn && calLast(ev) < new Date().toISOString().slice(0, 10)) return jsonResponse({ error: "This event has already happened" }, 400, corsHeaders);
          const rc = wasIn ? { r: null } : calReceiptIn(ev, fb, env, chk.answers); if (rc.error) return jsonResponse(rc, 400, corsHeaders);
          if (wasIn && wasIn.paid && calPriced(ev.form) && map[uid] && calAddonSelection(ev.form, fb && fb.addons, chk.answers, base).total !== calAddonSelection(ev.form, map[uid].addons, map[uid].answers, base).total) return jsonResponse({ error: "You've already paid, and this change would alter your total. Please message the organizer to change your activities." }, 400, corsHeaders);
          let mEmail = okEmail(fb && fb.email); // the confirmation goes here; saved on the member's profile for next time
          if (meU) { const emailNew = mEmail && meU.email !== mEmail; if (emailNew) meU.email = mEmail; else if (!mEmail) mEmail = okEmail(meU.email); if (newPhone) meU.phone = newPhone; if (emailNew || newPhone) await writeUser(env, meU); }
          if (!wasIn && !mEmail) return jsonResponse({ error: "Please add your email so we can send your confirmation" }, 400, corsHeaders);
          { const ce = await calClaimPicks(env, ev, uid, chk.answers); if (ce) return jsonResponse({ error: ce }, 409, corsHeaders); }
          if (rc.r) { try { fb.receiptId = await receiptSave(env, ev.id, uid, rc.r); } catch (e) { console.error("receipt", String(e)); await calClaimPicks(env, ev, uid, {}); return jsonResponse({ error: "Your screenshot didn't save. Please try again." }, 503, corsHeaders); } }
          { const sel = calAddonSelection(ev.form, fb && fb.addons, chk.answers, base); map = await calFormPut(env, ev.id, uid, { ...(ev.form.payment ? { base } : {}), ...(hold ? { hold: Date.now() } : {}), name: who.name, ...(mEmail ? { email: mEmail } : {}), answers: chk.answers, at: Date.now(), ...(sel.ids.length ? { addons: sel.ids } : {}), ...(sel.total != null ? { total: sel.total } : {}) }); }
          // Submitting the form IS the RSVP: club members are going at once, people from other clubs wait for approval.
          let status = wasIn ? wasIn.status : null;
          if (wasIn) await calSetPick(env, ev, uid, chk.answers);
          if (wasIn) { const rowsM = ((ev.form && ev.form.fields) || []).filter((f) => f.type !== "agree" && chk.answers[f.id] !== undefined).map((f) => { const vv = (v) => Array.isArray(v) ? v.join(", ") : (v && typeof v === "object" ? String(v.address || "") : (/^data:image\//.test(String(v)) ? "(signed)" : String(v))); return emailRow(escapeHtml(calPlain(f.label)), escapeHtml(vv(chk.answers[f.id]))); }).join(""); sendAdminEmail(env, ctx, `Answers changed: ${ev.title} — ${who.name}`, emailShell(env, { emoji: "✏️", title: "A registration was changed", preheader: `${who.name} · ${ev.title}`, body: `<p style="margin:0 0 10px"><strong>${escapeHtml(who.name)}</strong> updated their answers for <strong>${escapeHtml(ev.title)}</strong> (${escapeHtml(ev.date)}).</p>${emailTable(rowsM)}`, footer: "Open Admin → Event attendees to see everyone." })); }
          if (!wasIn) {
            status = hold ? "unpaid" : await calSpotStatus(env, ev, uid); // a form sign-up is open to everyone: filling it in IS the RSVP (past the limit = waitlist)
            { const c1 = await calAddRsvp(env, ev.id, { id: uid, name: who.name, ...(mEmail ? { email: mEmail } : {}), status, ...calPickOf(ev, chk.answers), due: calAddonSelection(ev.form, fb && fb.addons, chk.answers, base).total, at: Date.now(), viaForm: true, ...(fb.receiptId ? { claimedPaid: Date.now(), receipt: fb.receiptId } : {}) }); if (c1) ev.rsvps = c1.rsvps; }
            if (!hold) notifyAdminOfFormSignup(env, ctx, ev, { name: who.name, contact: mEmail || "", newAccount: false }, chk.answers, calAddonSelection(ev.form, fb && fb.addons, chk.answers), fb);
            if (!hold) { const sel = calAddonSelection(ev.form, fb && fb.addons, chk.answers); calConfirmEmail(env, ctx, ev, { answers: chk.answers, receiptId: fb && fb.receiptId, name: who.name, email: mEmail, status, total: sel.total, addons: sel.labels }); }
          }
          return jsonResponse({ ok: true, answers: chk.answers, addons: (map[uid] || {}).addons || [], total: (map[uid] || {}).total ?? null, mine: hold ? null : status, needPay: !!hold, waitPos: status === "waitlist" ? calWaitPos(ev, uid) : 0, going: (ev.rsvps || []).filter((r) => r.status === "going").length, claimedPaid: !!(fb && fb.receiptId) || !!(wasIn && wasIn.claimedPaid), receipt: !!(fb && fb.receiptId) || !!(wasIn && wasIn.receipt) }, 200, corsHeaders);
        }
        if (calMatch[2] === "/checkout" && M === "POST") { // pay by card (Apple Pay / Google Pay too) on Stripe's page; the webhook then ticks "Paid"
          if (!stripeOn(env)) return jsonResponse({ error: "Card payments aren't switched on yet" }, 503, corsHeaders);
          if (!uid || !mine0 || !["going", "unpaid"].includes(mine0.status)) return jsonResponse({ error: "Sign up for the event first" }, 403, corsHeaders);
          { let pb = {}; try { pb = await request.json(); } catch {} if (pb && pb.session) return jsonResponse({ ok: true, paid: !!(mine0.paid || (await calSessionPaid(env, ctx, ev.id, uid, pb.session))) }, 200, corsHeaders); }
          if (mine0.paid) return jsonResponse({ error: "You're already marked as paid" }, 400, corsHeaders);
          if (!ev.form || !ev.form.payment) return jsonResponse({ error: "This event has no payment" }, 400, corsHeaders);
          if (!calCardOn(env, ev)) return jsonResponse({ error: ET_ONLY_MSG }, 400, corsHeaders);
          const total = Number((((await readForm(env, ev.id))[uid]) || {}).total);
          if (!Number.isFinite(total) || total < 0.5 || total > 5000) return jsonResponse({ error: "There's no card amount for this event — use the payment details above" }, 400, corsHeaders);
          const origin = env.SITE_ORIGIN || "https://4dasistas.ca", back = `${origin}/?paid=1#/form/${ev.slug || ev.id}`;
          // Embedded checkout: the card form (with Apple Pay / Google Pay) opens right inside the app instead of sending people to a Stripe web page.
          const mk = (uiMode) => new URLSearchParams({ mode: "payment", ui_mode: uiMode, ...(uiMode === "embedded" ? { redirect_on_completion: "never" } : { return_url: back }), client_reference_id: uid, "metadata[ev]": ev.id, "metadata[uid]": uid,
            "line_items[0][quantity]": "1", "line_items[0][price_data][currency]": "cad", "line_items[0][price_data][unit_amount]": String(Math.round(total * 100)), "line_items[0][price_data][product_data][name]": String(ev.title).slice(0, 120), "line_items[1][quantity]": "1", "line_items[1][price_data][currency]": "cad", "line_items[1][price_data][unit_amount]": String(Math.round(calCardFee(total) * 100)), "line_items[1][price_data][product_data][name]": "Card processing fee (Stripe)",
            "payment_intent_data[description]": `${ev.title} — ${who.name}`.slice(0, 250) });
          let sj = {}, sr = null;
          for (const m of ["embedded_page", "embedded"]) {
            sr = await fetch("https://api.stripe.com/v1/checkout/sessions", { method: "POST", headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, "Content-Type": "application/x-www-form-urlencoded" }, body: mk(m) });
            sj = await sr.json().catch(() => ({}));
            if (sr.ok && sj.client_secret) break;
            console.error("Stripe checkout failed", m, sr.status, JSON.stringify(sj).slice(0, 300));
          }
          if (!sr.ok || !sj.client_secret) return jsonResponse({ error: "Couldn't open the card form — please try again or use the payment details above" }, 502, corsHeaders);
          return jsonResponse({ ok: true, clientSecret: sj.client_secret, pk: env.STRIPE_PUBLISHABLE_KEY || "" }, 200, corsHeaders);
        }
        if (calMatch[2] === "/interest" && (M === "POST" || M === "DELETE")) {
          if (!uid || !ev.tbd) return jsonResponse({ error: "Sign in as a member to show interest" }, 403, corsHeaders);
          if (!inClub) return jsonResponse({ error: "This one is for members of the club" }, 403, corsHeaders);
          ev.interest = (ev.interest || []).filter((i) => i.id !== uid);
          if (M === "POST") {
            ev.interest.push({ id: uid, name: who.name, at: Date.now() });
          }
          await writeClubCal(env, all);
          return jsonResponse({ ok: true, mine: M === "POST", interested: ev.interest.length }, 200, corsHeaders);
        }
        if (calMatch[2] === "/rsvp" && (M === "POST" || M === "DELETE")) {
          if (!uid) return jsonResponse({ error: "Sign in as a member to RSVP" }, 403, corsHeaders);
          if (!ideaRateOk(ideaIp)) return jsonResponse({ error: "Slow down a little — try again in a minute" }, 429, corsHeaders);
          if (M === "POST" && calClosed(ev) && !(ev.rsvps || []).some((r) => r.id === uid)) return jsonResponse({ error: "RSVPs for this event are closed" }, 400, corsHeaders);
          if (M === "POST" && calLast(ev) < new Date().toISOString().slice(0, 10)) return jsonResponse({ error: "This event has already happened" }, 400, corsHeaders);
          if (M === "POST" && !(ev.rsvps || []).some((r) => r.id === uid && r.status !== "unpaid")) { // one-tap RSVP: the phone number comes from their profile, or they add it now
            const pu = await readUser(env, uid);
            if (pu && !pu.phone) { let rb = {}; try { rb = await request.json(); } catch {} const ph = sanitizePhone(rb && rb.phone); if (!ph) return jsonResponse({ error: PHONE_MSG, needPhone: true }, 400, corsHeaders); pu.phone = ph; await writeUser(env, pu); }
          }
          let status = null;
          if (M === "DELETE") { const prevR = (ev.rsvps || []).find((r) => r.id === uid); ctx.waitUntil(calNoteCancel(env, ctx, ev, uid, prevR)); const c2 = await calDropRsvp(env, ev.id, uid); ev.rsvps = c2 ? c2.rsvps : (ev.rsvps || []).filter((r) => r.id !== uid); ctx.waitUntil(calAfterRemoval(env, ctx, ev.id, uid, calHadSpot(prevR))); }
          else {
            status = inClub ? await calSpotStatus(env, ev, uid) : "pending";
            const c3 = await calAddRsvp(env, ev.id, { id: uid, name: who.name, status, at: Date.now() }); ev.rsvps = c3 ? c3.rsvps : (ev.rsvps || []).filter((r) => r.id !== uid).concat([{ id: uid, name: who.name, status, at: Date.now() }]);
          }
          if (M === "POST" && !mine) { const mu = await readUser(env, uid).catch(() => null); cohostNotify(env, ctx, ev, { name: who.name, contact: okEmail(mu && mu.email) || (mu && mu.phone) || "", answers: {}, ask: status === "pending" }, cohostKit()); }
          if (status === "pending" && !mine) {
            const origin = env.SITE_ORIGIN || "https://4dasistas.ca";
            const html = emailShell(env, { emoji: "🎟️", title: "RSVP request", preheader: `${who.name} → ${ev.title}`,
              body: `<p style="margin:0 0 6px"><strong>${escapeHtml(who.name)}</strong> (not in ${escapeHtml(calClubs(ev).map(clubTitle).join(" × "))}) asked to RSVP to</p><p style="margin:0 0 14px"><strong>${escapeHtml(ev.title)}</strong> · ${escapeHtml(ev.date)}</p>${emailBtn(`${origin}/#/clubs/calendar`, "Review the request →")}`,
              footer: "Accept or decline from the event's attendee list on the Club calendar." });
            sendAdminEmail(env, ctx, `RSVP request: ${who.name} → ${ev.title}`, html);
          }
          return jsonResponse({ ok: true, mine: status, waitPos: status === "waitlist" ? calWaitPos(ev, uid) : 0, going: calPublicCap(ev).countHidden ? null : calGoingN(ev) }, 200, corsHeaders);
        }
      }
    }

    if (ideasListMatch && request.method === "GET") {
      const clubId = await ideaClub(ideasListMatch);
      if (!clubId) return jsonResponse({ error: "Unknown club" }, 404, corsHeaders);
      return jsonResponse({ ideas: sortedPublicIdeas(await readClubIdeas(env, clubId), await ideaWho()) }, 200, corsHeaders);
    }
    if (ideasListMatch && request.method === "POST") {
      const clubId = await ideaClub(ideasListMatch);
      if (!clubId) return jsonResponse({ error: "Unknown club" }, 404, corsHeaders);
      const who = await ideaWho();
      if (!who) return jsonResponse({ error: "Enter your name first" }, 401, corsHeaders);
      if (!(await canActInClub(who, clubId))) return jsonResponse({ error: NOT_IN_CLUB }, 403, corsHeaders);
      if (!ideaRateOk(ideaIp)) return jsonResponse({ error: "Slow down a little — try again in a minute" }, 429, corsHeaders);
      let body;
      try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const title = String(body.title || "").replace(/[\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim();
      if (title.length < 3 || title.length > 80) return jsonResponse({ error: "The title needs 3–80 characters" }, 400, corsHeaders);
      // The map link is optional; if one is given it must be a real Google Maps link.
      const mapUrl = String(body.mapUrl || "").trim() === "" ? "" : isGoogleMapsUrl(body.mapUrl);
      if (mapUrl === null || mapUrl === undefined || (mapUrl === "" && String(body.mapUrl || "").trim() !== "")) return jsonResponse({ error: "That doesn't look like a Google Maps link. In Google Maps tap Share → Copy link, then paste it here." }, 400, corsHeaders);
      const cuisine = sanitizeCuisine(body.cuisine);
      if (clubId === CUISINE_CLUB_ID && cuisine.length < 2) return jsonResponse({ error: "Please add the cuisine type (e.g. Lebanese, Korean, Dessert)" }, 400, corsHeaders);
      const price = sanitizePrice(body.price);
      const ideas = await readClubIdeas(env, clubId);
      if (ideas.length >= IDEAS_MAX_PER_CLUB) return jsonResponse({ error: "This board is full — vote on an existing option instead" }, 400, corsHeaders);
      if (ideas.filter((i) => ideaPeople(i).by.id === who.id).length >= IDEAS_MAX_PER_PERSON) return jsonResponse({ error: `You already added ${IDEAS_MAX_PER_PERSON} options here — remove one to add another` }, 400, corsHeaders);
      if (ideas.some((i) => i.title.toLowerCase() === title.toLowerCase())) return jsonResponse({ error: "Someone already suggested that — go vote for it!" }, 409, corsHeaders);
      refreshName(ideas, who);
      const clubEmoji = ((await readClubRoster(env)).find((c) => c.id === clubId) || {}).emoji || "";
      ideas.push({ id: crypto.randomUUID(), title, mapUrl, date: "", emoji: sanitizeIdeaEmoji(body.emoji) || pickIdeaEmoji(title, cuisine, clubEmoji), ...(cuisine ? { cuisine } : {}), ...(price ? { price } : {}), by: who, at: Date.now(), votes: [who], adjust: 0 });
      await writeClubIdeas(env, clubId, ideas);
      return jsonResponse({ ideas: sortedPublicIdeas(ideas, who) }, 201, corsHeaders);
    }
    if (ideaVoteMatch && request.method === "POST") {
      const clubId = await ideaClub(ideaVoteMatch);
      if (!clubId) return jsonResponse({ error: "Unknown club" }, 404, corsHeaders);
      const who = await ideaWho();
      if (!who) return jsonResponse({ error: "Enter your name first" }, 401, corsHeaders);
      if (!(await canActInClub(who, clubId))) return jsonResponse({ error: NOT_IN_CLUB }, 403, corsHeaders);
      if (!ideaRateOk(ideaIp)) return jsonResponse({ error: "Slow down a little — try again in a minute" }, 429, corsHeaders);
      const ideaId = decodeURIComponent(ideaVoteMatch[2]);
      const ideas = await readClubIdeas(env, clubId);
      const idea = ideas.find((i) => i.id === ideaId);
      if (!idea) return jsonResponse({ error: "That option was removed" }, 404, corsHeaders);
      if (idea.done) return jsonResponse({ error: "We've already done this one — voting is closed." }, 409, corsHeaders);
      refreshName(ideas, who);
      const voters = ideaPeople(idea).voters;
      idea.votes = voters.some((v) => v.id === who.id) ? voters.filter((v) => v.id !== who.id) : [...voters, who];
      await writeClubIdeas(env, clubId, ideas);
      return jsonResponse({ ideas: sortedPublicIdeas(ideas, who) }, 200, corsHeaders);
    }
    if (ideaOneMatch && request.method === "DELETE") {
      const clubId = await ideaClub(ideaOneMatch);
      if (!clubId) return jsonResponse({ error: "Unknown club" }, 404, corsHeaders);
      const who = await ideaWho();
      if (!who) return jsonResponse({ error: "Enter your name first" }, 401, corsHeaders);
      const ideaId = decodeURIComponent(ideaOneMatch[2]);
      const ideas = await readClubIdeas(env, clubId);
      const idea = ideas.find((i) => i.id === ideaId);
      if (!idea) return jsonResponse({ error: "That option was already removed" }, 404, corsHeaders);
      if (ideaPeople(idea).by.id !== who.id) return jsonResponse({ error: "You can only remove options you added" }, 403, corsHeaders);
      const rest = ideas.filter((i) => i.id !== ideaId);
      await writeClubIdeas(env, clubId, rest);
      return jsonResponse({ ideas: sortedPublicIdeas(rest, who) }, 200, corsHeaders);
    }


    // ---- Signed-in members can browse every profile (names + clubs; never usernames or PINs) ----
    const memberIdFromRequest = async () => {
      const authHeader = request.headers.get("Authorization") || "";
      const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
      if (!token) return null;
      const raw = await env.SITE_DATA.get(`membersession:${token}`);
      if (!raw) return null;
      try { return JSON.parse(raw).userId || null; } catch { return null; }
    };
    // Signed-in people (members, admin, club admins) have no hourly submission limit.
    const isSignedInAnyone = async () => {
      if (await memberIdFromRequest()) return true;
      const ck = request.headers.get("Cookie") || "";
      for (const [name, prefix] of [["session", "session:"], ["leadsession", "leadsession:"]]) {
        const m = ck.match(new RegExp("(?:^|;\\s*)" + name + "=([^;]+)"));
        if (m && (await env.SITE_DATA.get(prefix + m[1]))) return true;
      }
      return false;
    };
    // ---- Public: anyone can suggest an event (link, name, date, city). Stored for the admin + emailed. ----
    // The "Submit an event" form can have extra questions + an intro, edited by the main admin (Admin → The Calendar → Event submission form).
    const readEventFormCfg = async () => { try { const c = JSON.parse((await env.SITE_DATA.get("evsubform")) || "{}") || {}; return { intro: String(c.intro || ""), form: c.form && c.form.fields ? c.form : null }; } catch { return { intro: "", form: null }; } };
    if (path === "/api/event-form-config" && request.method === "GET") return jsonResponse(await readEventFormCfg(), 200, { ...corsHeaders, "Cache-Control": "no-store" });
    // SECURITY: the admin routes between here and the main admin guard further down run BEFORE that guard, so they check the main-admin session themselves.
    if ((path === "/api/admin/event-form-config" || path.startsWith("/api/admin/featured") || path.startsWith("/api/admin/club-leader-emails") || path === "/api/admin/needs" || path === "/api/admin/steps" || path === "/api/admin/step-rounds" || path === "/api/admin/stay-status" || path.startsWith("/api/admin/step-pledges") || path.startsWith("/api/admin/step-participants") || path.startsWith("/api/admin/badminton/")) && !(await isAdminRequest(env, request))) return jsonResponse({ error: "Unauthorized" }, 401, corsHeaders);
    if (path === "/api/admin/event-reminders") { // ⏰ reminder emails waiting for Send / Skip (main admin only)
      if (!(await isAdminRequest(env, request))) return jsonResponse({ error: "Unauthorized" }, 401, corsHeaders);
      return remindersApi(request, env, (o, st = 200) => jsonResponse(o, st, { ...corsHeaders, "Cache-Control": "no-store" }), remKit());
    }
    if (path === "/api/admin/club-leader-emails" && request.method === "GET") return jsonResponse(await readLeaderEmails(env), 200, { ...corsHeaders, "Cache-Control": "no-store" });
    { const lm = path.match(/^\/api\/admin\/club-leader-emails\/([^/]+)\/?$/);
      if (lm && request.method === "PUT") {
        let body; try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
        const raw = Array.isArray(body && body.emails) ? body.emails : String((body && body.emails) || "").split(/[,;\s]+/), out = [];
        for (const e of raw) { const v = String(e || "").trim().toLowerCase(); if (!v) continue; if (!/^[^\s@<>"]{1,64}@[^\s@<>"]{1,200}\.[^\s@<>"]{2,}$/.test(v)) return jsonResponse({ error: `“${String(e).slice(0, 60)}” doesn't look like an email address` }, 400, corsHeaders); if (!out.includes(v)) out.push(v); }
        if (out.length > 5) return jsonResponse({ error: "Up to 5 email addresses per club" }, 400, corsHeaders);
        const id = decodeURIComponent(lm[1]), map = await readLeaderEmails(env);
        if (out.length) map[id] = out; else delete map[id];
        await env.SITE_DATA.put(LEADER_EMAILS_KEY, JSON.stringify(map));
        return jsonResponse({ ok: true, emails: out }, 200, corsHeaders);
      } }
    if (path === "/api/featured" && request.method === "GET") {
      const doc = await readFeat(env), today = featToday();
      return jsonResponse(await featResolve(env, doc, today, true), 200, { ...corsHeaders, "Cache-Control": "public, max-age=60" });
    }
    if (path === "/api/admin/featured" && request.method === "GET") {
      const doc = await readFeat(env), today = featToday();
      return jsonResponse({ pins: doc.pins, current: await featResolve(env, doc, today, true) }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
    }
    if (path === "/api/admin/featured" && request.method === "PUT") {
      let body; try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const doc = await readFeat(env), today = featToday(), pools = await featPools(env, today);
      for (const col of FEAT_COLS) {
        const list = Array.isArray(body && body.pins && body.pins[col]) ? body.pins[col] : [], clean = [];
        for (const p of list.slice(0, featSlots(col))) {
          const id = String((p && p.id) || ""), until = String((p && p.until) || "");
          if (!/^[^\x00-\x1f<>"]{1,120}$/.test(id) || !/^\d{4}-\d{2}-\d{2}$/.test(until) || until < today) continue;
          if (!pools[col].ok.has(id) || clean.some((c) => c.id === id)) continue;
          clean.push({ id, until });
        }
        doc.pins[col] = clean;
      }
      await env.SITE_DATA.put(FEAT_KEY, JSON.stringify({ pins: doc.pins, rot: doc.rot }));
      return jsonResponse({ pins: doc.pins, current: await featResolve(env, doc, today, true) }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
    }
    if (path === "/api/admin/featured/shuffle" && request.method === "POST") { // new random picks right now (keeps the pins)
      const doc = await readFeat(env), today = featToday(); doc.rot.picks = { public: [], hosted: [], biz: [] };
      return jsonResponse({ pins: doc.pins, current: await featResolve(env, doc, today, true) }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
    }
    if (path === "/api/admin/event-form-config" && request.method === "PUT") {
      let body; try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const cfg = { intro: String(body.intro || "").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, " ").trim().slice(0, 500), form: sanitizeCalForm(body.form) };
      await env.SITE_DATA.put("evsubform", JSON.stringify(cfg));
      return jsonResponse({ ok: true, ...cfg }, 200, corsHeaders);
    }
    // ---- 📸 Event photo albums: people who went add their photos after the event; the admin approves them; approved ones show on the event page ----
    const albumMatch = path.match(/^\/api\/album\/([^/]+)\/?$/);
    if (albumMatch && (request.method === "GET" || request.method === "POST")) {
      const isWall = decodeURIComponent(albumMatch[1]) === "wall"; // the open 4DS photo wall: any signed-in member can add (admin approves)
      const ev = isWall ? { id: "wall", date: "0000", rsvps: [] } : calFind(await readClubCal(env), decodeURIComponent(albumMatch[1])); if (!ev) return jsonResponse({ error: "Event not found" }, 404, corsHeaders);
      let list = []; try { list = JSON.parse((await env.SITE_DATA.get(`album:${ev.id}`)) || "[]"); } catch {}
      const me = await memberIdFromRequest(), todayT = new Date().toLocaleDateString("en-CA", { timeZone: "America/Toronto" });
      const went = !!me && (isWall || (!ev.tbd && ev.date <= todayT && (ev.rsvps || []).some((r) => r.id === me && r.status === "going")));
      if (request.method === "GET") return jsonResponse({ photos: list.filter((x) => x.ok).map((x) => ({ img: x.img, by: pubName(x.name) })), canAdd: went, mineWaiting: me ? list.filter((x) => x.uid === me && !x.ok).length : 0 }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
      if (!went) return jsonResponse({ error: "Only people who went can add photos (after the event starts)" }, 403, corsHeaders);
      if (list.filter((x) => x.uid === me).length >= 12) return jsonResponse({ error: "You've added 12 photos already — thank you! 💗" }, 400, corsHeaders);
      const r = await calImgSave(request, env, "album:" + ev.id); if (r.error) return jsonResponse({ error: r.error }, 400, corsHeaders);
      const u = await readUser(env, me);
      list.push({ img: r.id, uid: me, name: (u && u.name) || "Member", at: Date.now(), ok: false }); await env.SITE_DATA.put(`album:${ev.id}`, JSON.stringify(list.slice(-400))); _wallMemo = { at: 0, data: null };
      return jsonResponse({ ok: true, waiting: true }, 200, corsHeaders);
    }
    // ---- 🚩 Reports (anyone) + 🚫 block (members) ----
    if (path === "/api/report" && request.method === "POST") {
      if (!ideaRateOk(request.headers.get("CF-Connecting-IP") || "x")) return jsonResponse({ error: "Too many reports — try again in a minute" }, 429, corsHeaders);
      let b = {}; try { b = await request.json(); } catch {}
      const t = (v, n) => String(v || "").replace(/[\x00-\x1f\x7f<>]/g, " ").trim().slice(0, n);
      const kind = ["member", "review", "event", "photo", "other"].includes(b.kind) ? b.kind : "other", me = await memberIdFromRequest(), u = me ? await readUser(env, me) : null;
      const rep = { id: `${Date.now()}-${crypto.randomUUID().slice(0, 6)}`, kind, target: t(b.target, 120), label: t(b.label, 200), reason: t(b.reason, 60), note: t(b.note, 600), url: t(b.url, 300), by: u ? { id: u.id, name: u.name, username: u.username } : null, at: Date.now() };
      await env.SITE_DATA.put(`report:${rep.id}`, JSON.stringify(rep), { expirationTtl: 180 * 86400 });
      try { sendAdminEmail(env, ctx, `🚩 Report: ${rep.kind} — ${rep.reason || "no reason"}`, emailShell(env, { emoji: "🚩", title: "Something was reported", preheader: rep.label, body: `<p><b>${escapeHtml(rep.kind)}</b>: ${escapeHtml(rep.label)}</p><p>Reason: ${escapeHtml(rep.reason)}</p>${rep.note ? `<p>${escapeHtml(rep.note)}</p>` : ""}<p>By: ${escapeHtml(rep.by ? rep.by.name : "someone not signed in")}</p>`, footer: "See Admin → Submissions → Reports." })); } catch {}
      return jsonResponse({ ok: true }, 200, corsHeaders);
    }
    if (path === "/api/me/block" && request.method === "POST") {
      const me = await memberIdFromRequest(); const u = me ? await readUser(env, me) : null; if (!u) return jsonResponse({ error: "Please log in first" }, 401, corsHeaders);
      let b = {}; try { b = await request.json(); } catch {}
      let target = String(b.uid || "");
      if (!target && b.pub && b.biz && env.DB) { const rows = (await env.DB.prepare("SELECT user_id FROM biz_reviews WHERE biz_id = ?").bind(String(b.biz).slice(0, 120)).all()).results || []; for (const r of rows) if ((await pubId(env, r.user_id)) === String(b.pub)) { target = r.user_id; break; } }
      if (!target || target === u.id || !(await readUser(env, target))) return jsonResponse({ error: "Couldn't find that person" }, 404, corsHeaders);
      const set = new Set(u.blocked || []); if (b.on === false) set.delete(target); else set.add(target); u.blocked = [...set].slice(-300); await writeUser(env, u); _memberSearchCache = null;
      return jsonResponse({ ok: true, blocked: u.blocked.length }, 200, corsHeaders);
    }
    // ---- 💛 Home extras: community pulse, birthdays & anniversaries, member spotlight, photo wall ----
    if (path === "/api/home/pulse" && request.method === "GET") {
      const me = await memberIdFromRequest(); if (me) await touchMember(env, me, false); const d = await homePulseData(env), out = { total: d.total, newCount: d.newCount, today: d.today };
      if (me) {
        out.newNames = d.newNames; out.bdays = d.bdays; out.annivs = d.annivs;
        const u = await readUser(env, me);
        if (u) { const md = torontoToday().slice(5), cy = Number(torontoToday().slice(0, 4)), y0 = u.createdAt ? Number(new Date(u.createdAt).toLocaleDateString("en-CA", { timeZone: "America/Toronto" }).slice(0, 4)) : cy; out.mine = { bday: u.bday || "", show: !!u.bdayShow, birthdayToday: !!u.bday && u.bday === md, years: u.createdAt && new Date(u.createdAt).toLocaleDateString("en-CA", { timeZone: "America/Toronto" }).slice(5) === md && cy > y0 ? cy - y0 : 0 }; }
      }
      return jsonResponse(out, 200, { ...corsHeaders, "Cache-Control": "no-store" });
    }
    if (path === "/api/me/birthday" && request.method === "POST") {
      const me = await memberIdFromRequest(), u = me ? await readUser(env, me) : null; if (!u) return jsonResponse({ error: "Please log in first" }, 401, corsHeaders);
      let b = {}; try { b = await request.json(); } catch {}
      const md = String(b.md || ""); if (md && !/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(md)) return jsonResponse({ error: "Pick a month and day" }, 400, corsHeaders);
      u.bday = md; u.bdayShow = !!md && !!b.show; await writeUser(env, u); _pulseMemo = { at: 0, data: null };
      return jsonResponse({ ok: true, bday: u.bday, show: u.bdayShow }, 200, corsHeaders);
    }
    if (path === "/api/apply" && request.method === "GET") { // APPLY!: value-aligned jobs and volunteer roles (public)
      return jsonResponse({ items: await applyRead(env) }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
    }
    if (path === "/api/apply/suggest" && request.method === "POST") { // anyone can send a posting in; it waits for approval
      let b = {}; try { b = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const item = applyClean({ ...b, id: "", closed: false, posted: Date.now() });
      const orgKey = item.org.toLowerCase(), knownLogo = APPLY_ORG_LOGOS[orgKey] || ((await applyRead(env)).find((x) => x.org.toLowerCase() === orgKey) || {}).logo || "";
      if (!item.logo) item.logo = knownLogo;
      if (item.title.length < 3) return jsonResponse({ error: "Add the title of the role" }, 400, corsHeaders);
      if (item.org.length < 2) return jsonResponse({ error: "Add the company or organization" }, 400, corsHeaders);
      if (!item.link) return jsonResponse({ error: "Add a link to apply (https://…)" }, 400, corsHeaders);
      if (!item.logo) return jsonResponse({ error: "Add the company logo" }, 400, corsHeaders);
      const rateKey = `aprate:${request.headers.get("CF-Connecting-IP") || "unknown"}:${Math.floor(Date.now() / 3600000)}`, used = Number(await env.SITE_DATA.get(rateKey) || 0);
      if (used >= 5) return jsonResponse({ error: "Too many submissions, please try again later" }, 429, corsHeaders);
      if ((await env.SITE_DATA.list({ prefix: "apsug:", limit: 101 })).keys.length > 100) return jsonResponse({ error: "The submission box is full right now, please try again later" }, 503, corsHeaders);
      await env.SITE_DATA.put(rateKey, String(used + 1), { expirationTtl: 3700 });
      await env.SITE_DATA.put(`apsug:${item.id}`, JSON.stringify(item));
      if (env.RESEND_API_KEY && env.ADMIN_NOTIFY_EMAIL && !(await isOwnSubmission(env, request, await memberIdFromRequest().catch(() => null), ""))) sendAdminEmail(env, ctx, `Posting submitted: ${item.title} (${item.org})`, emailShell(env, { emoji: "💼", title: "New posting submitted", preheader: `${item.title} · ${item.org}`,
        body: emailTable(emailRow("Role", escapeHtml(item.title)) + emailRow("Organization", escapeHtml(item.org)) + emailRow("Link", `<a href="${escapeHtml(item.link)}">${escapeHtml(item.link)}</a>`)), footer: "Approve or reject it on the Postings page while logged in as admin." }));
      return jsonResponse({ ok: true }, 200, corsHeaders);
    }

    if (path === "/api/spotlight" && request.method === "GET") {
      let sp = null; try { sp = JSON.parse((await env.SITE_DATA.get("spotlight")) || "null"); } catch {}
      return jsonResponse(sp && sp.on && sp.name ? { on: true, name: sp.name, fact: sp.fact || "", club: sp.club || "", img: sp.img || "", week: sp.week || "" } : { on: false }, 200, { ...corsHeaders, "Cache-Control": "public, max-age=120" });
    }
    if (path === "/api/wall" && request.method === "GET") { // latest approved photos from every event album + the open wall — members only
      const me = await memberIdFromRequest(); if (!me) return jsonResponse({ locked: true, photos: [] }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
      if (!_wallMemo.data || Date.now() - _wallMemo.at > 300000) {
        const all = [];
        for (const k of (await env.SITE_DATA.list({ prefix: "album:" })).keys) { let l = []; try { l = JSON.parse((await env.SITE_DATA.get(k.name)) || "[]"); } catch {} for (const x of l) if (x.ok) all.push({ img: x.img, by: pubName(x.name), at: x.at || 0 }); }
        all.sort((a, b) => b.at - a.at); _wallMemo = { at: Date.now(), data: all.slice(0, 60) };
      }
      return jsonResponse({ photos: _wallMemo.data }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
    }
    // ---- 🤝 "Want to volunteer?" on the About page: goes in the once-a-day noon email ----
    if (path === "/api/volunteer" && request.method === "POST") {
      let b; try { b = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const cl = (v, n) => String(v || "").replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, n), name = cl(b.name, 60), email = okEmail(b.email), phone = sanitizePhone(b.phone);
      if (b._gotcha) return jsonResponse({ ok: true }, 200, corsHeaders); // a bot filled the hidden box
      if (!name) return jsonResponse({ error: "Please add your name" }, 400, corsHeaders);
      if (!email) return jsonResponse({ error: "Please check the email address" }, 400, corsHeaders);
      const n = await rateTouch(env, `volrate:${request.headers.get("CF-Connecting-IP") || "unknown"}:${Math.floor(Date.now() / 3600000)}`, 3700); if (n > 5) return jsonResponse({ error: "Too many tries, please try again in an hour" }, 429, corsHeaders);
      const vol = (Array.isArray(b.interests) ? b.interests : []).map((x) => cl(x, 60)).filter((x) => x && x !== "Other").slice(0, 8), other = cl(b.other, 300); if (other) vol.push(other);
      queueDaily(env, ctx, "", { name, phone: phone || "", email, vol });
      return jsonResponse({ ok: true }, 200, corsHeaders);
    }
    // ---- 🏠 The member's own home card: next events, badges, invites ----
    if (path === "/api/me/home" && request.method === "GET") {
      const me = await memberIdFromRequest(); const u = me ? await readUser(env, me) : null; if (!u) return jsonResponse({ error: "Not signed in" }, 401, corsHeaders);
      const todayT = new Date().toLocaleDateString("en-CA", { timeZone: "America/Toronto" }), roster = await readClubRoster(env), all = (await readClubCal(env)).map((e) => calFor(e, me));
      const cTitle = (e) => calClubs(e).map((id) => (roster.find((c) => c.id === id) || {}).title).filter(Boolean).join(" × ");
      const went = all.filter((e) => !e.tbd && e.date && e.date < todayT && (e.rsvps || []).some((r) => r.id === me && r.status === "going"));
      const next = all.filter((e) => !e.tbd && e.date && e.date >= todayT && (e.rsvps || []).some((r) => r.id === me && (r.status === "going" || r.status === "waitlist")))
        .sort((a, b) => a.date.localeCompare(b.date)).slice(0, 3).map((e) => { const r = e.rsvps.find((x) => x.id === me); return { id: e.id, slug: e.slug || "", title: e.title, date: e.date, time: e.time || "", place: e.placePrivate ? e.place || "" : e.place || "", status: r.status, owes: !!(e.form && e.form.payment && !r.paid && r.status === "going"), clubTitle: cTitle(e) }; });
      const clubsAt = new Set(went.flatMap((e) => calClubs(e)));
      let refs = []; try { refs = JSON.parse((await env.SITE_DATA.get(`refs:${me}`)) || "[]"); } catch {}
      let stepper = false; if (env.DB) { try { stepper = !!(await env.DB.prepare("SELECT 1 FROM step_participants WHERE user_id = ? LIMIT 1").bind(me).first()); } catch {} }
      const days = Math.floor((Date.now() - (u.createdAt || Date.now())) / 86400000), n = went.length;
      const { streak, best } = weekStreak(went.map((e) => e.date), todayT);
      const B = (id, icon, name, how, got, prog) => ({ id, icon, name, how, got: !!got, prog: got ? "" : prog || "" });
      const badges = [B("first", "🌱", "First step", "Go to your first 4DS event", n >= 1, "0 / 1"), B("regular", "⭐", "Regular", "Go to 5 events", n >= 5, `${n} / 5`), B("star", "🌟", "Superstar", "Go to 15 events", n >= 15, `${n} / 15`),
        B("streak4", "🔥", "On fire", "Come to an event 4 weeks in a row", best >= 4, `${best} / 4 weeks`), B("streak12", "🚀", "Unstoppable", "Come to an event 12 weeks in a row", best >= 12, `${best} / 12 weeks`),
        B("explorer", "🧭", "Explorer", "Go to events from 3 different clubs", clubsAt.size >= 3, `${clubsAt.size} / 3`),
        B("connector", "🤝", "Connector", "Invite a friend who joins", refs.length >= 1, `${refs.length} / 1`), B("superconnector", "💐", "Super connector", "Invite 5 friends who join", refs.length >= 5, `${refs.length} / 5`),
        ...(stepper || (await stepsPublished(env)) ? [B("stepper", "👟", "Stepper", "Join a steps challenge", stepper, "")] : []), B("year", "🎂", "One year", "Be a 4DS member for a year", days >= 365, `${days} / 365 days`)];
      return jsonResponse({ name: u.name, username: u.username, next, badges, attended: n, streak, best, refs: { count: refs.length, names: refs.slice(-10).map((r) => pubName(r.name)) } }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
    }
    if (path === "/api/ig-ok" && request.method === "GET") { // does this Instagram profile embed actually show (not private / renamed)? cached 3 days
      const u = String(new URL(request.url).searchParams.get("u") || "").toLowerCase(); if (!/^[a-z0-9._]{1,30}$/.test(u)) return jsonResponse({ ok: false }, 200, corsHeaders);
      const ck = `igok:${u}`, c = await env.SITE_DATA.get(ck); if (c) return jsonResponse({ ok: c === "1" }, 200, { ...corsHeaders, "Cache-Control": "public, max-age=3600" });
      const ok = await igCheck(env, u); return jsonResponse({ ok }, 200, { ...corsHeaders, "Cache-Control": "public, max-age=3600" });
    }
    if (path === "/api/ig-posts" && request.method === "GET") { // the 3 newest posts of an Instagram profile (read from its public embed page); cached 12h so Instagram is hardly ever asked
      const u = String(new URL(request.url).searchParams.get("u") || "").toLowerCase(); if (!/^[a-z0-9._]{1,30}$/.test(u)) return jsonResponse({ posts: [] }, 200, corsHeaders);
      const ck = `igposts:${u}`; let c = null; try { c = JSON.parse((await env.SITE_DATA.get(ck)) || "null"); } catch {}
      if (c) return jsonResponse(c, 200, { ...corsHeaders, "Cache-Control": "public, max-age=1800" });
      const out = { posts: [] };
      try {
        const r = await fetch(`https://www.instagram.com/${u}/embed/`, { headers: { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15" } });
        const t = r.ok ? await r.text() : "";
        const seen = new Set();
        for (const m of t.matchAll(/\\"shortcode\\":\\"([A-Za-z0-9_-]{5,20})\\"/g)) {
          if (seen.has(m[1])) continue;
          const seg = t.slice(m.index, m.index + 6000);
          if (!/\\"taken_at_timestamp\\":\d+/.test(seg.slice(0, 2500)) && !/\\"taken_at_timestamp\\":\d+/.test(seg)) continue; // carousel children have no timestamp of their own — only real posts count
          const d = seg.match(/\\"display_url\\":\\"(.*?)\\"/); if (!d) continue;
          const img = d[1].replace(/\\+\//g, "/").replace(/\\+u0026/g, "&").replace(/\\+u0025/g, "%");
          if (!/^https:\/\/[a-z0-9.-]+\.(cdninstagram\.com|fbcdn\.net)\//i.test(img)) continue;
          const ty = t.slice(Math.max(0, m.index - 300), m.index).match(/\\"__typename\\":\\"(\w+)\\"/);
          seen.add(m[1]); out.posts.push({ code: m[1], img, video: !!(ty && ty[1] === "GraphVideo") });
          if (out.posts.length >= 3) break;
        }
      } catch {}
      try { await env.SITE_DATA.put(ck, JSON.stringify(out), { expirationTtl: out.posts.length ? 12 * 3600 : 3 * 3600 }); } catch {}
      return jsonResponse(out, 200, { ...corsHeaders, "Cache-Control": "public, max-age=1800" });
    }
    if (path === "/api/cal-terms" && request.method === "GET") { let terms = []; try { terms = JSON.parse((await env.SITE_DATA.get("cal:terms")) || "[]"); } catch {} return jsonResponse({ terms: Array.isArray(terms) ? terms : [] }, 200, { ...corsHeaders, "Cache-Control": "no-store" }); }
    // Whoever just sent a submission can delete it with the key returned to them (also how "go back and edit" replaces it).
    const ownSug = async (kind, ref) => {
      const id = String((ref && ref.id) || ""), key = String((ref && ref.key) || "");
      if (!/^[\w-]{1,60}$/.test(id) || key.length < 20) return null;
      const k = `${kind === "event" ? "eventsug" : "ressug"}:${id}`, raw = await env.SITE_DATA.get(k);
      if (!raw) return null;
      try { const s = JSON.parse(raw); return s.key === key ? k : null; } catch { return null; }
    };
    const ownDel = path.match(/^\/api\/(event|resource)-suggestions\/([\w-]+)\/?$/);
    if (ownDel && request.method === "DELETE") {
      let body = {}; try { body = await request.json(); } catch {}
      const k = await ownSug(ownDel[1], { id: ownDel[2], key: body.key });
      if (!k) return jsonResponse({ error: "This one was already reviewed, so it can't be changed here" }, 404, corsHeaders);
      await env.SITE_DATA.delete(k);
      return jsonResponse({ ok: true }, 200, corsHeaders);
    }
    if (path === "/api/event-suggestions" && request.method === "POST") {
      let body;
      try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      if (body.website) return jsonResponse({ ok: true }, 200, corsHeaders); // honeypot: bots fill hidden fields
      const clean = (v, max) => String(v || "").replace(/[\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
      const virtual = body.virtual === true;
      const name = clean(body.name, 120), city = virtual ? "Virtual" : clean(body.city, 160), date = clean(body.date, 10);
      let link = "";
      try { const u = new URL(String(body.link || "").trim()); if (u.protocol === "https:" || u.protocol === "http:") link = u.href.slice(0, 500); } catch {}
      if (!link) return jsonResponse({ error: "Please add a link to the event (starting with https://)" }, 400, corsHeaders);
      if (name.length < 3) return jsonResponse({ error: "Please add the event's name" }, 400, corsHeaders);
      if (!isValidDateString(date)) return jsonResponse({ error: "Please pick the event's date" }, 400, corsHeaders);
      if (date < new Date().toISOString().slice(0, 10)) return jsonResponse({ error: "That date has already passed" }, 400, corsHeaders);
      if (city.length < 2) return jsonResponse({ error: "Please add the city (or tick Virtual)" }, 400, corsHeaders);
      const email = okEmail(body.email);
      if (!email) return jsonResponse({ error: "Please add your email so we can tell you if it's accepted" }, 400, corsHeaders);
      const genre = String(body.genre || "");
      if (!EVENT_GENRES.includes(genre)) return jsonResponse({ error: "Please pick the genre of the event" }, 400, corsHeaders);
      const genreOther = genre === "other" ? clean(body.genreOther, 40) : "";
      const audience = [...new Set((Array.isArray(body.audience) ? body.audience : []).map(String).filter((a) => EVENT_AUDIENCES.includes(a)))];
      if (!audience.length) return jsonResponse({ error: "Please tick who the event is for" }, 400, corsHeaders);
      const dOk = (v) => { v = clean(v, 10); return isValidDateString(v) ? v : ""; }, tOk = (v) => { v = clean(v, 5); return /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : ""; };
      const WD = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"], repeat = ["weekly", "biweekly", "monthly"].includes(body.repeat) ? body.repeat : "none";
      const more = { endDate: dOk(body.endDate), time: tOk(body.time), endTime: tOk(body.endTime), allDay: body.allDay === true, repeat, days: repeat === "weekly" || repeat === "biweekly" ? [...new Set((Array.isArray(body.days) ? body.days : []).map(String).filter((x) => WD.includes(x)))] : [], mWeek: ["1", "2", "3", "4", "last"].includes(String(body.mWeek)) ? String(body.mWeek) : "1", mDay: WD.includes(body.mDay) ? body.mDay : "sat", recurEnd: repeat === "none" ? "" : dOk(body.recurEnd), extraDates: (Array.isArray(body.extraDates) ? body.extraDates : []).map(dOk).filter(Boolean).slice(0, 12), organizer: clean(body.organizer, 80), sport: genre === "sports" ? clean(body.sport, 40) : "" };
      if (more.allDay) { more.time = ""; more.endTime = ""; }
      if (more.endDate && more.endDate < date) more.endDate = "";
      if (genre === "other" && genreOther.length < 2) return jsonResponse({ error: "Please type what kind of event it is" }, 400, corsHeaders);
      if (body.confirmDup !== true) {
        // Someone else may already have sent the same event and it is still waiting for review.
        const norm = (v) => String(v || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
        const words = (v) => new Set(norm(v).split(" ").filter((x) => x.length > 2 && !["the", "and", "for", "sisters", "women", "womens", "ladies", "event", "day", "night"].includes(x)).map((x) => (x.length > 4 ? x.replace(/(ings?|s)$/, "") : x)));
        const mine = words(name), skip = body.replaces ? `eventsug:${body.replaces.id}` : "";
        const pend = await env.SITE_DATA.list({ prefix: "eventsug:", limit: 100 });
        for (const k of pend.keys) {
          if (k.name === skip) continue;
          let p; try { p = JSON.parse(await env.SITE_DATA.get(k.name)); } catch { continue; }
          if (!p || Math.abs(Date.parse(p.date) - Date.parse(date)) > 3 * 864e5) continue;
          const theirs = words(p.name), shared = [...mine].filter((x) => theirs.has(x)).length;
          if (norm(p.name) === norm(name) || (shared && shared / Math.min(mine.size, theirs.size) >= 0.6)) return jsonResponse({ error: "This may be a duplicate", similar: [{ title: `${p.name} (waiting for review)`, date: p.date }] }, 409, corsHeaders);
        }
      }
      const old = body.replaces ? await ownSug("event", body.replaces) : null;
      if (body.replaces && !old) return jsonResponse({ error: "The one you sent was already reviewed. Refresh the page to send a new one" }, 409, corsHeaders);
      const ip = request.headers.get("CF-Connecting-IP") || "unknown";
      const rateKey = `sugrate:${ip}:${Math.floor(Date.now() / 3600000)}`;
      const used = Number(await env.SITE_DATA.get(rateKey) || 0);
      if (!old && !(await isSignedInAnyone()) && used >= EVENT_SUGGESTION_MAX_PER_IP_PER_HOUR) return jsonResponse({ error: "Too many submissions — please try again later" }, 429, corsHeaders);
      const dayKey = `sugday:event:${new Date().toISOString().slice(0, 10)}`;
      const dayCount = Number((await env.SITE_DATA.get(dayKey)) || 0);
      if (!old && dayCount >= EVENT_SUGGESTION_MAX_PENDING) return jsonResponse({ error: "The submission box is full right now — please try again later" }, 503, corsHeaders);
      await env.SITE_DATA.put(rateKey, String(used + 1), { expirationTtl: 3700 });
      await env.SITE_DATA.put(dayKey, String(dayCount + 1), { expirationTtl: 172800 });
      const comments = String(body.comments || "").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, " ").trim().slice(0, 1200);
      const sug = { id: `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`, link, name, date, city, virtual, genre, genreOther, audience, ...more, comments, email, at: Date.now(), key: crypto.randomUUID() };
      { try { const mid = await memberIdFromRequest(); if (mid) { const u = await readUser(env, mid); if (u) sug.by = { id: u.id, name: u.name || "", username: u.username || "", phone: u.phone || "" }; } } catch {} }
      { const cfg = await readEventFormCfg(); if (cfg.form) { const chk = checkCalAnswers(cfg.form, body.extra); if (chk.error) return jsonResponse({ error: chk.error }, 400, corsHeaders); sug.extra = cfg.form.fields.filter((f) => chk.answers[f.id] !== undefined).map((f) => ({ label: f.label, value: Array.isArray(chk.answers[f.id]) ? chk.answers[f.id].join(", ") : (chk.answers[f.id] && typeof chk.answers[f.id] === "object" ? String(chk.answers[f.id].address || "") : String(chk.answers[f.id])) })); } }
      if (await isOwnSubmission(env, request, sug.by && sug.by.id, email)) sug.own = true;
      await env.SITE_DATA.put(`eventsug:${sug.id}`, JSON.stringify(sug));
      notifyAdminOfEventSuggestion(env, ctx, sug);
      if (old) await env.SITE_DATA.delete(old);
      return jsonResponse({ ok: true, id: sug.id, key: sug.key }, 201, corsHeaders);
    }
    // ---- Business reviews in the Directory: signed-in members rate a business 1–5 hearts (+ optional comment). Public summary + list. ----
    if (path.startsWith("/api/biz-reviews") || path.startsWith("/api/admin/biz-reviews")) {
      if (!env.DB) return jsonResponse({ error: "Not available" }, 503, corsHeaders);
      await env.DB.prepare("CREATE TABLE IF NOT EXISTS biz_reviews (user_id TEXT NOT NULL, biz_id TEXT NOT NULL, rating INTEGER NOT NULL, comment TEXT, at INTEGER, PRIMARY KEY (user_id, biz_id))").run();
      if (path === "/api/biz-reviews" && request.method === "GET") {
        const rows = (await env.DB.prepare("SELECT biz_id, AVG(rating) AS avg, COUNT(*) AS n FROM biz_reviews GROUP BY biz_id").all()).results || [];
        const summary = {}; for (const r of rows) summary[r.biz_id] = { avg: Math.round(r.avg * 10) / 10, n: r.n };
        return jsonResponse({ summary }, 200, { ...corsHeaders, "Cache-Control": "public, max-age=60" });
      }
      const one = path.match(/^\/api\/biz-reviews\/([^/]+)\/?$/);
      if (one && request.method === "GET") {
        const id = decodeURIComponent(one[1]).slice(0, 120), me = await memberIdFromRequest();
        const rows = (await env.DB.prepare("SELECT user_id, rating, comment, at FROM biz_reviews WHERE biz_id = ? ORDER BY at DESC LIMIT 60").bind(id).all()).results || [];
        const meU = me ? await readUser(env, me) : null, bl = new Set((meU && meU.blocked) || []);
        const out = []; for (const r of rows) { if (bl.has(r.user_id)) continue; const u = await readUser(env, r.user_id); const parts = String((u && u.name) || "Member").trim().split(/\s+/); out.push({ rk: await pubId(env, r.user_id), who: parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.` : parts[0], rating: r.rating, comment: r.comment || "", at: r.at, mine: !!me && r.user_id === me, uid: (await isAdminRequest(env, request)) ? r.user_id : undefined }); }
        return jsonResponse({ reviews: out }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
      }
      if (one && request.method === "POST") {
        const me = await memberIdFromRequest(); if (!me) return jsonResponse({ error: "Please log in to leave a review" }, 401, corsHeaders);
        let b; try { b = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
        const rating = Math.round(Number(b.rating)); if (!(rating >= 1 && rating <= 5)) return jsonResponse({ error: "Tap the hearts to rate it" }, 400, corsHeaders);
        const comment = String(b.comment || "").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, " ").trim().slice(0, 400);
        await env.DB.prepare("INSERT OR REPLACE INTO biz_reviews (user_id, biz_id, rating, comment, at) VALUES (?, ?, ?, ?, ?)").bind(me, decodeURIComponent(one[1]).slice(0, 120), rating, comment, Date.now()).run();
        return jsonResponse({ ok: true }, 200, corsHeaders);
      }
      const del = path.match(/^\/api\/admin\/biz-reviews\/([^/]+)\/([^/]+)\/?$/);
      if (del && request.method === "DELETE") {
        if (!(await isAdminRequest(env, request))) return jsonResponse({ error: "Unauthorized" }, 401, corsHeaders);
        await env.DB.prepare("DELETE FROM biz_reviews WHERE biz_id = ? AND user_id = ?").bind(decodeURIComponent(del[1]), decodeURIComponent(del[2])).run();
        return jsonResponse({ ok: true }, 200, corsHeaders);
      }
      return jsonResponse({ error: "Not found" }, 404, corsHeaders);
    }
    // ---- Public: anyone can suggest a resource (title, type, Instagram/WhatsApp link, city or Virtual). Stored for the admin + emailed. ----
    if (path === "/api/resource-suggestions" && request.method === "POST") {
      let body;
      try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      if (body.website) return jsonResponse({ ok: true }, 200, corsHeaders); // honeypot
      const clean = (v, max) => String(v || "").replace(/[\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
      const title = clean(body.title, 120);
      const type = String(body.type || "");
      const virtual = body.virtual === true;
      const city = virtual ? "Virtual" : clean(body.city, 60);
      let link = "";
      try {
        let raw = String(body.link || "").trim();
        if (raw && !/^[a-z]+:\/\//i.test(raw)) raw = "https://" + raw;
        const u = new URL(raw);
        const host = u.hostname.replace(/^www\./, "").toLowerCase();
        const ok = ["instagram.com", "wa.me", "whatsapp.com", "chat.whatsapp.com", "api.whatsapp.com"].some((h) => host === h || host.endsWith("." + h));
        if ((u.protocol === "https:" || u.protocol === "http:") && ok) link = u.href.slice(0, 500);
      } catch {}
      if (title.length < 2) return jsonResponse({ error: "Please add the business or resource name" }, 400, corsHeaders);
      if (type !== "other" && !(await resourceGenres(env)).open.includes(type)) return jsonResponse({ error: "Please pick a type" }, 400, corsHeaders);
      const typeOther = type === "other" ? clean(body.typeOther, 40) : "";
      if (type === "other" && typeOther.length < 2) return jsonResponse({ error: "Please type what kind of resource it is" }, 400, corsHeaders);
      if (!link) return jsonResponse({ error: "Please add an Instagram or WhatsApp link" }, 400, corsHeaders);
      const email = okEmail(body.email);
      if (!email) return jsonResponse({ error: "Please add your email so we can tell you if it's accepted" }, 400, corsHeaders);
      if (city.length < 2) return jsonResponse({ error: "Please add the city (or tick Virtual)" }, 400, corsHeaders);
      const old = body.replaces ? await ownSug("resource", body.replaces) : null;
      if (body.replaces && !old) return jsonResponse({ error: "The one you sent was already reviewed. Refresh the page to send a new one" }, 409, corsHeaders);
      const ip = request.headers.get("CF-Connecting-IP") || "unknown";
      const rateKey = `sugrate:${ip}:${Math.floor(Date.now() / 3600000)}`;
      const used = Number(await env.SITE_DATA.get(rateKey) || 0);
      if (!old && !(await isSignedInAnyone()) && used >= EVENT_SUGGESTION_MAX_PER_IP_PER_HOUR) return jsonResponse({ error: "Too many submissions — please try again later" }, 429, corsHeaders);
      const dayKey = `sugday:resource:${new Date().toISOString().slice(0, 10)}`;
      const dayCount = Number((await env.SITE_DATA.get(dayKey)) || 0);
      if (!old && dayCount >= EVENT_SUGGESTION_MAX_PENDING) return jsonResponse({ error: "The submission box is full right now — please try again later" }, 503, corsHeaders);
      await env.SITE_DATA.put(rateKey, String(used + 1), { expirationTtl: 3700 });
      await env.SITE_DATA.put(dayKey, String(dayCount + 1), { expirationTtl: 172800 });
      const comments = String(body.comments || "").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, " ").trim().slice(0, 600);
      const sug = { id: `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`, title, type, typeOther, link, city, virtual, comments, email, at: Date.now(), key: crypto.randomUUID() };
      if (await isOwnSubmission(env, request, await memberIdFromRequest().catch(() => null), email)) sug.own = true;
      await env.SITE_DATA.put(`ressug:${sug.id}`, JSON.stringify(sug));
      notifyAdminOfResourceSuggestion(env, ctx, sug);
      if (old) await env.SITE_DATA.delete(old);
      return jsonResponse({ ok: true, id: sug.id, key: sug.key }, 201, corsHeaders);
    }
    // ---- Web Push: a member registers this device ----
    if (path === "/api/push/subscribe" && request.method === "POST") {
      const meId = await memberIdFromRequest();
      if (!meId) return jsonResponse({ error: "Not signed in" }, 401, corsHeaders);
      let body;
      try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const sub = body && body.subscription;
      if (!sub || typeof sub.endpoint !== "string" || !/^https:\/\//.test(sub.endpoint) || sub.endpoint.length > 600) return jsonResponse({ error: "Invalid subscription" }, 400, corsHeaders);
      const subs = (await readPushSubs(env, meId)).filter((x) => x.endpoint !== sub.endpoint);
      subs.push({ endpoint: sub.endpoint, at: Date.now() });
      await env.SITE_DATA.put(pushKey(meId), JSON.stringify(subs.slice(-5)));
      return jsonResponse({ ok: true, devices: Math.min(subs.length, 5) }, 200, corsHeaders);
    }
    // Turn notifications off for this member (all their devices); they can turn them back on from Settings.
    if (path === "/api/push/unsubscribe" && request.method === "POST") {
      const meId = await memberIdFromRequest();
      if (!meId) return jsonResponse({ error: "Not signed in" }, 401, corsHeaders);
      await env.SITE_DATA.delete(pushKey(meId));
      return jsonResponse({ ok: true }, 200, corsHeaders);
    }
    // The service worker fetches the text of the notification it was just woken for (keyed by a hash of its own endpoint).
    if (path === "/api/push/message" && request.method === "GET") {
      const h = (url.searchParams.get("e") || "").slice(0, 80);
      let msg = null;
      try { msg = JSON.parse((await env.SITE_DATA.get(`pushmsg:${h}`)) || "null"); } catch {}
      return jsonResponse(msg || { title: "4DASISTAS", body: "You have a new update — tap to open.", url: "/" }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
    }
    // Fresh membership + pending requests for the signed-in person (the cached session goes stale once an admin approves).
    // 💌 Invite a sister: a new account (made in the last 2 hours) that arrived through someone's ?ref=<username> link is credited to them once.
    if (path === "/api/me/referred-by" && request.method === "POST") {
      const meId = await memberIdFromRequest(); const me = meId ? await readUser(env, meId) : null;
      if (!me) return jsonResponse({ error: "Not signed in" }, 401, corsHeaders);
      let b; try { b = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      if (me.referredBy || !me.createdAt || Date.now() - me.createdAt > 2 * 3600000) return jsonResponse({ ok: false }, 200, corsHeaders);
      const refId = await findUserIdByUsername(env, String(b.ref || "").toLowerCase().slice(0, 60));
      if (!refId || refId === me.id) return jsonResponse({ ok: false }, 200, corsHeaders);
      const ref = await readUser(env, refId); if (!ref) return jsonResponse({ ok: false }, 200, corsHeaders);
      me.referredBy = refId; await writeUser(env, me);
      ref.invitedIds = [...new Set([...(Array.isArray(ref.invitedIds) ? ref.invitedIds : []), me.id])].slice(-500); await writeUser(env, ref);
      ctx.waitUntil(sendPushToUser(env, refId, { title: "Your invite worked! 💌", body: `${String(me.name || "Someone").split(/\s+/)[0]} just joined 4DS through your link. You've brought ${ref.invitedIds.length} sister${ref.invitedIds.length === 1 ? "" : "s"}!`, url: "/#/profile" }).catch(() => {}));
      return jsonResponse({ ok: true }, 200, corsHeaders);
    }
    if (path === "/api/me/contact" && request.method === "GET") { // what we already know about the signed-in person, so forms only ask for what's missing
      const cid = await memberIdFromRequest(); const cu = cid ? await readUser(env, cid) : null;
      if (!cu) return jsonResponse({ error: "Please log in first" }, 401, corsHeaders);
      return jsonResponse({ name: cu.name || "", email: okEmail(cu.email), phone: cu.phone || "" }, 200, corsHeaders);
    }
    if (path === "/api/me" && request.method === "GET") {
      const meId = await memberIdFromRequest();
      const me = meId ? await readUser(env, meId) : null;
      if (!me) return jsonResponse({ error: "Not signed in" }, 401, corsHeaders);
      // "last active" for the admin profile view — written at most once an hour per person (KV writes are limited)
      if (!(await touchMember(env, me.id, false)) && (!me.lastSeenAt || Date.now() - me.lastSeenAt > 6 * 3600000)) { me.lastSeenAt = Date.now(); await writeUser(env, me); } // D1 first; the KV fallback is throttled to every 6 h
      const clubs = await allClubIdsContaining(env, me.id);
      let notices = [];
      try { notices = JSON.parse((await env.SITE_DATA.get(`notice:${me.id}`)) || "[]"); } catch {}
      return jsonResponse({ ...publicUser(me), photoMust: !me.photo && (me.createdAt || 0) >= PHOTO_MUST_SINCE, invited: Array.isArray(me.invitedIds) ? me.invitedIds.length : 0, clubs, pending: await pendingClubIdsFor(env, me.id), waitlist: visibleWaitlist(me, clubs), notices, push: (await readPushSubs(env, me.id)).length > 0, notifOff: Array.isArray(me.notifOff) ? me.notifOff : [], phone: me.phone || "", phoneConfirmed: !!(me.phone || okEmail(me.email)), ...(await (async () => {
        // Squads became clubs: which of the four new clubs this person was in as a squad, and whether they've confirmed yet (the /stay page)
        return { stayClubs: await legacySquadClubsOf(env, me.id), stayDone: !!me.stayConfirmedAt };
      })()) }, 200, corsHeaders);
    }
    // The member's customised home page: which optional sections they've hidden (their clubs always show). Kept on their account so it follows them between devices.
    // "Delete my account" (in the app's Edit profile): needs their PIN; removes the profile and everything linked to it.
    if (path === "/api/me/delete-account" && request.method === "POST") {
      const meId = await memberIdFromRequest();
      const me = meId ? await readUser(env, meId) : null;
      if (!me) return jsonResponse({ error: "Not signed in" }, 401, corsHeaders);
      if (!ideaRateOk(request.headers.get("CF-Connecting-IP") || "x")) return jsonResponse({ error: "Slow down a little — try again in a minute" }, 429, corsHeaders);
      let b; try { b = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      if (me.pinHash !== await sha256Hex(String(b.pin || "").trim())) return jsonResponse({ error: "That PIN isn't right" }, 403, corsHeaders);
      await eraseUserEverywhere(env, me);
      return jsonResponse({ ok: true }, 200, corsHeaders);
    }
    // The native app registers its Apple push token here (stored in D1, no KV writes).
    if (path === "/api/push/apns-register" && request.method === "POST") {
      const meId = await memberIdFromRequest();
      if (!meId) return jsonResponse({ error: "Not signed in" }, 401, corsHeaders);
      let b; try { b = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const android = b.platform === "android";
      const token = android ? String(b.token || "").replace(/[^\w:.\-]/g, "") : String(b.token || "").toLowerCase().replace(/[^0-9a-f]/g, "");
      if (android ? (token.length < 60 || token.length > 400) : (token.length < 32 || token.length > 200)) return jsonResponse({ error: "Bad token" }, 400, corsHeaders);
      if (!(await seenEnsure(env))) return jsonResponse({ error: "Not available" }, 503, corsHeaders);
      await env.DB.prepare("INSERT INTO device_tokens (token, user_id, platform, at) VALUES (?, ?, ?, ?) ON CONFLICT(token) DO UPDATE SET user_id = excluded.user_id, platform = excluded.platform, at = excluded.at").bind(token, meId, android ? "android" : "ios", Date.now()).run();
      return jsonResponse({ ok: true }, 200, corsHeaders);
    }
    if (path === "/api/me/prefs" && (request.method === "GET" || request.method === "POST")) {
      const meId = await memberIdFromRequest();
      const me = meId ? await readUser(env, meId) : null;
      if (!me) return jsonResponse({ error: "Not signed in" }, 401, corsHeaders);
      const KEYS = ["todo", "events", "whatson", "steps", "badminton", "links", "pulse", "spotlight", "wall"];
      if (request.method === "POST") {
        let b; try { b = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
        const hidden = [...new Set((Array.isArray(b.hidden) ? b.hidden : []).map(String).filter((k) => KEYS.includes(k)))];
        if (JSON.stringify(hidden) !== JSON.stringify(me.homeHidden || [])) { me.homeHidden = hidden; await writeUser(env, me); }
      }
      return jsonResponse({ hidden: Array.isArray(me.homeHidden) ? me.homeHidden : [] }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
    }
    // The signed-in member's "to-do" list for the Clubs home: next events they're going to, unpaid events, undated events waiting for their interest.
    if (path === "/api/me/badge/clear" && request.method === "POST") {
      const meId = await memberIdFromRequest();
      if (!meId) return jsonResponse({ error: "Not signed in" }, 401, corsHeaders);
      try { await seenEnsure(env); await env.DB.prepare("INSERT INTO badge_counts (user_id, n) VALUES (?, 0) ON CONFLICT(user_id) DO UPDATE SET n = 0").bind(meId).run(); } catch {}
      return jsonResponse({ ok: true }, 200, corsHeaders);
    }
    // The app asks this on launch: if its build number is below minBuild it shows a polite "please update" screen. Edited by the main admin (Admin page → 📲 Require app update).
    if (path === "/api/app-config" && request.method === "GET") {
      let c = {}; try { c = JSON.parse((await env.SITE_DATA.get("appconfig")) || "{}"); } catch {}
      return jsonResponse({ minBuild: Number(c.minBuild) || 0, storeUrl: c.storeUrl || "https://apps.apple.com/app/id6825452884", message: c.message || "" }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
    }
    // "Add to my calendar": a one-event .ics for a club-calendar event (opened in the phone's own calendar sheet)
    { const icsM = path.match(/^\/api\/event-ics\/([^/]+)\/?$/);
      if (icsM && request.method === "GET") {
        let ev = calFind(await readClubCal(env), decodeURIComponent(icsM[1])); { const want = new URL(request.url).searchParams.get("d"), o = ev && calOpts(ev).find((x) => x.date === want); if (o) ev = { ...ev, ...o }; }
        if (!ev || !ev.date) return new Response("Event not found", { status: 404 });
        const esc = (s) => String(s || "").replace(/\\/g, "\\\\").replace(/[,;]/g, (m) => "\\" + m).replace(/\r?\n/g, "\\n");
        const d0 = ev.date.replace(/-/g, ""), tm = String(ev.time || "").match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i);
        let dt, dtEnd;
        if (ev.endDate) { const nx = new Date(ev.endDate + "T12:00:00Z"); nx.setUTCDate(nx.getUTCDate() + 1); dt = `DTSTART;VALUE=DATE:${d0}`; dtEnd = `DTEND;VALUE=DATE:${nx.toISOString().slice(0, 10).replace(/-/g, "")}`; } // several days: the whole stretch
        else if (tm) { let h = Number(tm[1]) % 12 + (/pm/i.test(tm[3]) ? 12 : 0); const mi = tm[2] || "00", h2 = (h + 2) % 24, pad = (n) => String(n).padStart(2, "0"); dt = `DTSTART;TZID=America/Toronto:${d0}T${pad(h)}${mi}00`; dtEnd = `DTEND;TZID=America/Toronto:${d0}T${pad(h2)}${mi}00`; }
        else { const nx = new Date(ev.date + "T12:00:00Z"); nx.setUTCDate(nx.getUTCDate() + 1); dt = `DTSTART;VALUE=DATE:${d0}`; dtEnd = `DTEND;VALUE=DATE:${nx.toISOString().slice(0, 10).replace(/-/g, "")}`; }
        const body = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//4DS//EN", "BEGIN:VEVENT", `UID:${esc(ev.id)}@4dasistas.ca`, `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`, dt, dtEnd, `SUMMARY:${esc(ev.title)}`, (ev.place && !ev.placePrivate) ? `LOCATION:${esc(ev.place)}` : "", `DESCRIPTION:${esc((ev.desc || "") + "\n\nhttps://4dasistas.ca")}`, "END:VEVENT", "END:VCALENDAR"].filter(Boolean).join("\r\n");
        return new Response(body, { headers: { "Content-Type": "text/calendar; charset=utf-8", "Content-Disposition": `inline; filename="event.ics"`, "Cache-Control": "no-store" } });
      } }
    if (path === "/api/me/attended" && request.method === "GET") {
      const meId = await memberIdFromRequest();
      if (!meId) return jsonResponse({ error: "Not signed in" }, 401, corsHeaders);
      const todayIso = new Date().toISOString().slice(0, 10), roster = await readClubRoster(env);
      const activities = (await readClubCal(env)).map((e) => calFor(e, meId)).filter((e) => !e.tbd && e.date < todayIso && (e.rsvps || []).some((x) => x.id === meId && x.status === "going"))
        .sort((a, b) => b.date.localeCompare(a.date)).map((e) => ({ id: e.id, title: e.title, date: e.date, clubs: calClubs(e).map((cid) => (roster.find((c) => c.id === cid) || {}).title).filter(Boolean) }));
      return jsonResponse({ activities }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
    }
    if (path === "/api/me/todo" && request.method === "GET") {
      const meId = await memberIdFromRequest();
      if (!meId) return jsonResponse({ error: "Not signed in" }, 401, corsHeaders);
      const today = new Date().toISOString().slice(0, 10), roster = await readClubRoster(env), mineClubs = [];
      for (const c of roster) if ((await readClubMemberIds(env, c.id)).includes(meId)) mineClubs.push(c.id);
      const title = (e) => calClubs(e).map((id) => (roster.find((c) => c.id === id) || {}).title).filter(Boolean).join(" × ");
      const all = (await readClubCal(env)).map((e) => calFor(e, meId)), next = [], unpaid = [], tbd = [];
      for (const e of all) {
        if (e.tbd) { if (calClubs(e).some((c) => mineClubs.includes(c)) && !(e.interest || []).some((i) => i.id === meId)) tbd.push({ id: e.id, title: e.title, clubTitle: title(e) }); continue; }
        if (!e.date || e.date < today) continue;
        const r = (e.rsvps || []).find((x) => x.id === meId);
        if (!r || r.status !== "going") continue;
        next.push({ id: e.id, title: e.title, date: e.date, time: e.time || "", place: e.place || "", clubTitle: title(e) });
        if (e.form && e.form.payment && !r.paid) unpaid.push({ id: e.id, title: e.title, date: e.date, amount: r.due > 0 ? `$${r.due}` : (e.form.payment || {}).amount || "" });
      }
      next.sort((a, b) => a.date.localeCompare(b.date) || String(a.time).localeCompare(String(b.time)));
      return jsonResponse({ next: next.slice(0, 3), unpaid: unpaid.slice(0, 5), tbd: tbd.slice(0, 5) }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
    }
    // ---- Squads became clubs: existing squad members log in on /#/stay and choose which of the four new clubs to stay in / join ----
    if (path === "/api/me/stay-clubs" && (request.method === "GET" || request.method === "POST")) {
      const meId = await memberIdFromRequest();
      const me = meId ? await readUser(env, meId) : null;
      if (!me) return jsonResponse({ error: "Please log in first" }, 401, corsHeaders);
      const roster = await readClubRoster(env), ids = Object.values(SQUAD_TO_CLUB);
      const had = await legacySquadClubsOf(env, me.id);
      if (request.method === "GET") {
        const pending = await pendingClubIdsFor(env, me.id);
        const options = [];
        for (const id of ids) { const c = roster.find((x) => x.id === id); if (c) options.push({ id, title: c.title, emoji: c.emoji || "", wasIn: had.includes(id), inClub: (await readClubMemberIds(env, id)).includes(me.id), pending: pending.includes(id) }); }
        return jsonResponse({ name: me.name, options, confirmedAt: me.stayConfirmedAt || 0 }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
      }
      let body; try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const want = new Set((Array.isArray(body.clubs) ? body.clubs : []).map(String).filter((id) => ids.includes(id) && roster.some((c) => c.id === id)));
      const joined = [], requested = [];
      for (const id of want) {
        const members = await readClubMemberIds(env, id);
        if (members.includes(me.id)) { joined.push(id); continue; }
        if (had.includes(id)) { await writeClubMemberIds(env, id, [...members, me.id]); joined.push(id); } // they were already in this group chat: no approval needed
        else if (!(await env.SITE_DATA.get(joinReqKey(id, me.id)))) { // a new club for them: the usual join request
          await env.SITE_DATA.put(joinReqKey(id, me.id), JSON.stringify({ at: Date.now() }));
          const club = roster.find((c) => c.id === id); if (club) notifyAdminOfJoinRequest(env, ctx, me, club);
          requested.push(id);
        }
      }
      me.stayConfirmedAt = Date.now(); me.stayChoices = [...want];
      await writeUser(env, me);
      const out = []; for (const id of joined) { const c = roster.find((x) => x.id === id); if (c) out.push({ id, title: c.title, link: c.signup || "" }); }
      return jsonResponse({ ok: true, joined: out, requested }, 200, corsHeaders);
    }
    // Admin "Needs you" counts (main admin): RSVPs awaiting approval, unpaid sign-ups, undated events people are keen on, squad members who haven't confirmed.
    if (path === "/api/admin/needs" && request.method === "GET") {
      const today = new Date().toISOString().slice(0, 10);
      let pendingRsvps = 0, unpaid = 0, tbdKeen = 0, stayTodo = 0;
      for (const e of await readClubCal(env)) {
        if (e.tbd) { if ((e.interest || []).length) tbdKeen++; continue; }
        if (!e.date || e.date < today) continue;
        for (const r of e.rsvps || []) { if (r.status === "pending") pendingRsvps++; else if (r.status === "going" && e.form && e.form.payment && !r.paid && !r.guest) unpaid++; }
      }
      const seen = new Set();
      for (const sid of Object.keys(SQUAD_TITLES)) for (const uid of await readSquadMemberIds(env, sid)) seen.add(uid);
      for (const uid of seen) { const u = await readUser(env, uid); if (u && !u.stayConfirmedAt) stayTodo++; }
      let stepsStuck = 0; try { if (await stepsEnsure(env)) stepsStuck = ((await env.DB.prepare("SELECT COUNT(*) AS n FROM step_participants q LEFT JOIN step_diag d ON d.user_id = q.user_id WHERE (d.ok = 0) OR (SELECT MAX(updated) FROM steps_daily WHERE user_id = q.user_id) IS NULL OR (SELECT MAX(updated) FROM steps_daily WHERE user_id = q.user_id) < ?").bind(Date.now() - 2 * 86400000).first()) || {}).n || 0; } catch {}
      let dupes = 0; try { const d = await findDupes(env); dupes = d.groups.length + d.maybe.length; } catch {}
      return jsonResponse({ pendingRsvps, unpaid, tbdKeen, stayTodo, stepsStuck, dupes }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
    }
    // ---- Steps challenge ----
    if (path === "/api/steps/public" && request.method === "GET") {
      if (!(await stepsEnsure(env))) return jsonResponse({ round: null, previous: [] }, 200, corsHeaders);
      const shown = await stepsPublished(env), admin = await isAdminRequest(env, request);
      if (!shown && !admin) return jsonResponse({ shown: false, hidden: true, round: null, previous: [], leaderboard: [] }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
      const pubData = await stepsPublicData(env), out = { ...pubData, shown, leaderboard: [] };
      if (pubData.round) {
        try {
          const rows = (await env.DB.prepare("SELECT q.user_id AS user_id, COALESCE(SUM(d.steps),0) AS s FROM step_participants q LEFT JOIN steps_daily d ON d.user_id = q.user_id AND d.day BETWEEN ? AND ? WHERE q.round_id = ? GROUP BY q.user_id ORDER BY s DESC LIMIT 8").bind(pubData.round.start, pubData.round.end, pubData.round.id).all()).results || [];
          for (const r of rows) { const u = await readUser(env, r.user_id); out.leaderboard.push({ name: u ? pubName(u.name, u.username) : "member", steps: r.s }); } // visitors see masked names
        } catch {}
        if (pubData.round.tracker === "stepup") out.leaderboard = (pubData.round.board || []).slice(0, 8); // StepUp challenges only ever show the uploaded StepUp numbers
        if (admin) out.signedUp = (await stepSignedUp(env, pubData.round.id)).map((x) => ({ name: x.name }));
      }
      return jsonResponse(out, 200, { ...corsHeaders, "Cache-Control": "no-store" });
    }
    if (path === "/api/me/steps" && (request.method === "GET" || request.method === "POST")) {
      const meId = await memberIdFromRequest();
      const me = meId ? await readUser(env, meId) : null;
      if (!me) return jsonResponse({ error: "Please log in first" }, 401, corsHeaders);
      if (!(await stepsEnsure(env))) return jsonResponse({ error: "Steps aren't available yet" }, 503, corsHeaders);
      const todayUtc = bmToronto(); // 'today' is the member's Toronto day (the UTC date flips at ~8pm and showed 0)
      if (request.method === "POST") return jsonResponse({ error: "Steps now come from the StepUp app: a leader uploads the standings" }, 410, corsHeaders);
      const shown = await stepsPublished(env), pub = shown || (await isAdminRequest(env, request)) ? await stepsPublicData(env) : { hidden: true, round: null, previous: [] }, round = pub.round;
      const out = { ...pub, shown, leader: (await readStepLeaders(env)).includes(me.id), mine: { round: 0, today: 0, lastSync: 0, rank: null, joined: false, source: "" }, leaderboard: [], pledges: [] };
      { const sr = await env.DB.prepare("SELECT goal FROM step_sources WHERE user_id = ?").bind(me.id).first().catch(() => null); out.mine.source = ""; out.mine.goal = (sr && sr.goal) || 10000; }
      { const dg = await env.DB.prepare("SELECT at, ok, msg FROM step_diag WHERE user_id = ?").bind(me.id).first().catch(() => null); out.mine.diag = dg ? { at: dg.at, ok: !!dg.ok, msg: dg.msg } : null; }
      const last = await env.DB.prepare("SELECT MAX(updated) AS u FROM steps_daily WHERE user_id = ?").bind(me.id).first(); out.mine.lastSync = (last && last.u) || 0;
      if (round) {
        const mineRow = await env.DB.prepare("SELECT answers, pay FROM step_participants WHERE round_id = ? AND user_id = ?").bind(round.id, me.id).first();
        out.mine.joined = !!mineRow; out.mine.formDone = !!(mineRow && mineRow.answers); out.mine.pay = mineRow ? stepPayRead(mineRow.pay) : null;
        const rows = (await env.DB.prepare("SELECT q.user_id AS user_id, COALESCE(SUM(d.steps),0) AS s FROM step_participants q LEFT JOIN steps_daily d ON d.user_id = q.user_id AND d.day BETWEEN ? AND ? WHERE q.round_id = ? GROUP BY q.user_id ORDER BY s DESC").bind(round.start, round.end, round.id).all()).results || [];
        const idx = rows.findIndex((r) => r.user_id === me.id);
        if (idx >= 0) { out.mine.round = rows[idx].s; out.mine.rank = idx + 1; }
        const td = await env.DB.prepare("SELECT steps FROM steps_daily WHERE user_id = ? AND day = ?").bind(me.id, todayUtc).first(); out.mine.today = (td && td.steps) || 0;
        for (const r of rows.slice(0, 30)) { const u = await readUser(env, r.user_id); out.leaderboard.push({ name: u ? pubName(u.name, u.username) : "member", u: u ? u.username || "" : "", steps: r.s, me: r.user_id === me.id }); }
        const pl = (await env.DB.prepare("SELECT id, name, user_id, per1000, cap FROM step_pledges WHERE round_id = ? ORDER BY at").bind(round.id).all()).results || [];
        out.pledges = pl.map((x) => ({ id: x.id, name: x.name, per1000: x.per1000, cap: x.cap, mine: x.user_id === me.id }));
        out.signedUp = (await stepSignedUp(env, round.id)).map((x) => ({ name: x.name, me: x.id === me.id }));
        if (round.tracker === "stepup") { Object.assign(out.mine, { round: 0, today: 0, rank: null, lastSync: 0 }); out.leaderboard = (round.board || []).slice(0, 30); } // StepUp challenges: nothing from the phone sync counts
      }
      return jsonResponse(out, 200, { ...corsHeaders, "Cache-Control": "no-store" });
    }
    if (path === "/api/me/leader" && request.method === "GET") { // what this member leads, for the "Club leader" button
      const meId = await memberIdFromRequest();
      if (!meId) return jsonResponse({ steps: false, clubs: [] }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
      const lead = await readClubLeaders(env), roster = await readClubRoster(env);
      const clubs = Object.keys(lead).filter((cid) => lead[cid] === meId).map((cid) => ({ id: cid, title: ((roster.find((c) => c.id === cid)) || {}).title || cid }));
      return jsonResponse({ steps: (await readStepLeaders(env)).includes(meId), clubs }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
    }
    if (path === "/api/me/steps/leader" && request.method === "GET") { // sign-ups, for the people the admin made Steps leaders (works even while the challenge is hidden)
      const meId = await memberIdFromRequest();
      if (!meId) return jsonResponse({ error: "Please log in first" }, 401, corsHeaders);
      if (!(await readStepLeaders(env)).includes(meId)) return jsonResponse({ error: "Only a Steps leader can see this" }, 403, corsHeaders);
      if (!(await stepsEnsure(env))) return jsonResponse({ error: "Steps aren't available yet" }, 503, corsHeaders);
      const rounds = (await readStepRounds(env)).sort((a, b) => b.start.localeCompare(a.start)).slice(0, 12), out = [], names = new Map(), contacts = new Map();
      for (const r of rounds) {
        const rows = (await env.DB.prepare("SELECT user_id, at, added, pay, answers FROM step_participants WHERE round_id = ? ORDER BY at DESC").bind(r.id).all()).results || [], people = [];
        for (const x of rows) {
          if (!names.has(x.user_id)) { const u = await readUser(env, x.user_id); names.set(x.user_id, u ? u.name || u.username || "Member" : null); contacts.set(x.user_id, u ? { username: u.username || "", phone: u.phone || "" } : {}); }
          if (!names.get(x.user_id)) continue;
          const p = stepPayRead(x.pay); let ans = null; try { ans = x.answers ? JSON.parse(x.answers) : null; } catch {}
          people.push({ ...(contacts.get(x.user_id) || {}), answers: ans, wa: !!(p && p.wa), name: names.get(x.user_id), at: x.at || 0, added: !!x.added, method: stepPayMethod(p), paid: !!(p && p.paid), claimed: !!(p && p.claimed), amount: p ? (p.paidAmount || p.total || null) : null });
        }
        const imp = r.tracker === "stepup" ? await readStepImport(env, r.id) : null;
        out.push({ id: r.id, title: r.title, start: r.start, end: r.end, fields: ((calWithComment(r.form) || {}).fields || []).map((q) => ({ id: q.id, label: String(q.label || "").replace(/<[^>]*>/g, "") })), tracker: r.tracker || "", board: imp ? { count: imp.rows.length, at: imp.at, by: imp.by || "" } : null, hasFee: !!(r.form && r.form.payment), pot: await stepPot(env, r), people });
      }
      return jsonResponse({ rounds: out }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
    }
    if (path === "/api/admin/steps-board" && request.method === "PUT") {
      if (!(await isAdminRequest(env, request))) return jsonResponse({ error: "Unauthorized" }, 401, corsHeaders);
      let b; try { b = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const round = (await readStepRounds(env)).find((r) => r.id === b.roundId);
      if (!round) return jsonResponse({ error: "Save the challenge first" }, 404, corsHeaders);
      if (b.undo === true) {
        const cur = await readStepImport(env, round.id);
        if (!cur.prev) return jsonResponse({ error: "There's no earlier upload to go back to" }, 400, corsHeaders);
        await env.SITE_DATA.put(`steps:board:${round.id}`, JSON.stringify({ ...cur.prev, prev: null })); _stepsPublicMemo = { at: 0, data: null };
        return jsonResponse({ ok: true, saved: cur.prev.rows.length }, 200, corsHeaders);
      }
      return jsonResponse({ ok: true, saved: await saveStepImport(env, round, b.rows, "Admin") }, 200, corsHeaders);
    }
    if (path === "/api/me/steps/board" && request.method === "PUT") { // a Steps leader brings over the latest StepUp export
      const meId = await memberIdFromRequest();
      if (!meId) return jsonResponse({ error: "Please log in first" }, 401, corsHeaders);
      if (!(await readStepLeaders(env)).includes(meId)) return jsonResponse({ error: "Only a Steps leader can do this" }, 403, corsHeaders);
      let b; try { b = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const round = (await readStepRounds(env)).find((r) => r.id === b.roundId && r.tracker === "stepup");
      if (!round) return jsonResponse({ error: "That challenge isn't counted in StepUp" }, 404, corsHeaders);
      if (!Array.isArray(b.rows) || !b.rows.length) return jsonResponse({ error: "No names and step counts to save" }, 400, corsHeaders);
      const u = await readUser(env, meId);
      return jsonResponse({ ok: true, saved: await saveStepImport(env, round, b.rows, (u && u.name) || "Steps leader") }, 200, corsHeaders);
    }
    if (path === "/api/admin/steps-board") return jsonResponse({ error: "Not found" }, 404, corsHeaders);
    if (path === "/api/admin/steps-leaders" && request.method === "PUT") {
      if (!(await isAdminRequest(env, request))) return jsonResponse({ error: "Unauthorized" }, 401, corsHeaders);
      let b; try { b = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const id = String(b.userId || ""), on = b.on === true; let list = await readStepLeaders(env);
      if (on) {
        if (!(await readUser(env, id))) return jsonResponse({ error: "Member not found" }, 404, corsHeaders);
        if (!list.includes(id)) { if (list.length >= 10) return jsonResponse({ error: "That's already 10 leaders" }, 400, corsHeaders); list.push(id); ctx.waitUntil(sendPushToUser(env, id, { title: "You're a Steps leader 👑", body: "You can now see who signed up for the steps challenge.", url: "/#/steps/leader" })); }
      } else list = list.filter((x) => x !== id);
      await env.SITE_DATA.put("steps:leaders", JSON.stringify(list));
      return jsonResponse({ ok: true, leaders: await stepLeaderList(env) }, 200, corsHeaders);
    }
    if (path === "/api/admin/steps-leaders") return jsonResponse({ error: "Not found" }, 404, corsHeaders);
    if (path === "/api/me/steps/join" && (request.method === "POST" || request.method === "DELETE")) {
      if (await stepsLocked(env, request)) return jsonResponse({ error: STEPS_HIDDEN_MSG }, 403, corsHeaders);
      const meId = await memberIdFromRequest();
      if (!meId) return jsonResponse({ error: "Please log in first" }, 401, corsHeaders);
      if (!(await stepsEnsure(env))) return jsonResponse({ error: "Steps aren't available yet" }, 503, corsHeaders);
      const round = (await stepsPublicData(env)).round;
      if (!round) return jsonResponse({ error: "There's no challenge right now" }, 400, corsHeaders);
      if (request.method === "DELETE") { const lp = await env.DB.prepare("SELECT pay FROM step_participants WHERE round_id = ? AND user_id = ?").bind(round.id, meId).first(); if (lp && (stepPayRead(lp.pay) || {}).paid) return jsonResponse({ error: "You've already paid — message an admin if you need to leave" }, 400, corsHeaders); await env.DB.prepare("DELETE FROM step_participants WHERE round_id = ? AND user_id = ?").bind(round.id, meId).run(); _stepsPublicMemo = { at: 0, data: null }; return jsonResponse({ ok: true }, 200, corsHeaders); }
      if (round.status === "finished") return jsonResponse({ error: "This challenge has finished" }, 400, corsHeaders);
      if (round.mode === "invite" && !(await env.DB.prepare("SELECT 1 AS x FROM step_participants WHERE round_id = ? AND user_id = ?").bind(round.id, meId).first())) return jsonResponse({ error: "This challenge is invite-only — ask an admin to add you" }, 403, corsHeaders);
      if (!(await env.DB.prepare("SELECT 1 AS x FROM step_participants WHERE round_id = ? AND user_id = ?").bind(round.id, meId).first())) { // new sign-ups only
        if (round.form && round.form.rsvpBy && bmToronto() > round.form.rsvpBy) return jsonResponse({ error: "Sign-ups for this challenge have closed" }, 400, corsHeaders);
        if (round.capacity && ((await env.DB.prepare("SELECT COUNT(*) AS n FROM step_participants WHERE round_id = ?").bind(round.id).first()) || {}).n >= round.capacity) return jsonResponse({ error: "This challenge is full" }, 400, corsHeaders);
      }
      let answers = null, payRec = null;
      if (round.form) { // the admin's sign-up form must be filled in (required questions enforced here, not just on screen)
        let jb = {}; try { jb = await request.json(); } catch {}
        if (!jb || !jb.answers) return jsonResponse({ error: "Please fill in the sign-up form to join (refresh the page if you don't see it)" }, 400, corsHeaders);
        const su = await readUser(env, meId), sPhone = su && !su.phone ? sanitizePhone(jb.phone) : "", sEmail = su && !okEmail(su.email) ? okEmail(jb.email) : "";
        if (su && (sPhone || sEmail)) { if (sPhone) su.phone = sPhone; if (sEmail) su.email = sEmail; await writeUser(env, su); }
        if (round.form.needPhone && su && !su.phone) return jsonResponse({ error: "This challenge needs your phone / WhatsApp number — we coordinate it in a WhatsApp group" }, 400, corsHeaders);
        if (su && !su.phone && !okEmail(su.email)) return jsonResponse({ error: "Please add a phone number or an email so organizers can reach you" }, 400, corsHeaders);
        const chk = checkCalAnswers(round.form, calMeFill(round.form, jb.answers, su)); if (chk.error) return jsonResponse({ error: chk.error }, 400, corsHeaders);
        answers = JSON.stringify(chk.answers);
        if (round.form.payment) {
          const had = await env.DB.prepare("SELECT pay FROM step_participants WHERE round_id = ? AND user_id = ?").bind(round.id, meId).first(), prev = had ? stepPayRead(had.pay) : null;
          if (!(prev && prev.paid)) { // the price is always worked out here, never taken from the browser
            const sel = calAddonSelection(round.form, jb.addons, chk.answers), byCard = jb.payHow === "card" && round.cardPay && sel.total >= 0.5;
            if (round.payEt === false && !byCard && sel.total >= 0.5 && round.cardPay) return jsonResponse({ error: "This challenge is paid by card / Apple Pay / Google Pay" }, 400, corsHeaders);
            const pic = jb.receipt ? receiptRead(jb.receipt) : null; if (jb.receipt && !pic) return jsonResponse({ error: "That picture couldn't be read. Please try another screenshot (JPG or PNG).", needReceipt: true }, 400, corsHeaders);
            if (!byCard && !pic && !(prev && prev.receipt) && (sel.total > 0 || (sel.total == null && round.form.payment.required))) return jsonResponse({ error: RECEIPT_MSG, needReceipt: true }, 400, corsHeaders);
            const rid = pic ? await receiptSave(env, `steps:${round.id}`, meId, pic) : (prev && prev.receipt) || "";
            payRec = JSON.stringify({ total: sel.total, addons: sel.ids, claimed: !!rid, ...(rid ? { claimedAt: Date.now(), receipt: rid } : {}), paid: false, method: byCard ? "card" : "etransfer" });
          }
        }
      }
      await env.DB.prepare("INSERT INTO step_participants (round_id, user_id, at, added, answers, pay) VALUES (?, ?, ?, 0, ?, ?) ON CONFLICT(round_id, user_id) DO UPDATE SET answers = COALESCE(excluded.answers, step_participants.answers), pay = COALESCE(excluded.pay, step_participants.pay)").bind(round.id, meId, Date.now(), answers, payRec).run();
      _stepsPublicMemo = { at: 0, data: null };
      return jsonResponse({ ok: true }, 200, corsHeaders);
    }
    if (path === "/api/me/steps/receipt" && request.method === "POST") { // signed up already, paying by e-Transfer now
      const meId = await memberIdFromRequest(), round = meId && (await stepsEnsure(env)) ? (await stepsPublicData(env)).round : null, row = round ? await env.DB.prepare("SELECT pay FROM step_participants WHERE round_id = ? AND user_id = ?").bind(round.id, meId).first() : null;
      if (!row) return jsonResponse({ error: "Sign up for the challenge first" }, 403, corsHeaders);
      const rec = stepPayRead(row.pay) || {}; if (rec.paid) return jsonResponse({ error: "You're already marked as paid" }, 400, corsHeaders);
      let b = {}; try { b = await request.json(); } catch {} const pic = receiptRead(b.receipt); if (!pic) return jsonResponse({ error: "That picture couldn't be read. Please try another screenshot (JPG or PNG)." }, 400, corsHeaders);
      Object.assign(rec, { claimed: true, claimedAt: Date.now(), method: "etransfer", receipt: await receiptSave(env, `steps:${round.id}`, meId, pic) });
      await env.DB.prepare("UPDATE step_participants SET pay = ? WHERE round_id = ? AND user_id = ?").bind(JSON.stringify(rec), round.id, meId).run(); _stepsPublicMemo = { at: 0, data: null };
      return jsonResponse({ ok: true }, 200, corsHeaders);
    }
    if (path === "/api/me/steps/checkout" && request.method === "POST") { // card / Apple Pay / Google Pay for the challenge fee (same Stripe checkout as events)
      if (await stepsLocked(env, request)) return jsonResponse({ error: STEPS_HIDDEN_MSG }, 403, corsHeaders);
      const meId = await memberIdFromRequest();
      const me = meId ? await readUser(env, meId) : null;
      if (!me) return jsonResponse({ error: "Please log in first" }, 401, corsHeaders);
      if (!stripeOn(env)) return jsonResponse({ error: "Card payments aren't switched on yet" }, 503, corsHeaders);
      if (!(await stepsEnsure(env))) return jsonResponse({ error: "Steps aren't available yet" }, 503, corsHeaders);
      const round = (await stepsPublicData(env)).round, row = round ? await env.DB.prepare("SELECT pay FROM step_participants WHERE round_id = ? AND user_id = ?").bind(round.id, me.id).first() : null, rec = row ? stepPayRead(row.pay) : null;
      if (!rec) return jsonResponse({ error: "Sign up for the challenge first" }, 403, corsHeaders);
      if (!round.cardPay) return jsonResponse({ error: "This challenge is paid by e-Transfer" }, 400, corsHeaders);
      if (rec.paid) return jsonResponse({ error: "You're already marked as paid" }, 400, corsHeaders);
      const total = Number(rec.total);
      if (!Number.isFinite(total) || total < 0.5 || total > 5000) return jsonResponse({ error: "There's no card amount — use the payment details instead" }, 400, corsHeaders);
      if (rec.method !== "card") { rec.method = "card"; await env.DB.prepare("UPDATE step_participants SET pay = ? WHERE round_id = ? AND user_id = ?").bind(JSON.stringify(rec), round.id, me.id).run(); }
      const cs = await calStripeSession(env, { id: "steps:" + round.id, title: round.title, backHash: "#/steps" }, me.id, me.name, total);
      if (!cs) return jsonResponse({ error: "Couldn't open the card form — please try again" }, 502, corsHeaders);
      return jsonResponse({ ok: true, clientSecret: cs, pk: env.STRIPE_PUBLISHABLE_KEY || "" }, 200, corsHeaders);
    }
    if (path === "/api/admin/step-participants/paid" && request.method === "POST") {
      if (!(await stepsEnsure(env))) return jsonResponse({ error: "No database attached" }, 503, corsHeaders);
      let b; try { b = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const row = await env.DB.prepare("SELECT pay FROM step_participants WHERE round_id = ? AND user_id = ?").bind(String(b.roundId), String(b.userId)).first();
      if (!row) return jsonResponse({ error: "Not in this challenge" }, 404, corsHeaders);
      const rec = stepPayRead(row.pay) || { total: null, addons: [], claimed: false };
      const vol = b.volunteer === true; rec.paid = b.paid === true || vol; delete rec.volunteer; if (rec.paid) { rec.paidVia = vol ? "volunteer" : "admin"; rec.paidAt = Date.now(); if (vol) { rec.volunteer = Date.now(); rec.paidAmount = 0; delete rec.claimed; } } else { delete rec.paidVia; delete rec.paidAmount; delete rec.paidAt; }
      rec.log = [...(Array.isArray(rec.log) ? rec.log : []), { at: Date.now(), what: vol ? "You marked her as a volunteer — fee waived" : rec.paid ? "You marked it paid" : "You marked it not paid" }].slice(-30);
      _stepsPublicMemo = { at: 0, data: null };
      await env.DB.prepare("UPDATE step_participants SET pay = ? WHERE round_id = ? AND user_id = ?").bind(JSON.stringify(rec), String(b.roundId), String(b.userId)).run();
      return jsonResponse({ ok: true }, 200, corsHeaders);
    }
    if (path === "/api/admin/step-participants/wa" && request.method === "POST") {
      if (!(await stepsEnsure(env))) return jsonResponse({ error: "No database attached" }, 503, corsHeaders);
      let b; try { b = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const row = await env.DB.prepare("SELECT pay FROM step_participants WHERE round_id = ? AND user_id = ?").bind(String(b.roundId), String(b.userId)).first();
      if (!row) return jsonResponse({ error: "Not in this challenge" }, 404, corsHeaders);
      const rec = stepPayRead(row.pay) || {};
      if (b.on === true) rec.wa = Date.now(); else delete rec.wa;
      rec.log = [...(Array.isArray(rec.log) ? rec.log : []), { at: Date.now(), what: b.on === true ? "You added her to the WhatsApp group" : "You unticked the WhatsApp group" }].slice(-30);
      await env.DB.prepare("UPDATE step_participants SET pay = ? WHERE round_id = ? AND user_id = ?").bind(JSON.stringify(rec), String(b.roundId), String(b.userId)).run();
      return jsonResponse({ ok: true }, 200, corsHeaders);
    }
    if (path === "/api/me/steps/history" && request.method === "GET") { // last 7 days for me, or for anyone in the current challenge (signed-in members only)
      if (await stepsLocked(env, request)) return jsonResponse({ error: STEPS_HIDDEN_MSG }, 403, corsHeaders);
      const meId = await memberIdFromRequest();
      const me = meId ? await readUser(env, meId) : null;
      if (!me) return jsonResponse({ error: "Please log in first" }, 401, corsHeaders);
      if (!(await stepsEnsure(env))) return jsonResponse({ error: "Steps aren't available yet" }, 503, corsHeaders);
      const want = String(url.searchParams.get("u") || "").trim().toLowerCase();
      let target = me;
      if (want && want !== String(me.username || "").toLowerCase()) {
        const tid = await findUserIdByUsername(env, want); const tu = tid ? await readUser(env, tid) : null;
        if (!tu) return jsonResponse({ error: "Not found" }, 404, corsHeaders);
        const pub = await stepsPublicData(env), round = pub.round;
        const inRound = round && (await env.DB.prepare("SELECT 1 AS x FROM step_participants WHERE round_id = ? AND user_id = ?").bind(round.id, tu.id).first());
        if (!inRound) return jsonResponse({ error: "Only people in the current challenge can be viewed" }, 403, corsHeaders);
        target = tu;
      }
      const days = [], mo = String(url.searchParams.get("month") || "");
      if (/^\d{4}-\d{2}$/.test(mo)) { // a whole month: from October 2026 up to next month only
        const now = bmToronto(), [ny, nm] = now.split("-").map(Number), next = `${nm === 12 ? ny + 1 : ny}-${String(nm === 12 ? 1 : nm + 1).padStart(2, "0")}`;
        if (mo < "2026-10" || mo > next) return jsonResponse({ error: "That month isn't available" }, 400, corsHeaders);
        const [y, m] = mo.split("-").map(Number), n = new Date(Date.UTC(y, m, 0)).getUTCDate();
        for (let d = 1; d <= n; d++) days.push(`${mo}-${String(d).padStart(2, "0")}`);
      } else for (let i = 6; i >= 0; i--) days.push(bmToronto(new Date(Date.now() - i * 86400000)));
      const rows = (await env.DB.prepare("SELECT day, steps FROM steps_daily WHERE user_id = ? AND day BETWEEN ? AND ?").bind(target.id, days[0], days[days.length - 1]).all()).results || [];
      const by = {}; for (const r of rows) by[r.day] = r.steps;
      const sr = await env.DB.prepare("SELECT source FROM step_sources WHERE user_id = ?").bind(target.id).first();
      return jsonResponse({ name: target.id === me.id ? "You" : pubName(target.name, target.username), me: target.id === me.id, month: /^\d{4}-\d{2}$/.test(mo) ? mo : "", today: bmToronto(), source: (sr && sr.source) || "", days: days.map((d) => ({ day: d, steps: by[d] || 0 })) }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
    }
    if (path === "/api/me/badminton/checkin" && request.method === "POST") { // check-in from Settings: needs the badminton password (the one on the iPad kiosk), so it only happens when the admin allows it
      const meId = await memberIdFromRequest();
      const me = meId ? await readUser(env, meId) : null;
      if (!me) return jsonResponse({ error: "Please log in first" }, 401, corsHeaders);
      if (!ideaRateOk((request.headers.get("CF-Connecting-IP") || "x") + ":bmci")) return jsonResponse({ error: "Too many tries — wait a minute" }, 429, corsHeaders);
      let b; try { b = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      if (!(await bmKioskOk(env, b.password))) return jsonResponse({ error: "That password isn't right — ask the admin" }, 403, corsHeaders);
      if (!(await bmEnsure(env))) return jsonResponse({ error: "Badminton isn't available yet" }, 503, corsHeaders);
      const row = await env.DB.prepare("SELECT id FROM bm_players WHERE uid = ?").bind(me.id).first();
      if (!row && !(await readClubMemberIds(env, "club-badminton")).includes(me.id)) return jsonResponse({ error: "Join the Badminton club first" }, 403, corsHeaders);
      const pl = await bmPlayerFor(env, me), day = bmToronto(), present = b.undo ? false : true;
      await env.DB.prepare("INSERT OR REPLACE INTO bm_attendance (id, day, data) VALUES (?, ?, ?)").bind(`${pl.id}:${day}`, day, JSON.stringify({ id: `${pl.id}:${day}`, player_id: pl.id, session_date: day, present })).run();
      return jsonResponse({ ok: true, checkedIn: present, day }, 200, corsHeaders);
    }
    if (path === "/api/me/steps/goal" && request.method === "POST") { // personal daily goal
      const meId = await memberIdFromRequest();
      if (!meId) return jsonResponse({ error: "Please log in first" }, 401, corsHeaders);
      let b; try { b = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const goal = Math.round(Number(b.goal)); if (!Number.isFinite(goal) || goal < 500 || goal > 60000) return jsonResponse({ error: "Pick a goal between 500 and 60,000 steps" }, 400, corsHeaders);
      if (!(await stepsEnsure(env))) return jsonResponse({ error: "Steps aren't available yet" }, 503, corsHeaders);
      await env.DB.prepare("INSERT INTO step_sources (user_id, source, at, goal) VALUES (?, '', ?, ?) ON CONFLICT(user_id) DO UPDATE SET goal = excluded.goal").bind(meId, Date.now(), goal).run();
      return jsonResponse({ ok: true, goal }, 200, corsHeaders);
    }
    if (path === "/api/me/steps/pledge" && (request.method === "POST" || request.method === "DELETE")) {
      if (await stepsLocked(env, request)) return jsonResponse({ error: STEPS_HIDDEN_MSG }, 403, corsHeaders);
      const meId = await memberIdFromRequest();
      const me = meId ? await readUser(env, meId) : null;
      if (!me) return jsonResponse({ error: "Please log in first" }, 401, corsHeaders);
      if (!(await stepsEnsure(env))) return jsonResponse({ error: "Steps aren't available yet" }, 503, corsHeaders);
      const round = (await stepsPublicData(env)).round;
      if (!round || round.status === "finished") return jsonResponse({ error: "There's no open round to pledge to" }, 400, corsHeaders);
      await env.DB.prepare("DELETE FROM step_pledges WHERE round_id = ? AND user_id = ?").bind(round.id, me.id).run();
      if (request.method === "POST") {
        let b; try { b = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
        const per1000 = Math.round(Number(b.per1000) * 100) / 100, cap = b.cap === "" || b.cap == null ? null : Math.round(Number(b.cap) * 100) / 100;
        if (!Number.isFinite(per1000) || per1000 <= 0 || per1000 > 25) return jsonResponse({ error: "Pledge between $0.01 and $25 per 1,000 steps" }, 400, corsHeaders);
        if (cap !== null && (!Number.isFinite(cap) || cap <= 0 || cap > 5000)) return jsonResponse({ error: "The maximum must be between $1 and $5,000" }, 400, corsHeaders);
        await env.DB.prepare("INSERT INTO step_pledges (id, round_id, name, user_id, per1000, cap, at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(crypto.randomUUID(), round.id, firstNameOnly(me.name), me.id, per1000, cap, Date.now()).run();
      }
      _stepsPublicMemo = { at: 0, data: null };
      return jsonResponse({ ok: true }, 200, corsHeaders);
    }
    if (path === "/api/admin/steps" && request.method === "GET") {
      if (!(await stepsEnsure(env))) return jsonResponse({ error: "No database attached" }, 503, corsHeaders);
      const rounds = (await readStepRounds(env)).sort((a, b) => b.start.localeCompare(a.start)), out = [];
      for (const r of rounds) out.push({ ...r, imported: await readStepImport(env, r.id), pot: await stepPot(env, r), ...(await stepRoundTotals(env, r)), pledgeList: ((await env.DB.prepare("SELECT id, name, per1000, cap, user_id FROM step_pledges WHERE round_id = ? ORDER BY at").bind(r.id).all()).results || []).map((x) => ({ id: x.id, name: x.name, per1000: x.per1000, cap: x.cap, member: !!x.user_id })),
        participantList: await (async () => { const rows = (await env.DB.prepare("SELECT q.user_id AS user_id, q.added AS added, MAX(q.at) AS at, MAX(q.answers) AS answers, MAX(q.pay) AS pay, COALESCE(SUM(d.steps),0) AS s FROM step_participants q LEFT JOIN steps_daily d ON d.user_id = q.user_id AND d.day BETWEEN ? AND ? WHERE q.round_id = ? GROUP BY q.user_id ORDER BY s DESC").bind(r.start, r.end, r.id).all()).results || [], list = []; for (const x of rows) { const u = await readUser(env, x.user_id); const sr = await env.DB.prepare("SELECT source FROM step_sources WHERE user_id = ?").bind(x.user_id).first(), lu = await env.DB.prepare("SELECT MAX(updated) AS u FROM steps_daily WHERE user_id = ?").bind(x.user_id).first(), dg = await env.DB.prepare("SELECT at, ok, msg FROM step_diag WHERE user_id = ?").bind(x.user_id).first().catch(() => null); list.push({ id: x.user_id, name: u ? u.name : "(deleted)", username: u ? u.username : "", phone: u ? u.phone || "" : "", answers: (() => { try { return x.answers ? JSON.parse(x.answers) : null; } catch { return null; } })(), pay: stepPayRead(x.pay), joined: x.at || 0, steps: x.s, added: !!x.added, source: (sr && sr.source) || "", lastSync: (lu && lu.u) || 0, diag: dg ? { at: dg.at, ok: !!dg.ok, msg: dg.msg } : null }); } return list; })() });
      return jsonResponse({ rounds: out, shown: await stepsPublished(env), leaders: await stepLeaderList(env) }, 200, corsHeaders);
    }
    if (path === "/api/admin/step-rounds/visibility" && request.method === "PUT") {
      if (!(await isAdminRequest(env, request))) return jsonResponse({ error: "Unauthorized" }, 401, corsHeaders);
      let b; try { b = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      if (typeof b.shown !== "boolean") return jsonResponse({ error: "Invalid request" }, 400, corsHeaders);
      await env.SITE_DATA.put("steps:public", b.shown ? "1" : "0");
      return jsonResponse({ ok: true, shown: b.shown }, 200, corsHeaders);
    }
    if (path === "/api/admin/step-rounds/visibility") return jsonResponse({ error: "Not found" }, 404, corsHeaders);
    if (path === "/api/admin/step-rounds" && request.method === "PUT") {
      let b; try { b = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const before = await readStepRounds(env);
      const rounds = (Array.isArray(b.rounds) ? b.rounds : []).slice(0, 60).map((r) => cleanStepRound(r && { ...r, ...(r.form === undefined ? { form: (before.find((x) => x.id === r.id) || {}).form } : {}), ...(r.payCard === undefined ? { payCard: (before.find((x) => x.id === r.id) || {}).payCard } : {}), ...(r.payEt === undefined ? { payEt: (before.find((x) => x.id === r.id) || {}).payEt } : {}), ...(r.capacity === undefined ? { capacity: (before.find((x) => x.id === r.id) || {}).capacity } : {}), ...(r.tracker === undefined ? { tracker: (before.find((x) => x.id === r.id) || {}).tracker } : {}), ...(r.trackerLink === undefined ? { trackerLink: (before.find((x) => x.id === r.id) || {}).trackerLink } : {}) }));
      if (rounds.some((r) => !r)) return jsonResponse({ error: "Every round needs a start date and an end date after it" }, 400, corsHeaders);
      await env.SITE_DATA.put(STEP_ROUNDS_KEY, JSON.stringify(rounds)); _stepsPublicMemo = { at: 0, data: null };
      return jsonResponse({ ok: true, rounds }, 200, corsHeaders);
    }
    if (path === "/api/admin/step-pledges" && request.method === "POST") {
      if (!(await stepsEnsure(env))) return jsonResponse({ error: "No database attached" }, 503, corsHeaders);
      let b; try { b = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const per1000 = Math.round(Number(b.per1000) * 100) / 100, cap = b.cap === "" || b.cap == null ? null : Math.round(Number(b.cap) * 100) / 100;
      if (!(await readStepRounds(env)).some((r) => r.id === b.roundId) || !Number.isFinite(per1000) || per1000 <= 0 || per1000 > 100 || (cap !== null && !(cap > 0))) return jsonResponse({ error: "Check the round and amounts" }, 400, corsHeaders);
      await env.DB.prepare("INSERT INTO step_pledges (id, round_id, name, user_id, per1000, cap, at) VALUES (?, ?, ?, NULL, ?, ?, ?)").bind(crypto.randomUUID(), String(b.roundId), cleanCalText(b.name, 40) || "Sponsor", per1000, cap, Date.now()).run();
      _stepsPublicMemo = { at: 0, data: null };
      return jsonResponse({ ok: true }, 201, corsHeaders);
    }
    if (path === "/api/admin/step-participants" && request.method === "POST") {
      if (!(await stepsEnsure(env))) return jsonResponse({ error: "No database attached" }, 503, corsHeaders);
      let b; try { b = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const round = (await readStepRounds(env)).find((r) => r.id === b.roundId); if (!round) return jsonResponse({ error: "Unknown challenge" }, 404, corsHeaders);
      let ids = (Array.isArray(b.userIds) ? b.userIds : []).map(String);
      if (b.clubId) ids = ids.concat(await readClubMemberIds(env, String(b.clubId)));
      if (b.everyone) ids = ids.concat((await listAllUsers(env)).map((u) => u.id));
      ids = [...new Set(ids)].slice(0, 1000);
      const existing = new Set(((await env.DB.prepare("SELECT user_id FROM step_participants WHERE round_id = ?").bind(round.id).all()).results || []).map((x) => x.user_id)), added = [];
      const stmts = []; for (const id of ids) { if (existing.has(id)) continue; if (!(await readUser(env, id))) continue; added.push(id); stmts.push(env.DB.prepare("INSERT OR IGNORE INTO step_participants (round_id, user_id, at, added) VALUES (?, ?, ?, 1)").bind(round.id, id, Date.now())); }
      for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
      _stepsPublicMemo = { at: 0, data: null };
      if (b.notify !== false && (await stepsPublished(env))) for (const id of added.slice(0, 200)) ctx.waitUntil(sendPushToUser(env, id, { title: "You're in the challenge! 👟", body: `You were added to ${round.title}. Open 4DS to connect your steps.`, url: "/#/steps", cat: "events" }).catch(() => {}));
      return jsonResponse({ ok: true, added: added.length }, 200, corsHeaders);
    }
    const stepPartDel = path.match(/^\/api\/admin\/step-participants\/([^/]+)\/([^/]+)\/?$/);
    if (stepPartDel && request.method === "DELETE") {
      if (!(await stepsEnsure(env))) return jsonResponse({ error: "No database attached" }, 503, corsHeaders);
      await env.DB.prepare("DELETE FROM step_participants WHERE round_id = ? AND user_id = ?").bind(decodeURIComponent(stepPartDel[1]), decodeURIComponent(stepPartDel[2])).run(); _stepsPublicMemo = { at: 0, data: null };
      return jsonResponse({ ok: true }, 200, corsHeaders);
    }
    const stepPledgeDel = path.match(/^\/api\/admin\/step-pledges\/([^/]+)\/?$/);
    if (stepPledgeDel && request.method === "DELETE") {
      if (!(await stepsEnsure(env))) return jsonResponse({ error: "No database attached" }, 503, corsHeaders);
      await env.DB.prepare("DELETE FROM step_pledges WHERE id = ?").bind(decodeURIComponent(stepPledgeDel[1])).run(); _stepsPublicMemo = { at: 0, data: null };
      return jsonResponse({ ok: true }, 200, corsHeaders);
    }
    // ---- Badminton import (main admin): one-time move of the old site's tables. Replaces what's stored; players are matched to 4DS accounts by phone number. ----
    if (path === "/api/admin/badminton/import" && request.method === "POST") {
      if (!(await bmEnsure(env))) return jsonResponse({ error: "No database attached" }, 503, corsHeaders);
      let body; try { body = await request.json(); } catch { return jsonResponse({ error: "That file isn't valid" }, 400, corsHeaders); }
      const counts = {}, now = Date.now();
      for (const [key, table] of Object.entries(BM_TABLES)) {
        const rows = Array.isArray(body[key]) ? body[key] : null;
        if (!rows) { counts[key] = null; continue; } // table not in the file: leave what's stored
        const prepared = [];
        for (let i = 0; i < rows.length; i++) {
          const r = rows[i]; if (!r || typeof r !== "object") continue;
          const id = await bmRowId(table, r, i);
          if (key === "players") { const { pin, ...safe } = r; prepared.push(env.DB.prepare("INSERT OR REPLACE INTO bm_players (id, uid, data) VALUES (?, (SELECT uid FROM bm_players WHERE id = ?), ?)").bind(id, id, JSON.stringify(safe))); } // (a PIN, if the file had one, is never stored)
          else prepared.push(env.DB.prepare(`INSERT OR REPLACE INTO ${table} (id, day, data) VALUES (?, ?, ?)`).bind(id, bmDay(r), JSON.stringify(r)));
        }
        if (key !== "players") await env.DB.prepare(`DELETE FROM ${table}`).run();
        for (let i = 0; i < prepared.length; i += 50) await env.DB.batch(prepared.slice(i, i + 50));
        counts[key] = prepared.length;
      }
      await env.DB.prepare("INSERT OR REPLACE INTO bm_meta (k, v) VALUES ('imported_at', ?)").bind(String(now)).run();
      // Match players to 4DS accounts by phone number (last 10 digits).
      const byPhone = new Map(); for (const u of await listAllUsers(env)) { const d = bmDigits(u.phone); if (d.length >= 7) byPhone.set(d, u); }
      const pl = (await env.DB.prepare("SELECT id, uid, data FROM bm_players").all()).results || [], matched = [], unmatched = [], stmts = [];
      for (const r of pl) { let d; try { d = JSON.parse(r.data); } catch { continue; } const u = byPhone.get(bmDigits(d.phone || d.username)); if (u) { matched.push(d.full_name || d.name); if (r.uid !== u.id) stmts.push(env.DB.prepare("UPDATE bm_players SET uid = ? WHERE id = ?").bind(u.id, r.id)); } else if (!r.uid) unmatched.push(d.full_name || d.name || r.id); }
      for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
      return jsonResponse({ ok: true, counts, matched: matched.length, unmatched }, 200, corsHeaders);
    }
    // Admin: who was in a squad and has / hasn't confirmed yet (to chase on WhatsApp)
    // A member logs out: invalidate their token on the server too (clearing it in the browser alone left it valid).
    if (path === "/api/logout" && request.method === "POST") {
      const authHeader = request.headers.get("Authorization") || "";
      const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
      if (token) await env.SITE_DATA.delete(`membersession:${token}`);
      return jsonResponse({ ok: true }, 200, corsHeaders);
    }
    // A member confirms (or enters) their own phone number — asked once at sign-in, saved to their profile for the admins.
    if (path === "/api/me/phone" && request.method === "POST") {
      const meId = await memberIdFromRequest();
      const me = meId ? await readUser(env, meId) : null;
      if (!me) return jsonResponse({ error: "Not signed in" }, 401, corsHeaders);
      let body;
      try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      // phone OR email (at least one): how organizers reach the member
      const phone = sanitizePhone(body.phone), email = okEmail(body.email);
      if (body.phone && String(body.phone).trim() && !phone) return jsonResponse({ error: "That doesn't look like a phone number — please include the area code." }, 400, corsHeaders);
      if (body.email && String(body.email).trim() && !email) return jsonResponse({ error: "Please check the email address" }, 400, corsHeaders);
      if (!phone && !email) return jsonResponse({ error: "Please add a phone number or an email" }, 400, corsHeaders);
      if (phone) me.phone = phone;
      if (email) me.email = email;
      me.phoneConfirmedAt = Date.now();
      await writeUser(env, me);
      return jsonResponse({ ok: true, phone: me.phone || "", email: okEmail(me.email) }, 200, corsHeaders);
    }
    if (path === "/api/me/notices/ack" && request.method === "POST") {
      const meId = await memberIdFromRequest();
      if (!meId) return jsonResponse({ error: "Not signed in" }, 401, corsHeaders);
      await env.SITE_DATA.delete(`notice:${meId}`);
      return jsonResponse({ ok: true }, 200, corsHeaders);
    }
    const joinReqMatch = path.match(/^\/api\/clubs\/([^/]+)\/join-request\/?$/);
    if (joinReqMatch && request.method === "POST") {
      const meId = await memberIdFromRequest();
      const me = meId ? await readUser(env, meId) : null;
      if (!me) return jsonResponse({ error: "Sign in to request to join a club" }, 401, corsHeaders);
      const clubId = decodeURIComponent(joinReqMatch[1]);
      let jb = {}; try { jb = await request.json(); } catch {}
      const why = String((jb && jb.why) || "").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, " ").trim().slice(0, 500);
      if (why.length < 3) return jsonResponse({ error: "Tell us why you like this club" }, 400, corsHeaders);
      if (!jb || jb.commit !== true) return jsonResponse({ error: "Please confirm you can commit for the next month" }, 400, corsHeaders);
      const club = (await readClubRoster(env)).find((c) => c.id === clubId);
      if (!club) return jsonResponse({ error: "Unknown club" }, 404, corsHeaders);
      if ((await readClubMemberIds(env, clubId)).includes(me.id)) return jsonResponse({ error: "You're already in this club" }, 409, corsHeaders);
      const pending = await pendingClubIdsFor(env, me.id);
      if (pending.includes(clubId)) return jsonResponse({ ok: true, pending }, 200, corsHeaders);
      if (pending.length >= JOIN_REQUESTS_MAX_PENDING_PER_PERSON) return jsonResponse({ error: "You have several requests waiting already — please wait for an admin to answer them" }, 429, corsHeaders);
      await env.SITE_DATA.put(joinReqKey(clubId, me.id), JSON.stringify({ at: Date.now(), why, commit: true }));
      notifyAdminOfJoinRequest(env, ctx, me, club, { why, commit: true });
      return jsonResponse({ ok: true, pending: [...pending, clubId] }, 201, corsHeaders);
    }
    // A member leaves a club themselves (their profile and other clubs stay).
    const leaveClubMatch = path.match(/^\/api\/clubs\/([^/]+)\/leave\/?$/);
    if (leaveClubMatch && request.method === "POST") {
      const meId = await memberIdFromRequest();
      if (!meId) return jsonResponse({ error: "Sign in first" }, 401, corsHeaders);
      const clubId = decodeURIComponent(leaveClubMatch[1]);
      const ids = await readClubMemberIds(env, clubId);
      if (!ids.includes(meId)) return jsonResponse({ ok: true, clubs: await allClubIdsContaining(env, meId) }, 200, corsHeaders);
      await writeClubMemberIds(env, clubId, ids.filter((id) => id !== meId));
      return jsonResponse({ ok: true, clubs: await allClubIdsContaining(env, meId) }, 200, corsHeaders);
    }


    // ---- Auth helpers ----

    const getSessionToken = (req) => {
      const cookie = req.headers.get("Cookie") || "";
      const match = cookie.match(/(?:^|;\s*)session=([^;]+)/);
      return match ? match[1] : null;
    };

    const isValidSession = async (token) => {
      if (!token) return false;
      const raw = await env.SITE_DATA.get(`session:${token}`);
      if (!raw) return false;
      try {
        const session = JSON.parse(raw);
        if (session.expiresAt && Date.now() > session.expiresAt) {
          await env.SITE_DATA.delete(`session:${token}`);
          return false;
        }
        return true;
      } catch {
        return false;
      }
    };

    const createSession = async () => {
      const token =
        typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : Math.random().toString(36).slice(2) + Date.now().toString(36);
      const session = {
        expiresAt: Date.now() + SESSION_TTL * 1000,
        createdAt: Date.now(),
      };
      await env.SITE_DATA.put(
        `session:${token}`,
        JSON.stringify(session),
        { expirationTtl: SESSION_TTL }
      );
      return token;
    };

    const setSessionCookie = (token) => {
      return `session=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_TTL}`;
    };

    const clearSessionCookie = () => {
      return "session=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0";
    };

    // ---- Login ----

    if (path === "/login" && request.method === "POST") {
      // Fail closed: if the ADMIN_PASSWORD secret is not configured, never grant a session.
      if (!ADMIN_PASSWORD) {
        const headers = new Headers(corsHeaders);
        headers.set("Location", "/editor?error=2");
        return new Response(null, { status: 302, headers });
      }
      if (await adminLoginBlocked(env, request)) return new Response("Too many attempts. Try again in an hour.", { status: 429, headers: corsHeaders });
      const formData = await request.formData();
      const password = formData.get("password");
      if (password && sameSig(String(password), ADMIN_PASSWORD)) {
        const token = await createSession();
        const headers = new Headers(corsHeaders);
        headers.set("Set-Cookie", setSessionCookie(token));
        headers.set("Location", "/editor");
        return new Response(null, { status: 302, headers });
      }
      const headers = new Headers(corsHeaders);
      headers.set("Location", "/editor?error=1");
      return new Response(null, { status: 302, headers });
    }

    // ---- Logout ----

    if (path === "/logout") {
      const token = getSessionToken(request);
      if (token) {
        await env.SITE_DATA.delete(`session:${token}`).catch(() => {});
      }
      const headers = new Headers(corsHeaders);
      headers.set("Set-Cookie", clearSessionCookie());
      headers.set("Location", "/editor");
      return new Response(null, { status: 302, headers });
    }

    // ---- JSON admin auth (used by the in-site admin panel under GALS CLUBS) ----

    if (path === "/api/admin/login" && request.method === "POST") {
      if (!ADMIN_PASSWORD) return jsonResponse({ error: "Server misconfigured: ADMIN_PASSWORD is not set" }, 500, corsHeaders);
      let body;
      try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      if (await adminLoginBlocked(env, request)) return jsonResponse({ error: "Too many attempts — please try again in an hour" }, 429, corsHeaders);
      if (!sameSig(String(body.password || ""), ADMIN_PASSWORD)) return jsonResponse({ error: "Incorrect password" }, 401, corsHeaders);
      const token = await createSession();
      const headers = new Headers({ "Content-Type": "application/json", ...corsHeaders });
      headers.set("Set-Cookie", setSessionCookie(token));
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
    }

    if (path === "/api/admin/logout" && request.method === "POST") {
      const token = getSessionToken(request);
      if (token) await env.SITE_DATA.delete(`session:${token}`).catch(() => {});
      const headers = new Headers({ "Content-Type": "application/json", ...corsHeaders });
      headers.set("Set-Cookie", clearSessionCookie());
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
    }

    // ================= Badminton compatibility layer (see BM_* helpers): serves the ORIGINAL badminton app that now lives at /badminton.html =================
    if ((path.startsWith("/api/bm/") || path.startsWith("/api/admin/badminton/")) && request.method !== "GET" && !(path === "/api/bm/q")) bmCacheClear(); // any write-capable call starts from fresh data
    if (path.startsWith("/api/bm/") || path.startsWith("/api/admin/badminton/") || path.startsWith("/storage/v1/object/public/profile-avatars/")) {
      if (!(await bmEnsure(env))) return jsonResponse({ error: "Badminton isn't available yet" }, 503, corsHeaders);
      const bmErr = (m, st = 400) => jsonResponse({ error: { message: m } }, st, corsHeaders);
      // Public photos (profile pictures are public, as they were on the old site).
      if (path.startsWith("/storage/v1/object/public/profile-avatars/") && request.method === "GET") {
        const fp = decodeURIComponent(path.slice("/storage/v1/object/public/profile-avatars/".length));
        const f = await env.DB.prepare("SELECT ctype, b64 FROM bm_files WHERE path = ?").bind(fp).first();
        if (!f) return new Response("Not found", { status: 404, headers: corsHeaders });
        const bin = Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0));
        return new Response(bin, { status: 200, headers: { ...corsHeaders, "Content-Type": f.ctype || "image/jpeg", "Cache-Control": "public, max-age=3600" } });
      }
      // ---- main admin: coach password, iPad kiosk key, status, copy photos over from the old site ----
      if (path === "/api/admin/badminton/status" && request.method === "GET") {
        const t = async (k) => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${BM_TBL[k]}`).first()).n;
        const left = (await env.DB.prepare("SELECT COUNT(*) AS n FROM bm_players WHERE json_extract(data, '$.avatar_url') LIKE 'https://%supabase.co/%' AND json_extract(data, '$._cf') IS NULL").first()).n;
        return jsonResponse({ kioskSet: !!(await env.SITE_DATA.get("bm:lgkey:main")), photosToCopy: left, counts: { players: await t("players"), games: await t("games"), attendance: await t("attendance"), past_points: await t("past_points"), session_rsvps: await t("session_rsvps"), tournament_interest: await t("tournament_interest") } }, 200, corsHeaders);
      }
      // TV schedule: the main admin can move names around for one night (late, no-show...). Everyone's TV reads it.
      if (path === "/api/admin/badminton/schedule" && request.method === "PUT") {
        let b; try { b = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
        const date = String((b && b.date) || ""); if (!/^\d{4}-\d\d-\d\d$/.test(date)) return jsonResponse({ error: "Bad date" }, 400, corsHeaders);
        let all = {}; try { all = JSON.parse((await env.SITE_DATA.get("bm:schedule")) || "{}") || {}; } catch { all = {}; }
        if (b.games === null) delete all[date];
        else {
          if (!Array.isArray(b.games) || b.games.length < 6 || b.games.length > 15) return jsonResponse({ error: "Need at least 6 games" }, 400, corsHeaders);
          all[date] = b.games.map((g) => (Array.isArray(g) ? g : []).slice(0, 6).map((x) => String(x || "").replace(/[\x00-\x1f\x7f<>]/g, " ").trim().slice(0, 40)).filter(Boolean));
        }
        await env.SITE_DATA.put("bm:schedule", JSON.stringify(all));
        return jsonResponse({ ok: true, nights: all }, 200, corsHeaders);
      }
      if (path === "/api/admin/badminton/leagues" && request.method === "PUT") {
        let b; try { b = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
        const cl = (v, n) => String(v || "").replace(/[\x00-\x1f\x7f<>]/g, " ").trim().slice(0, n);
        const out = [], seen = new Set(), before = await bmReadLeagues(env);
        for (const raw of (Array.isArray(b.leagues) ? b.leagues : []).slice(0, 12)) {
          const id = raw.id === "main" ? "main" : (String(raw.id || "").toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 30) || slugify(cl(raw.name, 40)).slice(0, 30));
          if (!id || seen.has(id)) continue; seen.add(id);
          const name = cl(raw.name, 40); if (!name) return jsonResponse({ error: "Every leaderboard needs a name" }, 400, corsHeaders);
          const t = (v) => /^\d{1,2}:\d{2}$/.test(String(v || "")) ? String(v) : "";
          const dates = [...new Set((Array.isArray(raw.dates) ? raw.dates : []).map(String).filter(isValidDateString))].sort().slice(0, 80);
          const repeat = raw.repeat && isValidDateString(String(raw.repeat.from || "")) ? { from: String(raw.repeat.from), until: isValidDateString(String(raw.repeat.until || "")) ? String(raw.repeat.until) : "" } : null;
          const skip = [...new Set((Array.isArray(raw.skip) ? raw.skip : []).map(String).filter(isValidDateString))].sort().slice(-120);
          const sessions = {}; for (const [k, v] of Object.entries(raw.sessions && typeof raw.sessions === "object" ? raw.sessions : {}).slice(0, 120)) { if (!isValidDateString(k) || !v || typeof v !== "object") continue; const o = { title: cl(v.title, 60), start: t(v.start), end: t(v.end), place: cl(v.place, 120), note: cl(v.note, 300) }; for (const f of Object.keys(o)) if (!o[f]) delete o[f]; if (Object.keys(o).length) sessions[k] = o; }
          const caption = cl(raw.caption, 400), emoji = cl(raw.emoji, 8);
          // finished = the day the organizer closed it (results-only, in the Archive). Editors that don't send it keep what's saved. A new tournament may have no dates yet.
          const wasFinished = (before.find((x) => x.id === id) || {}).finished || "";
          const finished = id === "main" ? "" : raw.finished === undefined ? wasFinished : isValidDateString(String(raw.finished || "")) ? String(raw.finished) : "";
          const rotation = id !== "main" && !!raw.rotation;
          const players = id === "main" ? [] : [...new Set((Array.isArray(raw.players) ? raw.players : []).map(String).filter((x) => /^[\w:.-]{1,64}$/.test(x)))].slice(0, 300);
          if (rotation && (players.length < 4 || players.length > 6)) return jsonResponse({ error: `${name}: a fixed-rotation leaderboard needs 4 to 6 players (it has ${players.length})` }, 400, corsHeaders);
          const prevL = before.find((x) => x.id === id) || {};
          const scoring = ["winpct", "points", "margin"].includes(raw.scoring) ? raw.scoring : prevL.scoring || "", signupEvent = prevL.signupEvent || "";
          const faq = (Array.isArray(raw.faq) ? raw.faq : Array.isArray(prevL.faq) ? prevL.faq : null);
          const faqOut = faq && faq.slice(0, 40).map((x) => ({ q: cl(x && x.q, 200), a: String((x && x.a) || "").replace(/[\x00-\x09\x0b-\x1f\x7f<>]/g, " ").trim().slice(0, 1000) })).filter((x) => x.q);
          // every tournament gets its own shareable schedule link; old addresses keep working after a change
          const oldSlug = prevL.slug || (prevL.name ? slugify(prevL.name).slice(0, 60) : "");
          let slug = "", oldSlugs = prevL.oldSlugs || [];
          if (id !== "main") {
            const base = slugify(cl(raw.slug, 60) || oldSlug || name).slice(0, 60);
            const taken = (v) => out.some((x) => x.slug === v) || before.some((x) => x.id !== id && (x.slug === v || (x.oldSlugs || []).includes(v)));
            slug = base; for (let n = 2; taken(slug); n++) slug = `${base}-${n}`;
            if (oldSlug && oldSlug !== slug) oldSlugs = [...new Set([...oldSlugs, oldSlug])].filter((x) => x !== slug).slice(-5);
          }
          out.push({ ...(faqOut ? { faq: faqOut } : {}), ...(slug ? { slug } : {}), ...(oldSlugs.length ? { oldSlugs } : {}), ...(scoring ? { scoring } : {}), ...(signupEvent ? { signupEvent } : {}), id, name, day: cl(raw.day, 20), start: t(raw.start), end: t(raw.end), place: cl(raw.place, 120), dates, players, rotation, ...(repeat ? { repeat } : {}), ...(skip.length ? { skip } : {}), ...(Object.keys(sessions).length ? { sessions } : {}), ...(caption ? { caption } : {}), ...(emoji ? { emoji } : {}), ...(finished ? { finished } : {}) });
          const pw = bmKioskNorm(raw.kioskPassword);
          if (raw.kioskPassword && id !== "main") { if (pw.length < 4) return jsonResponse({ error: `TV Kiosk password for ${name}: use at least 4 letters or numbers` }, 400, corsHeaders); if ((await env.SITE_DATA.get("bm:lgkey:main")) === (await sha256Hex(`bmlg:main:${pw}`))) return jsonResponse({ error: "That password belongs to the main TV Kiosk. Pick a different one" }, 400, corsHeaders); await env.SITE_DATA.put(`bm:lgkey:${id}`, await sha256Hex(`bmlg:${id}:${pw}`)); }
        }
        await env.SITE_DATA.put("bm:leagues", JSON.stringify(out));
        let calendar = null; try { calendar = await bmSyncCalendar(env, before, out); } catch (e) { calendar = { error: String((e && e.message) || e).slice(0, 160) }; }
        const withKiosk = []; for (const l of out) withKiosk.push({ ...l, hasKiosk: l.id === "main" || !!(await env.SITE_DATA.get(`bm:lgkey:${l.id}`)) });
        return jsonResponse({ leagues: withKiosk, calendar }, 200, corsHeaders);
      }
      if (path === "/api/admin/badminton/signup-event" && request.method === "POST") { // a tournament's sign-up form IS a calendar event, so it has every option an event has
        let b; try { b = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
        const lgs = await bmReadLeagues(env), l = lgs.find((x) => x.id === b.leagueId && x.id !== "main");
        if (!l) return jsonResponse({ error: "Save the tournament first" }, 404, corsHeaders);
        const all = await readClubCal(env);
        if (l.signupEvent && all.some((e) => e.id === l.signupEvent)) return jsonResponse({ id: l.signupEvent, created: false }, 200, corsHeaders);
        const first = bmLeagueDates(l).find((d) => d >= bmToronto());
        if (!first) return jsonResponse({ error: "Add an upcoming game date and Save first" }, 400, corsHeaders);
        const ev = bmNewEvent(all, l, first, { bmSignup: true }); ev.title = `${l.name} — Sign-up`.slice(0, 80); delete ev.slug; ev.slug = calMakeSlug(all, ev);
        all.push(ev); await writeClubCal(env, all); l.signupEvent = ev.id; await env.SITE_DATA.put("bm:leagues", JSON.stringify(lgs));
        return jsonResponse({ id: ev.id, created: true }, 201, corsHeaders);
      }
      if (path === "/api/admin/badminton/leagues" && request.method === "GET") {
        const out = await bmReadLeagues(env); if (!out.some((l) => l.id === "main")) out.unshift({ id: "main", name: "Ladies Badminton", day: "", start: "", end: "", place: "", dates: [] });
        const withKiosk = []; for (const l of out) withKiosk.push({ ...l, hasKiosk: l.id === "main" || !!(await env.SITE_DATA.get(`bm:lgkey:${l.id}`)) });
        return jsonResponse({ leagues: withKiosk }, 200, corsHeaders);
      }
      if (path === "/api/admin/badminton/kiosk-key" && request.method === "PUT") { // the main TV Kiosk password (stored scrambled)
        let b; try { b = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
        const v = bmKioskNorm(b.value); if (v.length < 6 || v.length > 40) return jsonResponse({ error: "Use at least 6 letters or numbers" }, 400, corsHeaders);
        const used = await bmKioskLeague(env, v); if (used && used !== "main") return jsonResponse({ error: "Another tournament already uses that password" }, 400, corsHeaders);
        await env.SITE_DATA.put("bm:lgkey:main", await sha256Hex(`bmlg:main:${v}`)); return jsonResponse({ ok: true }, 200, corsHeaders);
      }
      if (path === "/api/admin/badminton/players" && request.method === "GET") {
        const players = await bmLoadRows(env, "players"), games = await bmLoadRows(env, "games");
        const label = (r) => r.row.full_name || r.row.name || r.id;
        const gameCount = new Map(); for (const g of games) { const seen = new Set(); for (const f of ["winners", "losers"]) { let arr = Array.isArray(g.row[f]) ? g.row[f] : (() => { try { return JSON.parse(g.row[f]); } catch { return []; } })(); for (const v of arr || []) { const pl = players.find((q) => [q.row.id, q.row.name, q.row.nickname, q.row.full_name].filter(Boolean).map(String).includes(String(v))); if (pl && !seen.has(pl.id)) { seen.add(pl.id); gameCount.set(pl.id, (gameCount.get(pl.id) || 0) + 1); } } } }
        // "active" = on a current tournament's list, or came / played on a current leaderboard (Thursdays: this season). Everyone else is shown under Archived.
        const lgs = await bmReadLeagues(env), main = lgs.find((l) => l.id === "main") || {}, since = bmLeagueDates(main)[0] || "2026-10-09";
        const live = new Set(["main", ...lgs.filter((l) => !l.finished).map((l) => l.id)]), activeIds = new Set(lgs.filter((l) => l.id !== "main" && !l.finished).flatMap((l) => l.players || []));
        const counts = (row, day) => { const lg = row.league || "main"; return live.has(lg) && (lg !== "main" || day >= since); };
        for (const a of await bmLoadRows(env, "attendance")) if (a.row.present && counts(a.row, String(a.row.session_date || ""))) activeIds.add(a.row.player_id);
        for (const g of games) { if (!counts(g.row, g.row.played_at ? bmToronto(new Date(g.row.played_at)) : "")) continue; for (const f of ["winners", "losers"]) { let arr = Array.isArray(g.row[f]) ? g.row[f] : (() => { try { return JSON.parse(g.row[f]); } catch { return []; } })(); for (const v of arr || []) { const pl = players.find((q) => [q.row.id, q.row.name, q.row.nickname, q.row.full_name].filter(Boolean).map(String).includes(String(v))); if (pl) activeIds.add(pl.row.id || pl.id); } } }
        return jsonResponse({ players: players.map((r) => ({ id: r.id, active: r.row.active !== false && (activeIds.has(r.id) || activeIds.has(r.row.id)), label: label(r), level: r.row.level || null, uid: r.uid || null, games: gameCount.get(r.id) || 0 })).sort((a, b) => a.label.localeCompare(b.label)) }, 200, corsHeaders);
      }
      if (path === "/api/admin/badminton/players" && request.method === "POST") {
        let b; try { b = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
        const full = cleanCalText(b.name, 60); if (!full) return jsonResponse({ error: "Type the player's name" }, 400, corsHeaders);
        const digits = bmDigits(b.phone), level = Math.round(Number(b.level)), lvl = level >= 1 && level <= 5 ? level : null;
        if (digits && digits.length < 7) return jsonResponse({ error: "That phone number looks too short (leave it empty if you don't have it)" }, 400, corsHeaders);
        const players = await bmLoadRows(env, "players");
        if (digits) { const same = players.find((r) => bmDigits(r.row.phone || r.row.username) === digits); if (same) return jsonResponse({ player: { id: same.id, label: same.row.full_name || same.row.name || same.id, level: same.row.level || null, uid: same.uid || null, games: 0 }, existed: true }, 200, corsHeaders); }
        let uid = null; if (digits) { const u = (await listAllUsers(env)).find((x) => bmDigits(x.phone) === digits); if (u && !players.some((r) => r.uid === u.id)) uid = u.id; }
        const id = uid ? `u:${uid}` : crypto.randomUUID();
        const data = { id, name: firstNameOnly(full), full_name: full, username: digits || "", phone: digits || "", level: lvl, active: true, date_joined: bmToronto() };
        await env.DB.batch([bmSaveStmt(env, "players", id, data, uid)]);
        return jsonResponse({ player: { id, label: full, level: lvl, uid, games: 0 } }, 200, corsHeaders);
      }
      if (path === "/api/admin/badminton/match-report" && request.method === "GET") {
        const players = await bmLoadRows(env, "players"), users = await listAllUsers(env), games = await bmLoadRows(env, "games");
        const label = (r) => r.row.full_name || r.row.name || r.id;
        const gameCount = new Map(); for (const g of games) { const seen = new Set(); for (const f of ["winners", "losers"]) { let arr = Array.isArray(g.row[f]) ? g.row[f] : (() => { try { return JSON.parse(g.row[f]); } catch { return []; } })(); for (const v of arr || []) { const pl = players.find((q) => [q.row.id, q.row.name, q.row.nickname, q.row.full_name].filter(Boolean).map(String).includes(String(v))); if (pl && !seen.has(pl.id)) { seen.add(pl.id); gameCount.set(pl.id, (gameCount.get(pl.id) || 0) + 1); } } } }
        const linkedUids = new Set(players.filter((r) => r.uid).map((r) => r.uid));
        const out = [];
        for (const r of players.filter((x) => !x.uid)) {
          const ph = r.row.phone || r.row.username;
          const cands = users.map((u) => ({ userId: u.id, name: u.name, username: u.username, score: bmScore(label(r), u.name, ph, u.phone), taken: linkedUids.has(u.id) })).filter((c) => c.score >= 0.3).sort((a, b) => b.score - a.score).slice(0, 5);
          const dups = players.filter((o) => o.id !== r.id && bmScore(label(r), label(o)) >= 0.9).map((o) => ({ id: o.id, label: label(o), games: gameCount.get(o.id) || 0, linked: !!o.uid })).slice(0, 4);
          out.push({ id: r.id, label: label(r), level: r.row.level || null, games: gameCount.get(r.id) || 0, hasPhone: bmDigits(ph).length >= 7, cands, dups });
        }
        out.sort((a, b) => a.label.localeCompare(b.label));
        return jsonResponse({ unlinked: out, linked: players.length - out.length, total: players.length, users: users.slice(0, 2000).map((u) => ({ id: u.id, name: u.name, username: u.username })) }, 200, corsHeaders);
      }
      if (path === "/api/admin/badminton/link" && request.method === "POST") {
        let b; try { b = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
        const acts = (Array.isArray(b.actions) ? b.actions : []).slice(0, 120), result = { linked: 0, created: [], merged: 0, archived: 0, errors: [] };
        const clubMembers = async (uid) => { const club = (await readClubRoster(env)).find((c) => c.id === BM_BADMINTON_CLUB); if (club) { const ids = await readClubMemberIds(env, club.id); if (!ids.includes(uid)) await writeClubMemberIds(env, club.id, [...ids, uid]); } };
        for (const a of acts) {
          try {
            const pr = await env.DB.prepare("SELECT id, uid, data FROM bm_players WHERE id = ?").bind(String(a.playerId || "")).first(); if (!pr) { result.errors.push("Player not found"); continue; }
            const d = JSON.parse(pr.data), nm = d.full_name || d.name || "Player";
            if (a.action === "link") {
              const user = await readUser(env, String(a.userId || "")); if (!user) { result.errors.push(nm + ": that 4DS account no longer exists"); continue; }
              const other = await env.DB.prepare("SELECT id FROM bm_players WHERE uid = ? AND id != ?").bind(user.id, pr.id).first();
              if (other) { await bmMerge(env, other.id, pr.id); result.merged++; await clubMembers(user.id); continue; } // that account already has a player: they're the same person
              await env.DB.prepare("UPDATE bm_players SET uid = ? WHERE id = ?").bind(user.id, pr.id).run();
              const ph = sanitizePhone(d.phone || d.username); if (ph && !user.phone) { user.phone = ph; await writeUser(env, user); } // so they can log in by phone too
              await clubMembers(user.id); result.linked++;
            } else if (a.action === "create") {
              const name = sanitizePersonName(nm); if (!name) { result.errors.push("A name is missing"); continue; }
              await oneAccountAtATime(env, async () => {
              if (((await env.DB.prepare("SELECT uid FROM bm_players WHERE id = ?").bind(pr.id).first()) || {}).uid) return; // already done (the import was run twice)
              { const { any } = await findSamePerson(env, { name, phone: sanitizePhone(d.phone || d.username) }); if (any) { const other = await env.DB.prepare("SELECT id FROM bm_players WHERE uid = ? AND id != ?").bind(any.id, pr.id).first(); if (other) { await bmMerge(env, other.id, pr.id); result.merged++; } else { await env.DB.prepare("UPDATE bm_players SET uid = ? WHERE id = ?").bind(any.id, pr.id).run(); result.linked++; } await clubMembers(any.id); return; } }
              const username = await generateUniqueUsername(env, name), pin = String(1000 + Math.floor(Math.random() * 9000));
              const user = { id: crypto.randomUUID(), name, username, pinHash: await sha256Hex(pin), photo: null, createdAt: Date.now(), mustChangePin: true };
              const ph = sanitizePhone(d.phone || d.username); if (ph) user.phone = ph;
              await writeUser(env, user); if (username) await reserveUsername(env, username, user.id);
              await env.DB.prepare("UPDATE bm_players SET uid = ? WHERE id = ?").bind(user.id, pr.id).run(); await clubMembers(user.id);
              result.created.push({ name, username, pin, phone: ph || "" });
              });
            } else if (a.action === "merge") {
              if (await bmMerge(env, String(a.into || ""), pr.id)) result.merged++; else result.errors.push(nm + ": couldn't merge");
            } else if (a.action === "archive") {
              d.active = false; await env.DB.prepare("UPDATE bm_players SET data = ? WHERE id = ?").bind(JSON.stringify(d), pr.id).run(); result.archived++;
            }
          } catch (e) { result.errors.push(String(e && e.message || e).slice(0, 120)); }
        }
        return jsonResponse({ ok: true, ...result }, 200, corsHeaders);
      }
      if (path === "/api/admin/badminton/copy-photos" && request.method === "POST") { // copies ONE profile photo per call from the old Supabase storage into 4DS (small CPU budget per request); the client loops until none are left
        try {
          const row = await env.DB.prepare("SELECT id, data FROM bm_players WHERE json_extract(data, '$.avatar_url') LIKE 'https://%supabase.co/%' AND json_extract(data, '$._cf') IS NULL LIMIT 1").first();
          let copied = 0, failed = 0, why = "";
          if (row) {
            const d = JSON.parse(row.data), m = String(d.avatar_url || "").match(/^https:\/\/[a-z0-9]+\.supabase\.co\/storage\/v1\/object\/public\/profile-avatars\/(.+)$/);
            try {
              if (!m) throw new Error("not a supabase url");
              const resp = await fetch(d.avatar_url); if (!resp.ok) throw new Error("fetch " + resp.status);
              const buf = new Uint8Array(await resp.arrayBuffer()); if (buf.length > 1500000) throw new Error("too big");
              let bin = ""; for (let k = 0; k < buf.length; k += 32768) bin += String.fromCharCode.apply(null, buf.subarray(k, k + 32768));
              const path2 = decodeURIComponent(m[1]).replace(/[^\w./@-]/g, "_");
              await env.DB.prepare("INSERT OR REPLACE INTO bm_files (path, ctype, b64, at) VALUES (?, ?, ?, ?)").bind(path2, resp.headers.get("content-type") || "image/jpeg", btoa(bin), Date.now()).run();
              d.avatar_url = "/storage/v1/object/public/profile-avatars/" + path2; copied = 1;
            } catch (e) { d._cf = true; failed = 1; why = String(e && e.message || e).slice(0, 80); } // keep the old link (so nothing is lost) but don't retry it forever
            await env.DB.prepare("UPDATE bm_players SET data = ? WHERE id = ?").bind(JSON.stringify(d), row.id).run();
          }
          const left = (await env.DB.prepare("SELECT COUNT(*) AS n FROM bm_players WHERE json_extract(data, '$.avatar_url') LIKE 'https://%supabase.co/%' AND json_extract(data, '$._cf') IS NULL").first()).n;
          return jsonResponse({ ok: true, copied, failed, why, left }, 200, corsHeaders);
        } catch (e) { return jsonResponse({ error: "Photo copy hit a snag: " + String(e && e.message || e).slice(0, 120) }, 500, corsHeaders); }
      }
      if (path.startsWith("/api/bm/")) {
        const memberId = await memberIdFromRequest();
        const meUser = memberId ? await readUser(env, memberId) : null;
        const coachTok = request.headers.get("X-BM-Coach") || "";
        const kioskKey = request.headers.get("X-Kiosk-Key") || "";
        let role = "anon";
        if (await isValidSession(getSessionToken(request))) role = "owner";
        else if (await bmLeadIsCoach(env, request)) role = "coach";
        // (coach-token logins were removed Nov 2026)
        else if (meUser) role = "member";
        else if (await bmKioskOk(env, kioskKey)) role = "kiosk";
        const staff = role === "owner" || role === "coach";
        if (path === "/api/bm/champ-games" && request.method === "GET") { // finished games of one tournament, with player names (for the TV schedule's player pop-up)
          const lid = String(new URL(request.url).searchParams.get("league") || "tn-mx4z7lb5").replace(/[^a-z0-9-]/gi, "").slice(0, 60);
          const names = new Map(); for (const r of (await env.DB.prepare("SELECT id, data FROM bm_players").all()).results || []) { try { names.set(r.id, String(JSON.parse(r.data).name || "").trim()); } catch {} }
          const games = []; for (const r of (await env.DB.prepare("SELECT data FROM bm_games WHERE json_extract(data, '$.league') = ?").bind(lid).all()).results || []) { try { const x = JSON.parse(r.data); games.push({ id: x.id, t: x.played_at, w: (x.winners || []).map((i) => names.get(i) || "?"), l: (x.losers || []).map((i) => names.get(i) || "?"), ws: x.winner_score, ls: x.loser_score, ...(Number.isInteger(x.slot) ? { slot: x.slot } : {}) }); } catch {} }
          games.sort((a, b) => String(a.t).localeCompare(String(b.t)));
          return jsonResponse({ games }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
        }
        if (path === "/api/bm/schedule" && request.method === "GET") {
          let all = {}; try { all = JSON.parse((await env.SITE_DATA.get("bm:schedule")) || "{}") || {}; } catch { all = {}; }
          let live = null; try { const r = await env.DB.prepare("SELECT data FROM bm_live WHERE id = 'champ'").first(); live = r ? JSON.parse(r.data) : null; } catch { live = null; }
          return jsonResponse({ nights: all, live: live && live.d === bmToronto() ? live : null, now: Date.now() }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
        }
        if (path === "/api/bm/leagues" && request.method === "GET") {
          const list = await bmReadLeagues(env);
          if (!list.some((l) => l.id === "main")) list.unshift({ id: "main", name: "Ladies Badminton" });
          const evs = list.some((l) => l.signupEvent) ? await readClubCal(env) : [];
          const signupLink = (l) => { const e = l.signupEvent && evs.find((x) => x.id === l.signupEvent); if (!e || l.finished || calClosed(e)) return ""; const first = bmLeagueDates(l)[0] || e.date || ""; if (!e.rsvpBy && l.id !== "main" && first && bmToronto() >= first) return ""; /* no deadline set: the button goes away on the first game day */ return `/#/form/${e.slug || e.id}`; };
          return jsonResponse({ leagues: list.map((l) => ({ faq: l.faq, slug: l.id === "main" ? "" : l.slug || slugify(l.name).slice(0, 60), oldSlugs: l.oldSlugs || [], scoring: bmScoring(l), signupLink: signupLink(l), signupEvent: l.signupEvent || "", id: l.id, name: l.name || "", day: l.day || "", start: l.start || "", end: l.end || "", place: l.place || "", dates: bmLeagueDates(l), players: l.players || [], rotation: !!l.rotation, caption: l.caption || "", emoji: l.emoji || "", sessions: l.sessions || {}, finished: l.finished || "" })) }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
        }
        if (path === "/api/bm/session" && request.method === "POST") {
          if (role === "owner") return jsonResponse({ session: { user: { id: BM_OWNER_ID, email: "owner" }, access_token: "owner" } }, 200, corsHeaders);
          if (role === "coach") return jsonResponse({ session: { user: { id: "coach", email: BM_COACH_EMAIL }, access_token: coachTok || "lead" } }, 200, corsHeaders);
          return jsonResponse({ session: null }, 200, corsHeaders);
        }
        if (path === "/api/bm/auth" && request.method === "POST") {
          if (!ideaRateOk(request.headers.get("CF-Connecting-IP") || "x")) return bmErr("Too many tries — wait a minute", 429);
          let b; try { b = await request.json(); } catch { return bmErr("Invalid request"); }
          const email = String(b.email || "").trim().toLowerCase(), pw = String(b.password || "");
          if (email === BM_COACH_EMAIL) return bmErr("The coach login was removed. Use the TV Kiosk or the main admin.", 401);
          if (false) { // (old "Public admin" coach login — removed Nov 2026)
            const h = await env.SITE_DATA.get("bm:coachpw");
            if (!h || h !== await sha256Hex("bmcoach:" + pw)) return bmErr("Invalid login credentials", 401);
            const tok = crypto.randomUUID() + crypto.randomUUID();
            await env.SITE_DATA.put(`bmcoach:${tok}`, "1", { expirationTtl: 43200 });
            return jsonResponse({ session: { user: { id: "coach", email: BM_COACH_EMAIL }, access_token: tok } }, 200, corsHeaders);
          }
          if (await adminLoginBlocked(env, request)) return bmErr("Too many attempts — please try again in an hour", 429);
          if (!env.ADMIN_PASSWORD || !sameSig(String(pw || ""), env.ADMIN_PASSWORD)) return bmErr("Invalid login credentials", 401); // "Owner admin" = the 4DS main admin password
          const tok = await createSession(), headers = new Headers({ "Content-Type": "application/json", ...corsHeaders });
          headers.set("Set-Cookie", setSessionCookie(tok));
          return new Response(JSON.stringify({ session: { user: { id: BM_OWNER_ID, email: "owner" }, access_token: "owner" } }), { status: 200, headers });
        }
        if (path === "/api/bm/logout" && request.method === "POST") { if (coachTok) await env.SITE_DATA.delete(`bmcoach:${coachTok}`).catch(() => {}); return jsonResponse({ ok: true }, 200, corsHeaders); }
        if (path === "/api/bm/notify" && request.method === "POST") {
          if (!ideaRateOk(request.headers.get("CF-Connecting-IP") || "x")) return bmErr("Slow down", 429);
          let b; try { b = await request.json(); } catch { return bmErr("Invalid request"); }
          const f = b.fields && typeof b.fields === "object" ? b.fields : {};
          sendAdminEmail(env, ctx, String(b.subject || "Badminton").slice(0, 120), `<p style="font-family:Arial,sans-serif">${Object.entries(f).slice(0, 12).map(([k, v]) => `<strong>${escapeHtml(String(k).slice(0, 30))}:</strong> ${escapeHtml(String(v).slice(0, 200))}`).join("<br>")}</p>`);
          return jsonResponse({ ok: true }, 200, corsHeaders);
        }
        if (path === "/api/bm/upload" && request.method === "POST") {
          if (role === "anon") return bmErr("Please log in first", 401);
          const fp = String(url.searchParams.get("path") || "");
          if (!/^self\/[\w.@-]{1,120}$/.test(fp)) return bmErr("Bad file name");
          const ctype = (request.headers.get("Content-Type") || "").split(";")[0].trim();
          if (!["image/jpeg", "image/png", "image/webp", "image/gif"].includes(ctype)) return bmErr("Photos only (JPG, PNG, WebP or GIF)");
          const buf = new Uint8Array(await request.arrayBuffer());
          if (!buf.length || buf.length > 2500000) return bmErr("That photo is too big");
          let bin = ""; for (let i = 0; i < buf.length; i += 8192) bin += String.fromCharCode(...buf.subarray(i, i + 8192));
          await env.DB.prepare("INSERT OR REPLACE INTO bm_files (path, ctype, b64, at) VALUES (?, ?, ?, ?)").bind(fp, ctype, btoa(bin), Date.now()).run();
          return jsonResponse({ data: { path: fp }, error: null }, 200, corsHeaders);
        }
        // ---- generic table access (a tiny PostgREST): the old row-level rules, re-created ----
        if (path === "/api/bm/q" && request.method === "POST") {
          let b; try { b = await request.json(); } catch { return bmErr("Invalid request"); }
          const key = String(b.table || ""); if (!BM_TBL[key]) return bmErr("Unknown table", 404);
          const op = String(b.op || "select"), today = bmToronto();
          const filters = Array.isArray(b.filters) ? b.filters : [];
          const cmp = (v, f) => { const a = v == null ? "" : String(v), x = f.val == null ? "" : String(f.val); switch (f.op) { case "eq": return a === x; case "neq": return a !== x; case "in": return (Array.isArray(f.val) ? f.val : []).map(String).includes(a); case "gt": return a > x; case "gte": return a >= x; case "lt": return a < x; case "lte": return a <= x; default: return false; } };
          const match = (row) => filters.every((f) => cmp(row[f.col], f));
          const rowsAll = await bmLoadRows(env, key, op !== "select" || (b.fresh === true && (staff || role === "kiosk"))); // right after a save the kiosk/admin asks for fresh rows (another server copy may still hold the old ones)
          const isToday = (row) => { const d = key === "games" ? (row.played_at ? bmToronto(new Date(row.played_at)) : "") : String(row.session_date || ""); return d === today; };
          const canWrite = (action, row) => { // action: insert | update | delete
            if (role === "owner") return true;
            if (role !== "coach") return false;
            if (action === "delete") return false;
            if (key === "players") return true;
            if (key === "games" || key === "attendance") return isToday(row);
            return false;
          };
          if (op === "select") {
            // The leaderboard is PUBLIC: anyone can read players (first names / nicknames only, no photos), games, attendance and points. RSVPs and tournament interest need a login.
            if (role === "anon" && (key === "session_rsvps" || key === "tournament_interest")) return jsonResponse({ data: [], error: null }, 200, corsHeaders);
            // Public view: "Aya T." style names (first name + last initial); games are re-labelled the same way so the standings still line up.
            const pubAbbr = (d) => { const parts = String(d.full_name || d.name || "Player").trim().split(/\s+/); return parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.` : parts[0]; };
            const pubNames = new Map(); if (role === "anon" && (key === "games" || key === "players")) for (const pr of (key === "players" ? rowsAll : await bmLoadRows(env, "players"))) for (const idv of [pr.row.name, pr.row.nickname, pr.row.full_name]) if (idv) pubNames.set(String(idv), pubAbbr(pr.row));
            let out = rowsAll.filter((r) => match(r.row)).map((r) => {
              const x = { ...r.row };
              if (key === "players") {
                delete x.pin; if (!staff && !(memberId && r.uid === memberId)) { delete x.phone; x.username = "x:" + r.id; }
                if (role === "anon") { delete x.nickname; x.full_name = x.name = pubAbbr(r.row); if (!String(x.avatar_url || "").startsWith("emoji:")) x.avatar_url = ""; }
              }
              if (role === "anon" && key === "games") { for (const f of ["winners", "losers"]) { const arr = Array.isArray(x[f]) ? x[f] : (() => { try { const j = JSON.parse(x[f]); return Array.isArray(j) ? j : null; } catch { return null; } })(); if (arr) x[f] = arr.map((v) => pubNames.get(String(v)) || v); } }
              if (key === "session_rsvps" || key === "tournament_interest") { if (!staff) { const own = x.username && meUser && bmDigits(meUser.phone) === bmDigits(x.username); if (!own) x.username = "x:" + (x.player_id || ""); } }
              return x;
            });
            for (const o of (Array.isArray(b.order) ? b.order : []).slice().reverse()) out.sort((p, q) => { const a = p[o.col], c = q[o.col]; const r = a == null ? (c == null ? 0 : -1) : c == null ? 1 : (typeof a === "number" && typeof c === "number" ? a - c : String(a).localeCompare(String(c))); return o.asc === false ? -r : r; });
            if (b.limit) out = out.slice(0, Math.min(5000, Number(b.limit) || 5000));
            if (b.single || b.maybe) { if (b.single && out.length !== 1) return jsonResponse({ data: null, error: { message: "JSON object requested, multiple (or no) rows returned" } }, 200, corsHeaders); return jsonResponse({ data: out[0] || null, error: null }, 200, corsHeaders); }
            return jsonResponse({ data: out, error: null }, 200, corsHeaders);
          }
          const stmts = []; let result = [];
          if (op === "insert" || op === "upsert") {
            const list = (Array.isArray(b.payload) ? b.payload : [b.payload]).filter((x) => x && typeof x === "object").slice(0, 500);
            const conflict = op === "upsert" ? String(b.onConflict || "").split(",").map((x) => x.trim()).filter(Boolean) : [];
            for (const raw of list) {
              const row = { ...raw }; delete row.pin;
              const existing = conflict.length ? rowsAll.find((r) => conflict.every((c) => String(r.row[c]) === String(row[c]))) : null;
              if (existing) { const merged = { ...existing.row, ...row }; if (!canWrite("update", merged) || !canWrite("update", existing.row)) return bmErr("Not allowed (public admin can only change today)", 403); stmts.push(bmSaveStmt(env, key, existing.id, merged, existing.uid)); result.push(merged); continue; }
              if (!canWrite("insert", row)) return bmErr(role === "anon" ? "Please log in" : "Not allowed (public admin can only add today's games and attendance)", 403);
              if (key === "games") { if (!row.played_at) row.played_at = new Date().toISOString(); row.week_id = row.week_id || bmWeekIdOf(bmToronto(new Date(row.played_at))); }
              if (key === "players") { row.active = row.active !== false; row.date_joined = row.date_joined || today; }
              if (row.league !== undefined) { row.league = String(row.league).toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 30); if (!row.league || row.league === "main") delete row.league; }
              row.id = row.id || (key === "attendance" ? `${row.player_id}:${row.session_date}${row.league ? ":" + row.league : ""}` : crypto.randomUUID());
              stmts.push(bmSaveStmt(env, key, String(row.id), row, null)); result.push(row);
            }
          } else if (op === "update") {
            const patch = { ...(b.payload || {}) }; delete patch.pin; delete patch.id;
            for (const r of rowsAll.filter((x) => match(x.row))) { const merged = { ...r.row, ...patch }; if (!canWrite("update", r.row) || !canWrite("update", merged)) return bmErr("Not allowed (public admin can only change today)", 403); stmts.push(bmSaveStmt(env, key, r.id, merged, r.uid)); result.push(merged); }
          } else if (op === "delete") {
            if (role !== "owner") return bmErr("Owner admin only", 403);
            for (const r of rowsAll.filter((x) => match(x.row))) { stmts.push(env.DB.prepare(`DELETE FROM ${BM_TBL[key]} WHERE id = ?`).bind(r.id)); result.push(r.row); }
          } else return bmErr("Unsupported");
          for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
          if (stmts.length) bmCacheClear();
          return jsonResponse({ data: b.returning ? result : null, error: null }, 200, corsHeaders);
        }
        // ---- the old database functions ----
        if (path === "/api/bm/rpc" && request.method === "POST") {
          let b; try { b = await request.json(); } catch { return bmErr("Invalid request"); }
          const fn = String(b.name || ""), a = b.args || {}, today = bmToronto();
          const needMember = () => meUser ? null : bmErr("Please log in again", 401);
          const asRow = (pl) => ({ id: pl.id, name: pl.data.name, full_name: pl.data.full_name, username: pl.data.username, level: pl.data.level ?? null, avatar_url: pl.data.avatar_url || null });
          const setPlayer = async (pl, patch) => { const d = { ...pl.data, ...patch }; await env.DB.prepare("UPDATE bm_players SET data = ? WHERE id = ?").bind(JSON.stringify(d), pl.id).run(); return d; };
          if (fn === "login_player" || fn === "whoami") { const e = needMember(); if (e) return e; return jsonResponse({ data: [asRow(await bmPlayerFor(env, meUser))], error: null }, 200, corsHeaders); }
          if (fn === "signup_player") {
            const full = cleanCalText(a.p_full_name, 60), pin = String(a.p_pin || "").trim(), digits = bmDigits(a.p_phone), level = Math.round(Number(a.p_level));
            if (!full || !/^\d{4}$/.test(pin) || digits.length < 7 || !(level >= 1 && level <= 5)) return bmErr("Please fill in your name, phone, level and a 4-digit PIN");
            const taken = await usernameForPhone(env, digits, ctx);
            if (taken) { // she already has a 4DS account: add THAT account to badminton instead of refusing
              let ids = []; try { ids = JSON.parse((await env.SITE_DATA.get(phoneIdxKey(digits))) || "[]"); } catch {}
              const first = (n) => String(n || "").trim().toLowerCase().split(/[\s.]+/)[0];
              const owners = []; for (const id of ids) { const u = await readUser(env, id); if (u && bmDigits(u.phone) === digits) owners.push(u); }
              let found = null;
              if (role === "kiosk" || staff) found = owners.find((u) => first(u.name) === first(full)) || null; // organizer's iPad: matching first name + phone is enough
              else {
                const slot = Math.floor(Date.now() / 3600000), n = await rateTouch(env, `loginrate:bmjoin:${digits}:${slot}`, 3700);
                if (n === null || n > LOGIN_MAX_ATTEMPTS_PER_USERNAME_PER_HOUR) return bmErr("Too many tries — please wait an hour, or ask the organizer", 429);
                const h = await sha256Hex(pin); found = owners.find((u) => u.pinHash === h) || null;
              }
              if (!found) return bmErr(role === "kiosk" || staff ? "That phone number belongs to a 4DS account under a different first name — type the name on that account" : "That phone number already has a 4DS account — use that account's 4-digit PIN, or tap Log In");
              const club = (await readClubRoster(env)).find((c) => c.id === BM_BADMINTON_CLUB);
              if (club) { const mids = await readClubMemberIds(env, club.id); if (!mids.includes(found.id)) await writeClubMemberIds(env, club.id, [...mids, found.id]); }
              const pl = await bmPlayerFor(env, found); if (!pl.data.level || pl.data.active === false) await setPlayer(pl, { level: pl.data.level || level, active: true });
              bmCacheClear();
              if (role === "kiosk" || staff || a.p_kiosk) return jsonResponse({ data: { kiosk: true, player_id: pl.id }, error: null }, 200, corsHeaders);
              return jsonResponse({ data: { token: await createMemberSession(env, found.id), player_id: pl.id }, error: null }, 200, corsHeaders);
            }
            const made = await createMemberFromForm(env, ctx, request.headers.get("CF-Connecting-IP") || "unknown", { name: full, pin, phone: a.p_phone });
            if (made.error) return bmErr(made.error, made.status || 400);
            const club = (await readClubRoster(env)).find((c) => c.id === BM_BADMINTON_CLUB);
            if (club) { const ids = await readClubMemberIds(env, club.id); if (!ids.includes(made.user.id)) await writeClubMemberIds(env, club.id, [...ids, made.user.id]); }
            const pl = await bmPlayerFor(env, made.user); await setPlayer(pl, { level });
            if (a.p_kiosk) { await env.SITE_DATA.delete(`membersession:${made.token}`).catch(() => {}); return jsonResponse({ data: { kiosk: true }, error: null }, 200, corsHeaders); } // shared iPad: never hand out a login
            return jsonResponse({ data: { token: made.token }, error: null }, 200, corsHeaders);
          }
          if (fn === "set_my_rsvp" || fn === "set_tournament_interest") {
            const e = needMember(); if (e) return e; const pl = await bmPlayerFor(env, meUser);
            if (fn === "set_my_rsvp") {
              const week = Math.round(Number(a.p_week)), status = ["yes", "maybe", "no"].includes(a.p_status) ? a.p_status : "";
              if (!(week >= 1 && week <= 60) || !status) return bmErr("Pick Yes, Maybe or No");
              await env.DB.prepare("INSERT OR REPLACE INTO bm_rsvps (id, day, data) VALUES (?, '', ?)").bind(`${pl.id}:${week}`, JSON.stringify({ username: pl.data.username, player_id: pl.id, week_number: week, status })).run();
              await env.DB.prepare("DELETE FROM bm_rsvps WHERE id != ? AND json_extract(data, '$.username') = ? AND json_extract(data, '$.week_number') = ?").bind(`${pl.id}:${week}`, pl.data.username || "~", week).run();
            } else {
              await env.DB.prepare("INSERT OR REPLACE INTO bm_interest (id, day, data) VALUES (?, '', ?)").bind(pl.id, JSON.stringify({ username: pl.data.username, player_id: pl.id, interested: !!a.p_interested })).run();
              await env.DB.prepare("DELETE FROM bm_interest WHERE id != ? AND json_extract(data, '$.username') = ?").bind(pl.id, pl.data.username || "~").run();
            }
            return jsonResponse({ data: null, error: null }, 200, corsHeaders);
          }
          if (fn === "set_player_avatar") {
            const e = needMember(); if (e) return e; const pl = await bmPlayerFor(env, meUser), u = String(a.p_avatar_url || "");
            const m = u.match(/\/storage\/v1\/object\/public\/profile-avatars\/(self\/[\w.@-]+)$/); if (!m) return bmErr("That picture isn't allowed");
            await setPlayer(pl, { avatar_url: "/storage/v1/object/public/profile-avatars/" + m[1] }); return jsonResponse({ data: null, error: null }, 200, corsHeaders);
          }
          if (fn === "update_my_profile") {
            const e = needMember(); if (e) return e; const pl = await bmPlayerFor(env, meUser), patch = {};
            const user = { ...meUser };
            if (a.p_new_full_name) { const n = cleanCalText(a.p_new_full_name, 60); if (!n) return bmErr("Name is required"); patch.full_name = n; patch.name = firstNameOnly(n); user.name = n; }
            if (a.p_new_phone) { const d = bmDigits(a.p_new_phone); if (d.length < 7) return bmErr("Enter a valid phone number"); const other = await usernameForPhone(env, d, ctx); if (other && other !== meUser.username) return bmErr("That phone number is already used"); patch.phone = d; patch.username = d; user.phone = sanitizePhone(a.p_new_phone) || user.phone; }
            if (a.p_new_pin) { if (!/^\d{4}$/.test(String(a.p_new_pin))) return bmErr("New PIN must be exactly 4 digits"); user.pinHash = await sha256Hex(String(a.p_new_pin)); }
            await writeUser(env, user); await setPlayer(pl, patch);
            return jsonResponse({ data: null, error: null }, 200, corsHeaders);
          }
          if (fn === "admin_merge_player") { // two badminton profiles for the same person: everything (games, attendance, points, leaderboards) moves onto the one kept
            if (role !== "owner") return bmErr("Owner admin only", 403);
            const keep = String(a.p_keep || ""), drop = String(a.p_drop || ""); if (!keep || !drop || keep === drop) return bmErr("Pick two different players");
            if (!(await bmMerge(env, keep, drop))) return bmErr("Could not merge those two players");
            const lgs = await bmReadLeagues(env); let ch = false;
            for (const L of lgs) if (Array.isArray(L.players) && L.players.includes(drop)) { L.players = [...new Set(L.players.map((x) => (x === drop ? keep : x)))]; ch = true; }
            if (ch) await env.SITE_DATA.put("bm:leagues", JSON.stringify(lgs));
            return jsonResponse({ data: true, error: null }, 200, corsHeaders);
          }
          if (fn === "admin_delete_player") {
            if (role !== "owner") return bmErr("Owner admin only", 403);
            const id = String(a.p_player_id || ""); if (!id) return bmErr("No player");
            await env.DB.batch([env.DB.prepare("DELETE FROM bm_players WHERE id = ?").bind(id), env.DB.prepare("DELETE FROM bm_attendance WHERE json_extract(data, '$.player_id') = ?").bind(id), env.DB.prepare("DELETE FROM bm_past WHERE json_extract(data, '$.player_id') = ?").bind(id), env.DB.prepare("DELETE FROM bm_rsvps WHERE json_extract(data, '$.player_id') = ?").bind(id), env.DB.prepare("DELETE FROM bm_interest WHERE json_extract(data, '$.player_id') = ?").bind(id)]);
            return jsonResponse({ data: null, error: null }, 200, corsHeaders);
          }
          if (fn.startsWith("kiosk_")) {
            const kLg = (await bmKioskLeague(env, String(a.p_key || ""))) || (role === "owner" && (String(a.p_league || "main") === "main" || (await bmReadLeagues(env)).some((x) => x.id === String(a.p_league))) ? String(a.p_league || "main") : null); // the main admin is let in without the password
            if (!kLg) return bmErr("This iPad is not set up as the TV Kiosk", 403);
            if (fn === "kiosk_ping") return jsonResponse({ data: kLg === String(a.p_league || "main"), error: null }, 200, corsHeaders);
            if (a.p_league !== undefined && String(a.p_league) !== kLg) return bmErr("This iPad is set up for a different leaderboard", 403);
            if (kLg !== "main" && (await bmReadLeagues(env)).some((x) => x.id === kLg && x.finished)) return bmErr("This tournament is finished — the results are locked", 403);
            const lgSfx = kLg === "main" ? "" : ":" + kLg;
            const playerRow = async (id) => { const r = await env.DB.prepare("SELECT id, data FROM bm_players WHERE id = ?").bind(String(id)).first(); return r ? { id: r.id, data: JSON.parse(r.data) } : null; };
            // Championship live court: which game is being played right now, and tonight's names if they were changed on the court
            if (fn === "kiosk_live") {
              if (kLg !== "tn-mx4z7lb5") return bmErr("Only for the Championship");
              const today = bmToronto(), now = Date.now(), v = a.p_live && typeof a.p_live === "object" ? a.p_live : {}, slot = Number(v.g), num = (x, m) => Math.max(0, Math.min(m, Math.round(Number(x)) || 0)), nm = (x) => String(x || "").replace(/[\x00-\x1f\x7f<>]/g, " ").trim().slice(0, 40);
              if (!Number.isInteger(slot) || slot < -1 || slot > 14) return bmErr("Bad game number");
              if (Array.isArray(a.p_games)) {
                const gs = a.p_games.map((g) => (Array.isArray(g) ? g : []).slice(0, 4).map((x) => String(x || "").replace(/[\x00-\x1f\x7f<>]/g, " ").trim().slice(0, 40)).filter(Boolean));
                if (gs.length < 6 || gs.length > 15 || gs.some((g) => g.length !== 4)) return bmErr("Every game needs 4 players");
                let all = {}; try { all = JSON.parse((await env.SITE_DATA.get("bm:schedule")) || "{}") || {}; } catch { all = {}; }
                all[today] = gs; await env.SITE_DATA.put("bm:schedule", JSON.stringify(all));
              }
              const by = nm(v.by).slice(0, 12), t = Number(v.t) || now, end = Number(v.end) ? Number(v.end) + now - t : 0; // the tablet's own clock may be off
              if (a.p_soft) { const r = await env.DB.prepare("SELECT data FROM bm_live WHERE id = 'champ'").first(); let old = null; try { old = r && JSON.parse(r.data); } catch {} if (old && old.d === today && old.by !== by && old.g >= 0 && now - (old.at || 0) < 120000) return jsonResponse({ data: false, error: null }, 200, corsHeaders); } // another device is counting: an open court here doesn't take over
              const live = { d: today, g: slot, end: end > now - 60000 && end < now + 7200000 ? end : 0, left: num(v.left, 7200000), s: Array.isArray(v.s) ? [num(v.s[0], 99), num(v.s[1], 99)] : [0, 0], p: (Array.isArray(v.p) ? v.p : []).slice(0, 4).map(nm).filter(Boolean), t: Math.abs(t - now) < 300000 ? t : now, at: now, by, away: (Array.isArray(v.away) ? v.away : []).slice(0, 20).map(nm).filter(Boolean) };
              await env.DB.prepare("INSERT INTO bm_live (id, data) VALUES ('champ', ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data").bind(JSON.stringify(live)).run();
              return jsonResponse({ data: true, error: null }, 200, corsHeaders);
            }
            if (fn === "kiosk_check_in") {
              const pl = await playerRow(a.p_player_id); if (!pl) return bmErr("Player not found");
              const day = String(a.p_date || ""); if (day !== today) return bmErr("The TV Kiosk can only check people in for today");
              const aid = `${pl.id}:${day}${lgSfx}`;
              await env.DB.prepare("INSERT OR REPLACE INTO bm_attendance (id, day, data) VALUES (?, ?, ?)").bind(aid, day, JSON.stringify({ id: aid, player_id: pl.id, session_date: day, present: !!a.p_present, ...(lgSfx ? { league: kLg } : {}) })).run();
              await env.DB.prepare("DELETE FROM bm_attendance WHERE id != ? AND json_extract(data, '$.player_id') = ? AND json_extract(data, '$.session_date') = ? AND coalesce(json_extract(data, '$.league'), 'main') = ?").bind(aid, pl.id, day, kLg).run();
              if (a.p_present && kLg !== "main") { // checked in but not on this leaderboard's list yet: add them (never on a fixed-rotation one, which is exactly 6)
                const lgs = await bmReadLeagues(env), L = lgs.find((x) => x.id === kLg);
                if (L && !L.rotation && Array.isArray(L.players) && L.players.length && !L.players.includes(pl.id) && L.players.length < 300) { L.players.push(pl.id); await env.SITE_DATA.put("bm:leagues", JSON.stringify(lgs)); }
              }
              return jsonResponse({ data: null, error: null }, 200, corsHeaders);
            }
            if (fn === "kiosk_reactivate") {
              const pl = await playerRow(a.p_player_id); if (!pl) return bmErr("Player not found");
              await setPlayer(pl, { active: true }); return jsonResponse({ data: null, error: null }, 200, corsHeaders);
            }
            if (fn === "kiosk_record_game") {
              const w = (Array.isArray(a.p_winner_ids) ? a.p_winner_ids : []).map(String), l = (Array.isArray(a.p_loser_ids) ? a.p_loser_ids : []).map(String), ws = Math.round(Number(a.p_winner_score)), ls = Math.round(Number(a.p_loser_score));
              if (!((w.length === 1 && l.length === 1) || (w.length === 2 && l.length === 2)) || new Set([...w, ...l]).size !== w.length + l.length) return bmErr("Pick a winner and a loser (1v1 or 2v2)");
              if (!Number.isFinite(ws) || !Number.isFinite(ls) || ws <= ls || ws > 99 || ls < 0) return bmErr("The winning score must be higher than the losing score");
              for (const id of [...w, ...l]) if (!(await playerRow(id))) return bmErr("Player not found");
              if (String(a.p_date || "") !== today) return bmErr("The TV Kiosk can only record today's games");
              const gid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(String(a.p_game_id || "")) ? String(a.p_game_id) : crypto.randomUUID(); // the kiosk sends one id per game, so a retry after a dropped connection is not saved twice
              const game = { id: gid, winners: w, losers: l, played_at: new Date().toISOString(), week_id: bmWeekIdOf(today), winner_score: ws, loser_score: ls, ...(Number.isInteger(a.p_slot) && a.p_slot >= 0 && a.p_slot < 15 ? { slot: a.p_slot } : {}), ...(lgSfx ? { league: kLg } : {}) };
              await env.DB.prepare("INSERT OR IGNORE INTO bm_games (id, day, data) VALUES (?, ?, ?)").bind(game.id, today, JSON.stringify(game)).run();
              return jsonResponse({ data: game.id, error: null }, 200, corsHeaders);
            }
            if (fn === "kiosk_undo_game") {
              const g = await env.DB.prepare("SELECT id, data FROM bm_games WHERE id = ?").bind(String(a.p_game_id || "")).first(); if (!g) return jsonResponse({ data: false, error: null }, 200, corsHeaders);
              const d = JSON.parse(g.data); if (!d.played_at || Date.now() - new Date(d.played_at).getTime() > 30 * 60000) return jsonResponse({ data: false, error: null }, 200, corsHeaders); // only a game just recorded
              await env.DB.prepare("DELETE FROM bm_games WHERE id = ?").bind(g.id).run(); return jsonResponse({ data: true, error: null }, 200, corsHeaders);
            }
            if (fn === "kiosk_delete_game" || fn === "kiosk_edit_game") {
              const g = await env.DB.prepare("SELECT id, day, data FROM bm_games WHERE id = ?").bind(String(a.p_game_id || "")).first(); if (!g) return bmErr("Game not found");
              const d = JSON.parse(g.data);
              if ((d.league || "main") !== kLg) return bmErr("That game belongs to a different leaderboard", 403);
              { const gd = g.day || (d.played_at ? bmToronto(new Date(d.played_at)) : ""), cut = bmToronto(new Date(Date.now() - 14 * 86400000)); if (!gd || gd < cut || gd > today) return bmErr("The TV Kiosk can only change games from the last 2 weeks. Ask the admin for older ones.", 403); }
              if (fn === "kiosk_delete_game") { await env.DB.prepare("DELETE FROM bm_games WHERE id = ?").bind(g.id).run(); return jsonResponse({ data: true, error: null }, 200, corsHeaders); }
              const w = (Array.isArray(a.p_winner_ids) ? a.p_winner_ids : []).map(String), l = (Array.isArray(a.p_loser_ids) ? a.p_loser_ids : []).map(String), ws = Math.round(Number(a.p_winner_score)), ls = Math.round(Number(a.p_loser_score));
              if (!((w.length === 1 && l.length === 1) || (w.length === 2 && l.length === 2)) || new Set([...w, ...l]).size !== w.length + l.length) return bmErr("Pick a winner and a loser (1v1 or 2v2)");
              if (!Number.isFinite(ws) || !Number.isFinite(ls) || ws <= ls || ws > 99 || ls < 0) return bmErr("The winning score must be higher than the losing score");
              for (const id of [...w, ...l]) if (!(await playerRow(id))) return bmErr("Player not found");
              await env.DB.prepare("UPDATE bm_games SET data = ? WHERE id = ?").bind(JSON.stringify({ ...d, winners: w, losers: l, winner_score: ws, loser_score: ls }), g.id).run();
              return jsonResponse({ data: true, error: null }, 200, corsHeaders);
            }
            if (fn === "kiosk_set_avatar") {
              const pl = await playerRow(a.p_player_id); if (!pl) return bmErr("Player not found");
              const av = String(a.p_avatar || "").replace(/^https?:\/\/[^/]+(?=\/storage\/)/, ""), ok = BM_HEARTS.map((h) => "emoji:" + h).includes(av) || av.startsWith(`/storage/v1/object/public/profile-avatars/self/kiosk-${pl.id}-`);
              if (!ok) return bmErr("That picture is not allowed");
              await setPlayer(pl, { avatar_url: av }); return jsonResponse({ data: null, error: null }, 200, corsHeaders);
            }
          }
          return bmErr("Unknown function " + fn, 404);
        }
        return bmErr("Not found", 404);
      }
    }
    // ---- Club leads: a scoped admin that can only manage the clubs they were assigned ----
    const getLeadToken = (req) => {
      const m = (req.headers.get("Cookie") || "").match(/(?:^|;\s*)leadsession=([^;]+)/);
      return m ? m[1] : null;
    };
    const getLead = async (req) => {
      const t = getLeadToken(req);
      if (!t) return null;
      let sess;
      try { sess = JSON.parse((await env.SITE_DATA.get(`leadsession:${t}`)) || "null"); } catch { return null; }
      if (!sess || (sess.expiresAt && Date.now() > sess.expiresAt)) return null;
      let rec;
      try { rec = JSON.parse((await env.SITE_DATA.get(`clublead:${sess.username}`)) || "null"); } catch { return null; }
      if (!rec) return null;
      return { username: rec.username, name: rec.name, clubs: Array.isArray(rec.clubs) ? rec.clubs : [], mustChange: !!rec.mustChange };
    };
    const leadCookie = (t, maxAge) => `leadsession=${t}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;

    if (path === "/api/clubadmin/login" && request.method === "POST") {
      let body;
      try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const username = String(body.username || "").trim().toLowerCase().slice(0, 40);
      const password = String(body.password || "");
      const hourSlot = Math.floor(Date.now() / 3600000);
      const ip = request.headers.get("CF-Connecting-IP") || "unknown";
      const keys = [`loginrate:leadip:${ip}:${hourSlot}`, `loginrate:lead:${username}:${hourSlot}`];
      const counts = await Promise.all(keys.map((k) => env.SITE_DATA.get(k)));
      if (counts.some((c) => Number(c || 0) >= 10)) return jsonResponse({ error: "Too many attempts — try again in an hour" }, 429, corsHeaders);
      await Promise.all(keys.map((k, i) => env.SITE_DATA.put(k, String(Number(counts[i] || 0) + 1), { expirationTtl: 3700 })));
      let rec = null;
      try { rec = JSON.parse((await env.SITE_DATA.get(`clublead:${username}`)) || "null"); } catch {}
      if (!rec || !username || rec.passHash !== await sha256Hex(`${rec.salt}:${password}`)) return jsonResponse({ error: "Incorrect username or password" }, 401, corsHeaders);
      const token = crypto.randomUUID();
      await env.SITE_DATA.put(`leadsession:${token}`, JSON.stringify({ username, expiresAt: Date.now() + SESSION_TTL * 1000 }), { expirationTtl: SESSION_TTL });
      const headers = new Headers({ "Content-Type": "application/json", ...corsHeaders });
      headers.set("Set-Cookie", leadCookie(token, SESSION_TTL));
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
    }

    if (path === "/api/clubadmin/password" && request.method === "POST") {
      const lead = await getLead(request);
      if (!lead) return jsonResponse({ error: "Please log in again" }, 401, corsHeaders);
      let body;
      try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const next = String(body.password || "");
      if (next.length < 8) return jsonResponse({ error: "Use at least 8 characters" }, 400, corsHeaders);
      let rec;
      try { rec = JSON.parse((await env.SITE_DATA.get(`clublead:${lead.username}`)) || "null"); } catch { rec = null; }
      if (!rec) return jsonResponse({ error: "Not found" }, 404, corsHeaders);
      if (rec.passHash === await sha256Hex(`${rec.salt}:${next}`)) return jsonResponse({ error: "Pick a new password, different from the one you were given" }, 400, corsHeaders);
      rec.salt = crypto.randomUUID(); rec.passHash = await sha256Hex(`${rec.salt}:${next}`); rec.mustChange = false;
      await env.SITE_DATA.put(`clublead:${lead.username}`, JSON.stringify(rec));
      return jsonResponse({ ok: true }, 200, corsHeaders);
    }

    if (path === "/api/clubadmin/logout" && request.method === "POST") {
      const t = getLeadToken(request);
      if (t) await env.SITE_DATA.delete(`leadsession:${t}`).catch(() => {});
      const headers = new Headers({ "Content-Type": "application/json", ...corsHeaders });
      headers.set("Set-Cookie", leadCookie("", 0));
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
    }

    if (path === "/api/admin/session" && request.method === "GET") {
      const tok = getSessionToken(request), loggedIn = await isValidSession(tok);
      const lead = await getLead(request);
      const headers = { ...corsHeaders, "Cache-Control": "no-store" };
      if (loggedIn) { // used within the week = stays signed in for another 7 days (so the main admin isn't asked again every game night). At most one renewal a day.
        try { const s = JSON.parse(await env.SITE_DATA.get(`session:${tok}`)); if (s && s.expiresAt - Date.now() < (SESSION_TTL - 86400) * 1000) { s.expiresAt = Date.now() + SESSION_TTL * 1000; await env.SITE_DATA.put(`session:${tok}`, JSON.stringify(s), { expirationTtl: SESSION_TTL }); headers["Set-Cookie"] = setSessionCookie(tok); } } catch {}
      }
      return jsonResponse({ loggedIn, lead }, 200, headers);
    }

    // A lead may only use these admin routes, and only for their own clubs. Anything else stays full-admin.
    let leadCtx = null;
    if (path.startsWith("/api/admin/") && !(await isValidSession(getSessionToken(request)))) {
      const lead = await getLead(request);
      if (lead) {
        const own = new Set(lead.clubs);
        const memberOf = async (clubId, userId) => (await readClubMemberIds(env, clubId)).includes(userId);
        const inAnyOwn = async (userId) => { for (const c of lead.clubs) if (await memberOf(c, userId)) return true; return false; };
        const seg = path.split("/").slice(3).map((x) => decodeURIComponent(x));
        const M = request.method;
        let ok = false;
        if (path === "/api/admin/club-members" && M === "GET") ok = true;
        else if (path === "/api/admin/users" && M === "GET") ok = true;
        else if (path === "/api/admin/join-requests" && M === "GET") ok = true;
        else if (path === "/api/admin/calendar-event" && M === "POST") ok = true;
        else if (path === "/api/admin/wa-templates" && M === "GET") ok = true;
        else if (path === "/api/admin/reminders/last" && M === "GET") ok = true;
        else if (path === "/api/admin/push/send" && M === "POST") {
          // Reminders go only to people in the clubs they lead; anyone else in the list is silently dropped.
          ok = true;
          let b = {};
          try { b = await request.clone().json(); } catch {}
          const mine = [];
          for (const id of (Array.isArray(b.userIds) ? b.userIds.map(String) : []).slice(0, 500)) if (await inAnyOwn(id)) mine.push(id);
          request = new Request(request.url, { method: "POST", headers: request.headers, body: JSON.stringify({ ...b, userIds: mine }) });
        }
        else if (seg[0] === "join-requests" && seg.length === 4 && M === "POST") ok = own.has(seg[1]);
        else if (seg[0] === "join-requests" && seg.length === 3 && seg[2] === "answer" && M === "POST") ok = true; // only their own clubs, checked in the handler
        else if (seg[0] === "club-cal") ok = true; // ownership of the club is checked inside the handlers
        else if (seg[0] === "club-events" && own.has(seg[1]) && ((seg.length === 2 && (M === "GET" || M === "POST")) || (seg.length === 3 && M === "DELETE"))) ok = true;
        else if (seg[0] === "club-members" && own.has(seg[1])) {
          if (seg.length === 2 && M === "POST") ok = true;
          // A club admin can ADD people to their club and take someone OUT of their club — but never edit a profile (name, phone, PIN…) or reset a PIN.
          else if (seg.length === 3 && M === "DELETE") ok = await memberOf(seg[1], seg[2]);
        }
        // They can open the full profile of anyone in their clubs AND of anyone who has asked to join / is on standby for one of their clubs.
        else if (seg[0] === "users" && seg.length === 3 && seg[2] === "profile" && M === "GET") {
          ok = await inAnyOwn(seg[1]);
          if (!ok) {
            for (const c of lead.clubs) if (await env.SITE_DATA.get(joinReqKey(c, seg[1]))) { ok = true; break; }
            if (!ok) { const tu = await readUser(env, seg[1]); ok = !!(tu && Array.isArray(tu.waitlist) && tu.waitlist.some((c) => own.has(c))); }
          }
        }
        else if (seg[0] === "users" && seg.length === 3 && seg[2] === "archive" && M === "PUT") ok = await inAnyOwn(seg[1]);
        else if (seg[0] === "users" && seg.length === 3 && seg[2] === "reminded" && M === "POST") ok = await inAnyOwn(seg[1]);
        else if (seg[0] === "users" && seg.length === 3 && seg[2] === "clubs" && M === "PUT") {
          ok = await inAnyOwn(seg[1]);
          if (ok) {
            // They can only add/remove the clubs they lead; the person's other clubs are left exactly as they are.
            let b = {};
            try { b = await request.clone().json(); } catch {}
            const current = await allClubIdsContaining(env, seg[1]);
            const wanted = (Array.isArray(b.clubs) ? b.clubs.map(String) : []).filter((c) => own.has(c));
            const merged = [...new Set([...current.filter((c) => !own.has(c)), ...wanted])];
            request = new Request(request.url, { method: "PUT", headers: request.headers, body: JSON.stringify({ clubs: merged }) });
          }
        }
        if (!ok) return jsonResponse({ error: "Club leads can't do that" }, 403, corsHeaders);
        leadCtx = lead;
      }
    }

    // ---- Auth guard for editor and writes ----

    const requiresAuth = path === "/editor" || (path.startsWith("/api/data/") && request.method === "POST") || path.startsWith("/api/admin/club-members") || path.startsWith("/api/admin/join-requests") || path.startsWith("/api/admin/event-suggestions") || path.startsWith("/api/admin/resource-suggestions") || path.startsWith("/api/admin/club-events") || path.startsWith("/api/admin/club-cal") || path.startsWith("/api/admin/event-form") || path === "/api/admin/users" || path.startsWith("/api/admin/users/") || path.startsWith("/api/admin/import-phones") || path.startsWith("/api/admin/push") || path.startsWith("/api/admin/reminders") || path.startsWith("/api/admin/calendar-event") || path.startsWith("/api/admin/resource") || path.startsWith("/api/admin/sitetext") || path.startsWith("/api/admin/club-ideas") || path.startsWith("/api/admin/reviews") || path.startsWith("/api/admin/app-config") || path.startsWith("/api/admin/clubs") || path.startsWith("/api/admin/club-leads") || path.startsWith("/api/admin/labels") || path.startsWith("/api/admin/d1-") || path.startsWith("/api/admin/backup") || path.startsWith("/api/admin/wa-templates") || path.startsWith("/api/admin/email-preview") || path.startsWith("/api/admin/albums") || path.startsWith("/api/admin/spotlight") || path.startsWith("/api/admin/apply") || path.startsWith("/api/admin/reports") || path.startsWith("/api/admin/finance");

    if (requiresAuth && !leadCtx) {
      const token = getSessionToken(request);
      const valid = await isValidSession(token);
      if (!valid) {
        if (path === "/editor") {
          const error = url.searchParams.get("error");
          const html = `<!DOCTYPE html>
<html>
<head>
  <title>4DASISTAS Editor — Login</title>
  <style>
    body { font-family: system-ui; max-width: 400px; margin: 80px auto; padding: 20px; text-align: center; }
    input { width: 100%; padding: 12px; margin: 10px 0; font-size: 16px; box-sizing: border-box; }
    button { width: 100%; padding: 12px; background: #373d3b; color: white; border: none; font-size: 16px; cursor: pointer; }
    .error { color: #c00; }
  </style>
</head>
<body>
  <h1>4DASISTAS Editor</h1>
  ${error === '1' ? '<p class="error">Invalid password. Please try again.</p>' : ''}${error === '2' ? '<p class="error">Server misconfigured: the ADMIN_PASSWORD secret is not set, so nobody can log in. Set it with <code>npx wrangler secret put ADMIN_PASSWORD</code>.</p>' : ''}
  <form method="POST" action="/login">
    <input type="password" name="password" placeholder="Admin password" required autofocus>
    <button type="submit">Login</button>
  </form>
  <p style="margin-top: 20px; font-size: 12px; color: #666;">Enter the admin password to access the editor.</p>
</body>
</html>`;
          return new Response(html, {
            headers: { "Content-Type": "text/html", ...corsHeaders },
          });
        }
        return new Response("Unauthorized", { status: 401, headers: corsHeaders });
      }
    }

    // ---- API routes ----


    // Editable display names for resource categories and event genres (keys stay fixed; only the words people see change).
    const LABEL_KEYS = { resource: RESOURCE_CATEGORIES, event: ["sports", "activities", "functions", "trips", "mosqueprograms"] };
    if (path === "/api/labels" && request.method === "GET") {
      let o = {};
      try { o = JSON.parse((await env.SITE_DATA.get("labels")) || "{}") || {}; } catch {}
      return jsonResponse({ resource: o.resource || {}, event: o.event || {}, resourceCustom: o.resourceCustom || [], resourceHidden: o.resourceHidden || [] }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
    }
    if (path === "/api/admin/labels" && request.method === "PUT") {
      let body;
      try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const prev = await readLabels(env);
      const word = (v) => String(v || "").replace(/[\x00-\x1f<>]/g, " ").trim().slice(0, 40);
      const out = { resource: {}, event: {} };
      // Custom / hidden genres are kept as they were unless this save sends them.
      out.resourceCustom = (Array.isArray(body.resourceCustom) ? body.resourceCustom : prev.resourceCustom || [])
        .map((c) => [String((c || [])[0] || ""), word((c || [])[1])]).filter((c) => /^c-[a-z0-9-]{1,40}$/.test(c[0]) && c[1]).slice(0, 40);
      const known = RESOURCE_CATEGORIES.concat(out.resourceCustom.map((c) => c[0]));
      out.resourceHidden = (Array.isArray(body.resourceHidden) ? body.resourceHidden : prev.resourceHidden || []).filter((k) => known.includes(k));
      for (const group of ["resource", "event"]) {
        for (const key of LABEL_KEYS[group]) {
          const v = word((body[group] || {})[key]);
          if (v) out[group][key] = v;
        }
      }
      await env.SITE_DATA.put("labels", JSON.stringify(out));
      return jsonResponse({ ok: true, ...out }, 200, corsHeaders);
    }

    // Admin only: create / list / edit / delete club-lead logins (a scoped admin for one or more clubs).
    if (path === "/api/admin/club-leads" && request.method === "GET") {
      const out = [];
      for (const k of (await env.SITE_DATA.list({ prefix: "clublead:" })).keys) {
        try { const r = JSON.parse(await env.SITE_DATA.get(k.name)); if (r) out.push({ username: r.username, name: r.name, clubs: r.clubs || [], createdAt: r.createdAt || 0 }); } catch {}
      }
      return jsonResponse({ leads: out }, 200, corsHeaders);
    }
    if (path === "/api/admin/club-leads" && request.method === "POST") {
      let body;
      try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const name = String(body.name || "").trim().slice(0, 60);
      const username = String(body.username || "").trim().toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 40);
      const password = String(body.password || "");
      const clubs = (Array.isArray(body.clubs) ? body.clubs : []).map(String);
      if (!name || !username) return jsonResponse({ error: "Name and username are required" }, 400, corsHeaders);
      if (password.length < 6) return jsonResponse({ error: "Password must be at least 6 characters" }, 400, corsHeaders);
      if (!clubs.length) return jsonResponse({ error: "Pick at least one club" }, 400, corsHeaders);
      if (await env.SITE_DATA.get(`clublead:${username}`)) return jsonResponse({ error: "That username is already taken" }, 409, corsHeaders);
      const salt = crypto.randomUUID();
      const rec = { username, name, clubs, salt, passHash: await sha256Hex(`${salt}:${password}`), createdAt: Date.now(), mustChange: true };
      await env.SITE_DATA.put(`clublead:${username}`, JSON.stringify(rec));
      return jsonResponse({ ok: true, username }, 201, corsHeaders);
    }
    const leadAdminMatch = path.match(/^\/api\/admin\/club-leads\/([^/]+)\/?$/);
    if (leadAdminMatch && (request.method === "PUT" || request.method === "DELETE")) {
      const username = decodeURIComponent(leadAdminMatch[1]).toLowerCase();
      let rec;
      try { rec = JSON.parse((await env.SITE_DATA.get(`clublead:${username}`)) || "null"); } catch { rec = null; }
      if (!rec) return jsonResponse({ error: "Not found" }, 404, corsHeaders);
      if (request.method === "DELETE") {
        await env.SITE_DATA.delete(`clublead:${username}`);
        return jsonResponse({ ok: true }, 200, corsHeaders);
      }
      let body;
      try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      if (body.name !== undefined) rec.name = String(body.name).trim().slice(0, 60) || rec.name;
      if (Array.isArray(body.clubs)) { if (!body.clubs.length) return jsonResponse({ error: "Pick at least one club" }, 400, corsHeaders); rec.clubs = body.clubs.map(String); }
      if (body.password) {
        if (String(body.password).length < 6) return jsonResponse({ error: "Password must be at least 6 characters" }, 400, corsHeaders);
        rec.salt = crypto.randomUUID(); rec.passHash = await sha256Hex(`${rec.salt}:${body.password}`); rec.mustChange = true;
      }
      await env.SITE_DATA.put(`clublead:${username}`, JSON.stringify(rec));
      return jsonResponse({ ok: true }, 200, corsHeaders);
    }

    // Admin: manage club members / reset PINs (session-cookie gated above)
    if (path === "/api/admin/club-members" && request.method === "GET") {
      const SEEN = await seenMap(env);
      const out = {};
      for (const clubId of await clubIdList(env)) {
        if (leadCtx && !leadCtx.clubs.includes(clubId)) continue;
        out[clubId] = (await resolveClubMembers(env, clubId)).map((u) => ({ ...publicUser(u), phone: u.phone || "", createdAt: u.createdAt || 0, ...seenOf(SEEN, u) })); // phone + activity: admin-only
      }
      return jsonResponse(out, 200, corsHeaders);
    }

    // ---- Admin: see everyone's general availability by name (the public /all endpoint above
    // already returns names to any signed-in member too - this is kept for a pre-login/guest-cookie
    // admin view) ----
    if (path === "/api/admin/event-suggestions-history" && request.method === "GET") {
      if (leadCtx) return jsonResponse({ error: "Main admin only" }, 403, corsHeaders);
      const list = await env.SITE_DATA.list({ prefix: "sughist:" }), out = [];
      for (const k of list.keys) { try { out.push(JSON.parse(await env.SITE_DATA.get(k.name))); } catch {} }
      out.sort((a, b) => (b.decidedAt || 0) - (a.decidedAt || 0));
      return jsonResponse({ history: out.filter(Boolean).slice(0, 300) }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
    }
    if (path === "/api/admin/event-suggestions" && request.method === "GET") {
      const list = await env.SITE_DATA.list({ prefix: "eventsug:" });
      const out = [];
      for (const k of list.keys) { try { out.push(JSON.parse(await env.SITE_DATA.get(k.name))); } catch {} }
      out.sort((a, b) => a.date.localeCompare(b.date));
      const withUrl = [];
      for (const x of out.filter(Boolean)) withUrl.push({ ...x, reviewUrl: await reviewUrlFor(env, "event", x.id) });
      return jsonResponse({ suggestions: withUrl }, 200, corsHeaders);
    }
    if (path === "/api/admin/resource-suggestions" && request.method === "GET") {
      const list = await env.SITE_DATA.list({ prefix: "ressug:" });
      const out = [];
      for (const k of list.keys) { try { out.push(JSON.parse(await env.SITE_DATA.get(k.name))); } catch {} }
      out.sort((a, b) => (a.at || 0) - (b.at || 0));
      const withUrl = [];
      for (const x of out.filter(Boolean)) withUrl.push({ ...x, reviewUrl: await reviewUrlFor(env, "resource", x.id) });
      return jsonResponse({ suggestions: withUrl }, 200, corsHeaders);
    }
    const adminResSugMatch = path.match(/^\/api\/admin\/resource-suggestions\/([^/]+)\/?$/);
    if (adminResSugMatch && request.method === "DELETE") {
      { const k = `ressug:${decodeURIComponent(adminResSugMatch[1])}`, raw = await env.SITE_DATA.get(k); if (raw) { const sp = new URL(request.url).searchParams, oc = sp.get("outcome") === "accepted" ? "accepted" : "rejected", why = String(sp.get("reason") || "").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, " ").trim().slice(0, 500); await sugArchive(env, "resource", raw, oc, why); await emailSubmitterDecision(env, "resource", raw, oc, why); } }
      await env.SITE_DATA.delete(`ressug:${decodeURIComponent(adminResSugMatch[1])}`);
      return jsonResponse({ ok: true }, 200, corsHeaders);
    }
    const adminSugMatch = path.match(/^\/api\/admin\/event-suggestions\/([^/]+)\/?$/);
    if (adminSugMatch && request.method === "DELETE") {
      { const k = `eventsug:${decodeURIComponent(adminSugMatch[1])}`, raw = await env.SITE_DATA.get(k); if (raw) { const sp = new URL(request.url).searchParams, oc = sp.get("outcome") === "accepted" ? "accepted" : "rejected", why = String(sp.get("reason") || "").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, " ").trim().slice(0, 500); await sugArchive(env, "event", raw, oc, why); await emailSubmitterDecision(env, "event", raw, oc, why); } }
      await env.SITE_DATA.delete(`eventsug:${decodeURIComponent(adminSugMatch[1])}`);
      return jsonResponse({ ok: true }, 200, corsHeaders);
    }

    if (path === "/api/admin/app-config" && (request.method === "GET" || request.method === "PUT")) {
      if (leadCtx) return jsonResponse({ error: "Main admin only" }, 403, corsHeaders);
      let c = {}; try { c = JSON.parse((await env.SITE_DATA.get("appconfig")) || "{}"); } catch {}
      if (request.method === "PUT") {
        let body; try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
        c.minBuild = Math.max(0, Math.round(Number(body.minBuild) || 0)); if (body.message !== undefined) c.message = String(body.message || "").slice(0, 200);
        await env.SITE_DATA.put("appconfig", JSON.stringify(c));
      }
      return jsonResponse({ minBuild: Number(c.minBuild) || 0, message: c.message || "" }, 200, corsHeaders);
    }


    const adminIdeaMatch = path.match(/^\/api\/admin\/club-ideas\/([^/]+)\/([^/]+)\/?$/);
    if (adminIdeaMatch && (request.method === "DELETE" || request.method === "PUT")) {
      const clubId = decodeURIComponent(adminIdeaMatch[1]);
      const ideaId = decodeURIComponent(adminIdeaMatch[2]);
      const ideas = await readClubIdeas(env, clubId);
      const idea = ideas.find((i) => i.id === ideaId);
      if (!idea) return jsonResponse({ error: "Option not found" }, 404, corsHeaders);
      if (request.method === "DELETE") {
        const rest = ideas.filter((i) => i.id !== ideaId);
        await writeClubIdeas(env, clubId, rest);
        return jsonResponse({ ideas: sortedPublicIdeas(rest, null) }, 200, corsHeaders);
      }
      let body;
      try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      if (body.title !== undefined) {
        const title = String(body.title || "").replace(/[\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim();
        if (title.length < 3 || title.length > 80) return jsonResponse({ error: "The title needs 3–80 characters" }, 400, corsHeaders);
        idea.title = title;
      }
      _calIdeaCache = null;
      if (body.mapUrl !== undefined) {
        const mapUrl = String(body.mapUrl || "").trim() === "" ? "" : isGoogleMapsUrl(body.mapUrl);
        if (mapUrl === null) return jsonResponse({ error: "That isn't a Google Maps link" }, 400, corsHeaders);
        idea.mapUrl = mapUrl;
      }
      if (body.cuisine !== undefined) {
        const cuisine = sanitizeCuisine(body.cuisine);
        if (clubId === CUISINE_CLUB_ID && cuisine.length < 2) return jsonResponse({ error: "The cuisine type is required for this club" }, 400, corsHeaders);
        if (cuisine) idea.cuisine = cuisine; else delete idea.cuisine;
      }
      if (body.date !== undefined) {
        const date = String(body.date || "").trim();
        if (date && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date + "T00:00:00Z")))) return jsonResponse({ error: "Date must look like 2026-10-03" }, 400, corsHeaders);
        idea.date = date;
      }
      if (body.price !== undefined) {
        const price = sanitizePrice(body.price);
        if (price) idea.price = price; else delete idea.price;
      }
      if (body.emoji !== undefined) {
        const em = String(body.emoji || "").trim().slice(0, 8);
        if (em) idea.emoji = em; else idea.emoji = pickIdeaEmoji(idea.title, idea.cuisine, "");
      }
      if (body.done !== undefined) {
        // "We did this one" + when (admin only). A done idea stops taking votes.
        if (body.done === true) {
          const doneDate = String(body.doneDate || "").trim();
          if (doneDate && (!/^\d{4}-\d{2}-\d{2}$/.test(doneDate) || Number.isNaN(Date.parse(doneDate + "T00:00:00Z")))) return jsonResponse({ error: "The 'done on' date must look like 2026-10-03" }, 400, corsHeaders);
          idea.done = true; idea.doneDate = doneDate;
        } else { delete idea.done; delete idea.doneDate; }
      }
      if (body.votes !== undefined) {
        const want = Number(body.votes);
        if (!Number.isInteger(want) || want < 0 || want > 9999) return jsonResponse({ error: "Votes must be a whole number from 0 to 9999" }, 400, corsHeaders);
        idea.adjust = want - ideaPeople(idea).voters.length;
      }
      await writeClubIdeas(env, clubId, ideas);
      return jsonResponse({ ideas: sortedPublicIdeas(ideas, null) }, 200, corsHeaders);
    }

    // ---- Admin: approve / decline club join requests ----
    if (path === "/api/admin/join-requests" && request.method === "GET") {
      const roster = await readClubRoster(env);
      const out = [], startClubs = await clubStartLimit(env), memberLists = {}, reqs = (await listJoinRequests(env)).sort((a, b) => a.at - b.at), first = new Set();
      await Promise.all(roster.map(async (c) => { memberLists[c.id] = await readClubMemberIds(env, c.id); }));
      const same = (a, b) => String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
      for (const r of reqs) {
        if (leadCtx && !leadCtx.clubs.includes(r.clubId)) continue;
        const user = await readUser(env, r.userId);
        if (!user) continue;
        // Everything this person picked, favourites first, minus the clubs they're already in. The first ones (up to the starting number) come ticked.
        const inClubs = roster.filter((c) => !COMMUNITY_CLUBS.has(c.id) && memberLists[c.id].includes(r.userId)).length, asked = reqs.filter((x) => x.userId === r.userId).map((x) => x.clubId);
        const rankedIds = ((user.form && Array.isArray(user.form.ranked)) ? user.form.ranked : []).map((t) => (roster.find((c) => same(c.title, t)) || {}).id).filter(Boolean);
        const picks = [...new Set([...rankedIds, ...asked, ...(Array.isArray(user.waitlist) ? user.waitlist : [])])].map((id) => roster.find((c) => c.id === id)).filter((c) => c && !memberLists[c.id].includes(r.userId) && (!leadCtx || leadCtx.clubs.includes(c.id))).map((c) => ({ id: c.id, title: c.title, asked: asked.includes(c.id), link: !!c.signup }));
        let room = Math.max(0, startClubs - inClubs); for (const p of [...picks.filter((x) => x.asked), ...(leadCtx ? [] : picks.filter((x) => !x.asked))]) if (room > 0) { p.tick = true; room--; }
        const lead1 = !first.has(r.userId); first.add(r.userId); // the picture is only sent once per person
        out.push({ picks, ...(lead1 && user.photo ? { photo: user.photo } : {}), email: user.email || "", chitchat: !!(user.form && user.form.chitchat), clubId: r.clubId, clubTitle: (roster.find((c) => c.id === r.clubId) || {}).title || r.clubId, userId: r.userId, name: user.name, username: user.username, phone: user.phone || "", at: r.at, ranked: (user.form && Array.isArray(user.form.ranked)) ? user.form.ranked : [], why: r.why || ((user.form && user.form.why) ? String(user.form.why).slice(0, 300) : ""), commit: r.commit === true, lead: (user.form && user.form.lead) || "", standby: Array.isArray(user.waitlist) ? user.waitlist : [], inClubs, startClubs });
      }
      return jsonResponse({ requests: out }, 200, corsHeaders);
    }
    // One answer per PERSON: the ticked clubs are accepted together, anything else they asked for is saved for later (or, with decline, all their requests are declined).
    const adminJoinAnswerMatch = path.match(/^\/api\/admin\/join-requests\/([^/]+)\/answer\/?$/);
    if (adminJoinAnswerMatch && request.method === "POST") {
      const user = await readUser(env, decodeURIComponent(adminJoinAnswerMatch[1])); if (!user) return jsonResponse({ error: "That member no longer exists" }, 404, corsHeaders);
      let b; try { b = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const roster = await readClubRoster(env), mine = (id) => !leadCtx || leadCtx.clubs.includes(id), title = (id) => (roster.find((c) => c.id === id) || {}).title || "the club";
      const pending = (await pendingClubIdsFor(env, user.id)).filter(mine), saved = Array.isArray(user.waitlist) ? user.waitlist : [], decline = b.decline === true;
      const accept = decline ? [] : [...new Set((Array.isArray(b.accept) ? b.accept : []).map(String))].slice(0, 30);
      if (!decline && !accept.length) return jsonResponse({ error: "Tick at least one club first" }, 400, corsHeaders);
      if (accept.some((id) => !roster.some((c) => c.id === id))) return jsonResponse({ error: "That club no longer exists" }, 404, corsHeaders);
      if (leadCtx && accept.some((id) => !mine(id) || !(pending.includes(id) || saved.includes(id)))) return jsonResponse({ error: "Club leads can't do that" }, 403, corsHeaders);
      const add = []; // check every club has room before changing anything
      for (const id of accept) { const ids = await readClubMemberIds(env, id); if (ids.includes(user.id)) continue; const full = await clubFullMsg(env, id); if (full) return jsonResponse({ error: full }, 409, corsHeaders); add.push([id, ids]); }
      for (const [id, ids] of add) await writeClubMemberIds(env, id, [...ids, user.id]);
      const rk = (id) => { const i = ((user.form && user.form.ranked) || []).findIndex((t) => String(t).toLowerCase() === title(id).toLowerCase()); return i < 0 ? 99 : i; };
      const later = decline ? [] : pending.filter((id) => !accept.includes(id)).sort((x, y) => rk(x) - rk(y)); // still favourites first
      if (!decline) { const w = [...new Set([...later, ...saved])].filter((id) => !accept.includes(id)); if (JSON.stringify(w) !== JSON.stringify(saved)) { const u2 = (await readUser(env, user.id)) || user; u2.waitlist = w; await writeUser(env, u2); } }
      for (const id of new Set([...pending, ...accept])) await env.SITE_DATA.delete(joinReqKey(id, user.id));
      const told = decline ? pending : accept;
      if (told.length) try {
        const noticeKey = `notice:${user.id}`, existing = JSON.parse((await env.SITE_DATA.get(noticeKey)) || "[]");
        for (const id of told) existing.push({ id: crypto.randomUUID(), type: decline ? "declined" : "accepted", clubId: id, clubTitle: title(id), at: Date.now() });
        await env.SITE_DATA.put(noticeKey, JSON.stringify(existing.slice(-10)));
        const names = told.map(title), list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0];
        ctx.waitUntil(sendPushToUser(env, user.id, decline ? { title: "Update on your request", body: `Your request to join ${list} wasn't approved this time.`, url: "/#/clubs", cat: "clubs" } : { title: "You're in! 🎉", body: `Your request to join ${list} was approved.`, url: "/#/clubs", cat: "clubs" }).catch(() => {}));
      } catch {}
      return jsonResponse({ ok: true, accepted: accept, later, declined: decline ? pending : [] }, 200, corsHeaders);
    }
    const adminJoinActionMatch = path.match(/^\/api\/admin\/join-requests\/([^/]+)\/([^/]+)\/(accept|decline)\/?$/);
    if (adminJoinActionMatch && request.method === "POST") {
      const clubId = decodeURIComponent(adminJoinActionMatch[1]);
      const userId = decodeURIComponent(adminJoinActionMatch[2]);
      const key = joinReqKey(clubId, userId);
      if (!(await env.SITE_DATA.get(key))) return jsonResponse({ error: "That request is no longer pending" }, 404, corsHeaders);
      if (adminJoinActionMatch[3] === "accept") {
        if (!(await readUser(env, userId))) { await env.SITE_DATA.delete(key); return jsonResponse({ error: "That member no longer exists" }, 404, corsHeaders); }
        if (!(await isKnownClubId(env, clubId))) return jsonResponse({ error: "That club no longer exists" }, 404, corsHeaders);
        const ids = await readClubMemberIds(env, clubId);
        if (!ids.includes(userId)) { const full = await clubFullMsg(env, clubId); if (full) return jsonResponse({ error: full }, 409, corsHeaders); ids.push(userId); await writeClubMemberIds(env, clubId, ids); }
      }
      await env.SITE_DATA.delete(key);
      // Tell the member next time they open the app (shown once, then cleared): accepted or not approved.
      try {
        const noticeKey = `notice:${userId}`;
        const existing = JSON.parse((await env.SITE_DATA.get(noticeKey)) || "[]");
        const clubTitle = ((await readClubRoster(env)).find((c) => c.id === clubId) || {}).title || "the club";
        existing.push({ id: crypto.randomUUID(), type: adminJoinActionMatch[3] === "accept" ? "accepted" : "declined", clubId, clubTitle, at: Date.now() });
        await env.SITE_DATA.put(noticeKey, JSON.stringify(existing.slice(-10)));
        ctx.waitUntil(sendPushToUser(env, userId, adminJoinActionMatch[3] === "accept" ? { title: "You're in! 🎉", body: `Your request to join ${clubTitle} was approved.`, url: "/#/clubs", cat: "clubs" } : { title: "Update on your request", body: `Your request to join ${clubTitle} wasn't approved this time.`, url: "/#/clubs", cat: "clubs" }).catch(() => {}));
      } catch {}
      return jsonResponse({ ok: true }, 200, corsHeaders);
    }

    const adminClubMembersCreateMatch = path.match(/^\/api\/admin\/club-members\/([^/]+)\/?$/);
    if (adminClubMembersCreateMatch && request.method === "POST") {
      const clubId = decodeURIComponent(adminClubMembersCreateMatch[1]);
      let body;
      try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const memberIds = await readClubMemberIds(env, clubId);

      // Adding someone who already has a profile (picked from the existing-members list) just
      // puts them in this club too - the username/login/edit tools are where their clubs get
      // changed, so this form only ever creates brand-new people now.
      if (body.existingUserId) {
        const user = await readUser(env, String(body.existingUserId));
        if (!user) return jsonResponse({ error: "That member no longer exists" }, 404, corsHeaders);
        if (!memberIds.includes(user.id)) {
          const full = await clubFullMsg(env, clubId); if (full) return jsonResponse({ error: full }, 409, corsHeaders);
          memberIds.push(user.id);
          await writeClubMemberIds(env, clubId, memberIds);
        }
        return jsonResponse({ id: user.id, name: user.name, username: user.username, addedExisting: true }, 200, corsHeaders);
      }

      const name = String(body.name || "").trim().slice(0, 60);
      if (!name) return jsonResponse({ error: "Name is required" }, 400, corsHeaders);
      const username = await generateUniqueUsername(env, name);
      if (!username) return jsonResponse({ error: "Please enter a first name and last initial (e.g. Amina K.)" }, 400, corsHeaders);
      if (clubId !== "none" && !(await isKnownClubId(env, clubId))) return jsonResponse({ error: "That club no longer exists" }, 404, corsHeaders);
      // Same person as an existing profile: stop and offer that one, unless the admin says it's someone else.
      return oneAccountAtATime(env, async () => {
      if (body.allowDuplicate !== true) { const { any } = await findSamePerson(env, { name, phone: sanitizePhone(body.phone) }); if (any) return jsonResponse({ error: `${any.name} already has an account${any.username ? ` (@${any.username})` : ""}.`, duplicate: true, existing: { id: any.id, name: any.name, username: any.username || "" } }, 409, corsHeaders); }
      // Not everyone has an account yet — admin-created profiles all start on the same PIN 1234 so
      // Lujane doesn't have to hand out/track a different code per person; the member is required to
      // pick their own on first sign-in (mustChangePin, enforced client-side right after /api/login).
      const pin = "1234";
      const user = { id: crypto.randomUUID(), name, username, pinHash: await sha256Hex(pin), photo: null, createdAt: Date.now(), mustChangePin: true };
      const phone = sanitizePhone(body.phone);
      if (phone) user.phone = phone;
      await writeUser(env, user);
      await reserveUsername(env, username, user.id);
      if (body.allowDuplicate === true) await keepApart(env, user.id, (await listAllUsers(env)).filter((u) => u && u.name && nameMatch(u.name, name)).map((u) => u.id)); // she said it's someone else: never merge them
      if (clubId !== "none") { memberIds.push(user.id); await writeClubMemberIds(env, clubId, memberIds); } // 'none' = a profile with no club yet
      return jsonResponse({ id: user.id, name: user.name, username: user.username, pin }, 201, corsHeaders);
      });
    }

    const adminMemberByIdMatch = path.match(/^\/api\/admin\/club-members\/([^/]+)\/([^/]+)\/?$/);
    if (adminMemberByIdMatch && request.method === "PUT") {
      const userId = decodeURIComponent(adminMemberByIdMatch[2]);
      let body;
      try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const user = await readUser(env, userId);
      if (!user) return jsonResponse({ error: "Not found" }, 404, corsHeaders);
      if (body.name !== undefined) {
        const name = String(body.name || "").trim().slice(0, 60);
        if (!name) return jsonResponse({ error: "Name is required" }, 400, corsHeaders);
        user.name = name;
      }
      if (body.username !== undefined) {
        const username = sanitizeUsername(body.username);
        if (!username) return jsonResponse({ error: "Username must look like firstname.initial (e.g. amina.k)" }, 400, corsHeaders);
        if (username !== user.username) {
          if (await findUserIdByUsername(env, username)) return jsonResponse({ error: "That username is already taken" }, 409, corsHeaders);
          await releaseUsername(env, user.username);
          await reserveUsername(env, username, user.id);
          user.username = username;
        }
      }
      if (body.pin !== undefined) {
        const pin = String(body.pin || "").trim();
        if (!/^\d{4}$/.test(pin)) return jsonResponse({ error: "PIN must be exactly 4 digits" }, 400, corsHeaders);
        user.pinHash = await sha256Hex(pin);
      }
      if (body.phone !== undefined) {
        const phone = sanitizePhone(body.phone);
        if (body.phone && !phone) return jsonResponse({ error: "That doesn't look like a phone number" }, 400, corsHeaders);
        if (phone) user.phone = phone; else delete user.phone;
      }
      await writeUser(env, user);
      return jsonResponse(publicUser(user), 200, corsHeaders);
    }

    const adminResetMatch = path.match(/^\/api\/admin\/club-members\/([^/]+)\/([^/]+)\/reset-pin\/?$/);
    if (adminResetMatch && request.method === "POST") {
      const userId = decodeURIComponent(adminResetMatch[2]);
      const user = await readUser(env, userId);
      if (!user) return jsonResponse({ error: "Not found" }, 404, corsHeaders);
      const pin = randomPin();
      user.pinHash = await sha256Hex(pin);
      await writeUser(env, user);
      return jsonResponse({ pin }, 200, corsHeaders);
    }

    const adminDeleteMatch = path.match(/^\/api\/admin\/club-members\/([^/]+)\/([^/]+)\/?$/);
    if (adminDeleteMatch && request.method === "DELETE") {
      const clubId = decodeURIComponent(adminDeleteMatch[1]);
      const userId = decodeURIComponent(adminDeleteMatch[2]);
      const memberIds = await readClubMemberIds(env, clubId);
      if (leadCtx && new URL(request.url).searchParams.get("keep") !== "1" && !(await allClubIdsContaining(env, userId)).some((c) => c !== clubId)) {
        return jsonResponse({ error: "They're only in this club — removing them would delete their profile, so ask the main admin." }, 409, corsHeaders);
      }
      await writeClubMemberIds(env, clubId, memberIds.filter(id => id !== userId));
      if (new URL(request.url).searchParams.get("keep") === "1") { // only leaves THIS club; the profile stays
        let emailed = false;
        if (new URL(request.url).searchParams.get("notify") === "1" && memberIds.includes(userId) && env.RESEND_API_KEY) {
          const u = await readUser(env, userId), to = u ? okEmail(u.email) : "", club = (await readClubRoster(env)).find((c) => c.id === clubId);
          if (to && club) {
            const wa = "https://wa.me/4dasistas";
            const html = emailShell(env, { emoji: "💛", title: "We're sorry to see you go", preheader: `Your ${club.title} membership`,
              body: `<p style="margin:0 0 10px">Hi ${escapeHtml(String(u.name || "").split(" ")[0])}, you've been removed from the <strong>${escapeHtml(club.title)}</strong> club. We're sorry to see you go.</p><p style="margin:0 0 10px">If you have any questions, please reply to this email or message 4DASISTAS on WhatsApp.</p><p style="margin:16px 0 4px">${emailBtn(wa, "Message us on WhatsApp", "#25a244")}</p>`,
              footer: "Your 4DASISTAS profile and any other clubs stay as they are." });
            const r = await postResend(env, { from: env.FROM_EMAIL || "4DASISTAS <updates@4dasistas.ca>", to: [to], reply_to: "admin@4dasistas.ca", subject: `We're sorry to see you go (${club.title})`, html }).catch(() => null);
            emailed = !!(r && r.ok);
          }
        }
        return jsonResponse({ ok: true, kept: true, emailed }, 200, corsHeaders);
      }
      // Only delete the global identity once they're not in any club anymore.
      const remainingClubs = await allClubIdsContaining(env, userId);
      if (!remainingClubs.length) {
        const user = await readUser(env, userId);
        if (user) await releaseUsername(env, user.username);
        await deleteUser(env, userId);
      }
      return jsonResponse({ ok: true }, 200, corsHeaders);
    }

    // Admin: change which clubs a member belongs to (add/remove any number at once)
    // Admin: EVERY profile, whether or not they're in a club yet (club-members only lists club members).
    if (path === "/api/admin/users" && request.method === "GET") {
      const SEEN = await seenMap(env);
      try {
      const clubsByUser = {};
      for (const clubId of await clubIdList(env)) {
        for (const uid of await readClubMemberIds(env, clubId)) (clubsByUser[uid] = clubsByUser[uid] || []).push(clubId);
      }
      const pendingByUser = {};
      for (const r of await listJoinRequests(env)) (pendingByUser[r.userId] = pendingByUser[r.userId] || []).push(r.clubId);
      const squadsByUser = {};
      for (const sid of Object.keys(SQUAD_TITLES)) for (const uid of await readSquadMemberIds(env, sid)) (squadsByUser[uid] = squadsByUser[uid] || []).push(SQUAD_TO_CLUB[sid]);
      const out = [];
      for (const u of await listAllUsers(env)) {
          if (u) out.push({ ...publicUser(u), waRemindedAt: u.waRemindedAt || 0, formRanked: (u.form && Array.isArray(u.form.ranked)) ? u.form.ranked : [], stayClubs: squadsByUser[u.id] || [], stayAt: u.stayConfirmedAt || 0, phone: u.phone || "", createdAt: u.createdAt || 0, ...seenOf(SEEN, u), archived: u.archived || null, clubs: clubsByUser[u.id] || [], pending: pendingByUser[u.id] || [], push: (await readPushSubs(env, u.id)).length > 0 });
      }
      if (leadCtx) return jsonResponse({ users: out.filter((u) => (u.clubs || []).some((c) => leadCtx.clubs.includes(c))).map((u) => ({ ...u, clubs: u.clubs.filter((c) => leadCtx.clubs.includes(c)), pending: (u.pending || []).filter((c) => leadCtx.clubs.includes(c)) })) }, 200, corsHeaders);
      if (!leadCtx) saveSnapshot(env, "snap:adminUsers", out);
      return jsonResponse({ users: out }, 200, corsHeaders);
      } catch (e) {
        // a KV limit/outage: show the last good copy of the profile list instead of an empty page
        const snap = leadCtx ? null : await readSnapshot(env, "snap:adminUsers");
        if (snap && Array.isArray(snap.data)) return jsonResponse({ users: snap.data, stale: true, staleAt: snap.at }, 200, corsHeaders);
        return jsonResponse({ error: "Cloudflare's free daily limit was reached — nothing was deleted. It resets at 8 PM Toronto time." }, 503, corsHeaders);
      }
    }
    // Admin: send a notification to chosen members (or everyone who turned notifications on).
    if (path === "/api/admin/push/send" && request.method === "POST") {
      let body;
      try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const title = String(body.title || "").replace(/[\x00-\x1f]/g, " ").trim().slice(0, 80);
      const text = String(body.body || "").replace(/[\x00-\x1f]/g, " ").trim().slice(0, 240);
      if (!title || !text) return jsonResponse({ error: "A title and a message are required" }, 400, corsHeaders);
      const link = typeof body.url === "string" && /^\/[#/A-Za-z0-9._~!$&'()*+,;=:@%-]*$/.test(body.url) ? body.url : "/";
      const ids = [...new Set((Array.isArray(body.userIds) ? body.userIds : []).map(String))].slice(0, 500);
      let sent = 0, noPush = 0, removed = 0, muted = 0;
      for (const id of ids) {
        const r = await sendPushToUser(env, id, { title, body: text, url: link, cat: NOTIF_CATS.includes(body.category) ? body.category : "announcements" });
        if (r.muted) muted++; else if (!r.devices) noPush++; else { sent += r.sent; removed += r.removed; }
      }
      await env.SITE_DATA.put("meta:lastRemind:push", JSON.stringify({ at: Date.now(), sent, noPush, asked: ids.length, title }));
      return jsonResponse({ sent, noPush, removed, muted, asked: ids.length }, 200, corsHeaders);
    }
    // Admin: when did I last remind people? (shown as a disclaimer before sending another one)
    if (path === "/api/admin/reminders/last" && request.method === "GET") {
      const read = async (k) => { try { return JSON.parse((await env.SITE_DATA.get(k)) || "null"); } catch { return null; } };
      return jsonResponse({ app: await read("meta:lastRemind:app"), push: await read("meta:lastRemind:push") }, 200, corsHeaders);
    }
    // Admin: delete a whole profile (not just one club membership): memberships, join requests, availability, username.
    // Admin: every account that shares its exact name with another one, and merging them all.
    if (path === "/api/admin/users-dupes") {
      if (!(await isAdminRequest(env, request))) return jsonResponse({ error: "Unauthorized" }, 401, corsHeaders);
      if (request.method === "POST") {
        let b = {}; try { b = await request.json(); } catch {}
        if (Array.isArray(b.same) && b.same.length === 2) { const n = await mergePair(env, b.same[0], b.same[1]); return n ? jsonResponse({ ok: true, merged: n }, 200, corsHeaders) : jsonResponse({ error: "One of those accounts is already gone" }, 404, corsHeaders); }
        if (Array.isArray(b.different) && b.different.length === 2) { await keepApart(env, String(b.different[0]), [String(b.different[1])]); return jsonResponse({ ok: true }, 200, corsHeaders); }
        return jsonResponse({ ok: true, ...(await mergeSomeDupes(env)) }, 200, corsHeaders);
      }
      const { groups, maybe, seen } = await findDupes(env);
      return jsonResponse({ groups: groups.map((g) => ({ name: g.keep.name, phone: g.keep.phone || (g.drops.find((d) => d.phone) || {}).phone || "", n: g.drops.length + 1 })), maybe: maybe.map((m) => m.map((u) => ({ id: u.id, name: u.name, username: u.username || "", phone: u.phone || "", seen: seen.get(u.id) || 0 }))) }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
    }
    // Admin: merge two accidental duplicate accounts. Without confirm it only previews; with confirm the account with more info is kept and the other is folded into it.
    if (path === "/api/admin/users-merge" && request.method === "POST") {
      if (!(await isAdminRequest(env, request))) return jsonResponse({ error: "Unauthorized" }, 401, corsHeaders); // main admin only
      let b; try { b = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const resolve = async (v) => { v = String(v || "").trim().toLowerCase(); if (!v) return null; const byId = await readUser(env, v).catch(() => null); if (byId) return byId; const id = await findUserIdByUsername(env, v); return id ? await readUser(env, id) : null; };
      const A = await resolve(b.a), B = await resolve(b.b);
      if (!A || !B || A.id === B.id) return jsonResponse({ error: "Couldn't find two different accounts for those usernames." }, 404, corsHeaders);
      const clubsOf = async (u) => { const out = []; for (const c of await clubIdList(env)) if ((await readClubMemberIds(env, c)).includes(u.id)) out.push(c); return out; };
      const stepRows = async (u) => ((await env.DB.prepare("SELECT COUNT(*) AS n FROM steps_daily WHERE user_id = ?").bind(u.id).first()) || {}).n || 0;
      const info = async (u) => { const filled = Object.entries(u).filter(([k, v]) => !["id", "pinHash", "token"].includes(k) && v != null && v !== "" && !(Array.isArray(v) && !v.length) && !(typeof v === "object" && !Array.isArray(v) && !Object.keys(v).length)).length; const clubs = await clubsOf(u), steps = await stepRows(u), hasAvail = !!(await readIaDoc(env, `m:${u.id}`)); return { id: u.id, name: u.name, username: u.username, filled, clubs, steps, hasAvail, score: filled * 3 + clubs.length * 2 + (hasAvail ? 4 : 0) + Math.min(steps, 30) / 3 }; };
      const iA = await info(A), iB = await info(B);
      const keepId = b.keep ? String(b.keep) : (iA.score >= iB.score ? A.id : B.id);
      if (![A.id, B.id].includes(keepId)) return jsonResponse({ error: "keep must be one of the two accounts" }, 400, corsHeaders);
      const K = keepId === A.id ? A : B, D = keepId === A.id ? B : A, iK = keepId === A.id ? iA : iB, iD = keepId === A.id ? iB : iA;
      if (!b.confirm) return jsonResponse({ preview: true, keep: iK, drop: iD }, 200, corsHeaders);
      await mergeAccounts(env, [{ keep: K, drops: [D] }]);
      return jsonResponse({ ok: true, kept: { id: K.id, name: K.name, username: K.username }, merged: { id: D.id, username: D.username } }, 200, corsHeaders);
    }
    const adminUserDeleteMatch = path.match(/^\/api\/admin\/users\/([^/]+)\/?$/);
    if (adminUserDeleteMatch && request.method === "DELETE") {
      const userId = decodeURIComponent(adminUserDeleteMatch[1]);
      const user = await readUser(env, userId);
      if (!user) return jsonResponse({ error: "Not found" }, 404, corsHeaders);
      for (const clubId of await clubIdList(env)) {
        const ids = await readClubMemberIds(env, clubId);
        if (ids.includes(userId)) await writeClubMemberIds(env, clubId, ids.filter((id) => id !== userId));
      }
      const reqKeys = await env.SITE_DATA.list({ prefix: "joinreq:" });
      for (const k of reqKeys.keys) if (k.name.split(":")[2] === userId) await env.SITE_DATA.delete(k.name);
      await deleteIaDoc(env, `m:${userId}`);
      _ideaAvailMemo = { at: 0, people: null };
      await env.SITE_DATA.delete(pushKey(userId));
      for (const sid of Object.keys(SQUAD_TITLES)) { await writeSquadMemberIds(env, sid, (await readSquadMemberIds(env, sid)).filter((x) => x !== userId)); await env.SITE_DATA.delete(squadReqKey(sid, userId)); }
      await releaseUsername(env, user.username);
      await deleteUser(env, userId); // their login token stops working because the user no longer exists
      return jsonResponse({ ok: true }, 200, corsHeaders);
    }
    // Admin: fill in phone numbers from the sign-up form's Formspree export ([{name, phone}]) - matches on the name
    // and only fills a profile that has no phone yet (never overwrites).
    if (path === "/api/admin/import-phones" && request.method === "POST") {
      let body;
      try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const rows = Array.isArray(body.rows) ? body.rows.slice(0, 3000) : [];
      const norm = (n) => String(n || "").toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
      const short = (n) => { const t = norm(n).split(" "); return t.length >= 2 ? `${t[0]} ${t[t.length - 1][0]}` : t[0] || ""; };
      const users = [];
      for (const u of await listAllUsers(env)) users.push(u);
      let updated = 0, alreadyHad = 0;
      const unmatched = [], ambiguous = [];
      for (const row of rows) {
        const phone = sanitizePhone(row && row.phone);
        const name = String((row && row.name) || "").trim();
        if (!name || !phone) continue;
        let hits = users.filter((u) => norm(u.name) === norm(name));
        if (!hits.length) hits = users.filter((u) => short(u.name) === short(name));
        if (!hits.length) { unmatched.push(name); continue; }
        if (hits.length > 1) { ambiguous.push(name); continue; }
        const u = hits[0];
        if (u.phone) { alreadyHad++; continue; }
        u.phone = phone; await writeUser(env, u); updated++;
      }
      return jsonResponse({ updated, alreadyHad, unmatched: unmatched.slice(0, 80), ambiguous: ambiguous.slice(0, 40), rows: rows.length }, 200, corsHeaders);
    }
    // Admin: one person's full profile (phone, joined, clubs, pending requests, last sign-in / activity)
    const adminUserProfileMatch = path.match(/^\/api\/admin\/users\/([^/]+)\/profile\/?$/);
    if (adminUserProfileMatch && request.method === "GET") {
      const SEEN = await seenMap(env);
      const userId = decodeURIComponent(adminUserProfileMatch[1]);
      const user = await readUser(env, userId);
      if (!user) return jsonResponse({ error: "Not found" }, 404, corsHeaders);
      // The last 5 events of their clubs that have happened: were they on the list or not?
      const inClubs = await allClubIdsContaining(env, user.id), todayIso = bmToronto(), roster = await readClubRoster(env), joinedIso = user.createdAt ? new Date(user.createdAt).toLocaleDateString("en-CA", { timeZone: "America/Toronto" }) : "";
      const recent = (await readClubCal(env)).map((e) => calFor(e, user.id)).filter((e) => !e.tbd && e.kind !== "idea" && e.date && e.date < todayIso && (!joinedIso || e.date >= joinedIso || (e.rsvps || []).some((x) => x.id === user.id && x.status === "going")) && calClubs(e).some((c) => inClubs.includes(c)))
        .sort((a, b) => b.date.localeCompare(a.date)).slice(0, 5)
        .map((e) => ({ id: e.id, title: e.title, date: e.date, club: calClubs(e).map((cid) => (roster.find((c) => c.id === cid) || {}).title).filter(Boolean).join(" × "), attended: (e.rsvps || []).some((x) => x.id === user.id && x.status === "going") }));
      return jsonResponse({
        recent,
        id: user.id, name: user.name, username: user.username, photo: user.photo || null,
        phone: user.phone || "", email: okEmail(user.email), createdAt: user.createdAt || 0, ...seenOf(SEEN, user), archived: user.archived || null, form: user.form || null, verified: !!user.verified, verifiedBy: user.verifiedBy || "",
        stayClubs: await legacySquadClubsOf(env, user.id), stayAt: user.stayConfirmedAt || 0,
        clubs: await allClubIdsContaining(env, user.id), pending: await pendingClubIdsFor(env, user.id), waitlist: Array.isArray(user.waitlist) ? user.waitlist : [],
      }, 200, corsHeaders);
    }
    const adminUserArchiveMatch = path.match(/^\/api\/admin\/users\/([^/]+)\/archive\/?$/);
    if (adminUserArchiveMatch && request.method === "PUT") {
      const userId = decodeURIComponent(adminUserArchiveMatch[1]);
      let body;
      try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const user = await readUser(env, userId);
      if (!user) return jsonResponse({ error: "Not found" }, 404, corsHeaders);
      if (body.archived) {
        const reason = body.reason === "travelling" ? "travelling" : "past";
        const until = reason === "travelling" && isValidDateString(String(body.until || "")) ? String(body.until) : "";
        user.archived = { reason, until, at: Date.now() };
      } else delete user.archived;
      await writeUser(env, user);
      return jsonResponse({ ok: true, archived: user.archived || null }, 200, corsHeaders);
    }
    // ---- Admin: see exactly what each email looks like (nothing is sent) ----
    if (path === "/api/admin/email-preview" && request.method === "GET") {
      const kind = url.searchParams.get("kind") || "index";
      const cap = [], penv = { ...env, __capture: cap, RESEND_API_KEY: "preview", ADMIN_NOTIFY_EMAIL: "preview@example.com" };
      const pctx = { waitUntil: (p) => p };
      const user = { name: "Aaliyah K.", username: "aaliyah.k", phone: "416-555-0123", form: { ranked: ["Cuisine", "Arts & Crafts", "Field"], why: "I love trying new restaurants and would love to host a dinner night!", lead: "Yes, leading" } };
      const club = { id: "club-cuisine", title: "CUISINE" };
      const sampleEvent = { id: "sample-1", name: "Sunset Picnic at Trillium Park", date: "2026-10-18", city: "Toronto", genre: "functions", link: "https://instagram.com/p/sample", comments: "Bring a blanket — women-only, free entry!", at: Date.now() };
      const sampleRes = { id: "sample-2", title: "Sweet Saffron Bakery", type: "cafes", city: "Mississauga", link: "https://instagram.com/sweetsaffron", comments: "Halal, woman-owned, does custom cakes.", at: Date.now() };
      let msg = null;
      if (kind === "join") { notifyAdminOfJoinRequest(penv, pctx, user, club); await sleepMs(20); msg = cap[0]; }
      else if (kind === "event") { await notifyAdminOfSuggestion(penv, pctx, "event", sampleEvent); msg = cap[0]; }
      else if (kind === "resource") { await notifyAdminOfSuggestion(penv, pctx, "resource", sampleRes); msg = cap[0]; }
      else if (kind === "backup") { await sendBackupEmail(penv, "Daily backup"); msg = cap[0]; }
      else if (kind === "digest") msg = { subject: "What's on today", html: digestEmailHtml(env, "Sunday, October 18", [{ title: "Pilates at the Lake", date: "Today · 10:00 AM", location: "Toronto" }, { title: "Sisters Quran circle", date: "Today · 7:30 PM", location: "Mississauga" }], "#", "#") };
      else if (REG_KINDS.some((x) => x[0] === kind)) msg = await regMailSample(penv, kind);
      if (kind === "index" || !msg) {
        const links = [...REG_KINDS, ["join", "🙋‍♀️ Club sign-ups (once a day, 12 pm)"], ["event", "🗓️ Event submitted"], ["resource", "🛍️ Resource submitted"], ["backup", "🛟 Daily backup"], ["digest", "☀️ Daily digest (subscribers)"]];
        return new Response(`<!DOCTYPE html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font-family:Arial;background:#fef7f4;padding:24px"><h2 style="color:#76220b">Email previews</h2><p>Nothing is sent — these are examples with made-up people.</p>${links.map(([k, l]) => `<p><a href="?kind=${k}" style="color:#76220b;font-size:18px">${l}</a></p>`).join("")}</body>`, { headers: { "Content-Type": "text/html; charset=UTF-8", "Cache-Control": "no-store" } });
      }
      return new Response(msg.html, { headers: { "Content-Type": "text/html; charset=UTF-8", "Cache-Control": "no-store" } });
    }
    // ---- Admin: backups (download now / email now) ----
    if (path === "/api/admin/backup" && request.method === "GET") {
      const b = await buildBackup(env);
      return new Response(JSON.stringify(b, null, 1), { status: 200, headers: { "Content-Type": "application/json", "Content-Disposition": `attachment; filename="4dasistas-backup-${b.at.slice(0, 10)}.json"`, "Cache-Control": "no-store", ...corsHeaders } });
    }
    if (path === "/api/admin/backup-email" && request.method === "POST") {
      const r = await sendBackupEmail(env, "Backup you requested");
      return jsonResponse(r, r.ok ? 200 : 500, corsHeaders);
    }
    // ---- Admin: D1 database status + the ONE-TIME move of profiles and availability from KV into D1 (idempotent, KV copies are kept as a backup) ----
    if (path === "/api/admin/d1-migrate" && request.method === "POST") {
      if (!env.DB) return jsonResponse({ error: "No D1 database is attached to the Worker yet." }, 400, corsHeaders);
      await d1Ensure(env);
      _d1Mode = { at: 0, on: false }; // read the source from KV for the copy
      const kvUser = async (id) => { const raw = await env.SITE_DATA.get(userKey(id)); try { return raw ? JSON.parse(raw) : null; } catch { return null; } };
      // who exists: the index / list, plus everyone reachable through club membership (plain GETs) so nobody is missed if lists are blocked
      const ids = new Set(await allUserIds(env));
      for (const id of await idsFromClubMembers(env)) ids.add(id);
      const userStmts = []; let users = 0;
      for (const id of ids) { const u = await kvUser(id); if (!u) continue; users++; userStmts.push(env.DB.prepare("INSERT OR REPLACE INTO users (id, name, username, data) VALUES (?, ?, ?, ?)").bind(u.id, u.name || "", u.username || "", JSON.stringify(u))); }
      const iaIds = new Set((await readIndex(env, IA_INDEX_KEY)) || []);
      for (const id of ids) iaIds.add(`m:${id}`);
      iaIds.add("admin");
      const iaStmts = []; let avail = 0;
      for (const pid of iaIds) { const raw = await env.SITE_DATA.get(ideaAvailKey(pid)); if (!raw) continue; avail++; iaStmts.push(env.DB.prepare("INSERT OR REPLACE INTO ideaavail (person_id, data) VALUES (?, ?)").bind(pid, raw)); }
      for (const stmts of [userStmts, iaStmts]) for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
      const nU = (await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first()).n, nA = (await env.DB.prepare("SELECT COUNT(*) AS n FROM ideaavail").first()).n;
      if (nU < users) return jsonResponse({ error: `The copy looks incomplete (${nU} of ${users} profiles) — nothing was switched.` }, 500, corsHeaders);
      await env.DB.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES ('migrated', '1')").run();
      _d1Mode = { at: Date.now(), on: true };
      return jsonResponse({ ok: true, users: nU, availability: nA, found: users }, 200, corsHeaders);
    }
    if (path === "/api/admin/d1-rollback" && request.method === "POST") {
      if (!env.DB) return jsonResponse({ error: "No D1 database attached." }, 400, corsHeaders);
      await d1Ensure(env);
      await env.DB.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES ('migrated', '0')").run();
      _d1Mode = { at: Date.now(), on: false };
      return jsonResponse({ ok: true }, 200, corsHeaders);
    }
    // Wording of the WhatsApp messages the admin sends (availability reminder, notifications nudge, club accepted / declined). {first} {name} {club} are filled in.
    const WA_KEYS = ["remind", "notif", "joinAccept", "joinDecline", "newPeriod", "welcome", "eventRemind", "payRemind", "stayRemind", "eventAsk"];
    if (path === "/api/admin/wa-templates" && request.method === "GET") {
      let t = {}; try { t = JSON.parse((await env.SITE_DATA.get("watemplates")) || "{}") || {}; } catch {}
      return jsonResponse({ templates: t }, 200, corsHeaders);
    }
    if (path === "/api/admin/wa-templates" && request.method === "PUT") {
      let body; try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const out = {};
      for (const k of WA_KEYS) { const v = String((body.templates || {})[k] || "").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, " ").trim().slice(0, 1800); if (v) out[k] = v; }
      await env.SITE_DATA.put("watemplates", JSON.stringify(out));
      return jsonResponse({ ok: true, templates: out }, 200, corsHeaders);
    }
    // Admin / club admin: remember that a WhatsApp availability reminder was sent to this person.
    const adminUserRemindedMatch = path.match(/^\/api\/admin\/users\/([^/]+)\/reminded\/?$/);
    if (adminUserRemindedMatch && request.method === "POST") {
      const user = await readUser(env, decodeURIComponent(adminUserRemindedMatch[1]));
      if (!user) return jsonResponse({ error: "Not found" }, 404, corsHeaders);
      user.waRemindedAt = Date.now();
      await writeUser(env, user);
      return jsonResponse({ ok: true, waRemindedAt: user.waRemindedAt }, 200, corsHeaders);
    }
    // Admin: attach what a person wrote on the sign-up form (clubs ranked, comments) to their profile; fills a missing phone number only.
    const adminUserFormMatch = path.match(/^\/api\/admin\/users\/([^/]+)\/signup-form\/?$/);
    if (adminUserFormMatch && request.method === "PUT") {
      const userId = decodeURIComponent(adminUserFormMatch[1]);
      let body;
      try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const user = await readUser(env, userId);
      if (!user) return jsonResponse({ error: "Not found" }, 404, corsHeaders);
      const form = sanitizeSignupForm(body, "import");
      if (form) user.form = form;
      let phoneFilled = false;
      if (!user.phone && body.phone) { const p = sanitizePhone(body.phone); if (p) { user.phone = p; phoneFilled = true; } }
      await writeUser(env, user);
      return jsonResponse({ ok: true, formSaved: !!form, phoneFilled }, 200, corsHeaders);
    }
    // Admin: create a bare profile (no club yet) from a sign-up form. PIN starts as 1234 and they must choose their own at first sign-in.
    if (path === "/api/admin/users" && request.method === "POST") {
      let body;
      try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const name = sanitizePersonName(body.name);
      if (!name) return jsonResponse({ error: "A name is required" }, 400, corsHeaders);
      return oneAccountAtATime(env, async () => {
      { const { any } = await findSamePerson(env, { name, phone: sanitizePhone(body.phone) }); if (any) { const f = sanitizeSignupForm(body, "import"), ph = sanitizePhone(body.phone); if (f && !any.form) any.form = f; if (ph && !any.phone) any.phone = ph; await writeUser(env, any); return jsonResponse({ ok: true, id: any.id, username: any.username || "", name: any.name, existing: true }, 200, corsHeaders); } }
      const username = await generateUniqueUsername(env, name);
      const user = { id: crypto.randomUUID(), name, username, pinHash: await sha256Hex("1234"), photo: null, createdAt: Date.now(), mustChangePin: true };
      const phone = sanitizePhone(body.phone); if (phone) user.phone = phone;
      const form = sanitizeSignupForm(body, "import"); if (form) user.form = form;
      await writeUser(env, user);
      if (username) await reserveUsername(env, username, user.id);
      return jsonResponse({ ok: true, id: user.id, username, name }, 201, corsHeaders);
      });
    }
    const adminUserClubsMatch = path.match(/^\/api\/admin\/users\/([^/]+)\/clubs\/?$/);
    if (adminUserClubsMatch && request.method === "PUT") {
      const userId = decodeURIComponent(adminUserClubsMatch[1]);
      let body;
      try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      if (!Array.isArray(body.clubs)) return jsonResponse({ error: "clubs must be an array of club ids" }, 400, corsHeaders);
      const user = await readUser(env, userId);
      if (!user) return jsonResponse({ error: "Not found" }, 404, corsHeaders);
      const desired = new Set(body.clubs.map(String));
      const current = new Set(await allClubIdsContaining(env, userId));
      const toAdd = [...desired].filter(c => !current.has(c));
      const toRemove = [...current].filter(c => !desired.has(c));
      for (const clubId of toAdd) {
        const ids = await readClubMemberIds(env, clubId);
        if (!ids.includes(userId)) { ids.push(userId); await writeClubMemberIds(env, clubId, ids); }
      }
      for (const clubId of toRemove) {
        const ids = await readClubMemberIds(env, clubId);
        await writeClubMemberIds(env, clubId, ids.filter(id => id !== userId));
      }
      if (!desired.size) {
        await releaseUsername(env, user.username);
        await deleteUser(env, userId);
        return jsonResponse({ ok: true, deleted: true }, 200, corsHeaders);
      }
      return jsonResponse({ ok: true, clubs: [...desired] }, 200, corsHeaders);
    }

    // Admin: create/list/delete per-club events
    // ---- Club calendar admin: main admin = every club; a club admin = only their own clubs ----
    if (path === "/api/admin/club-cal/image" && request.method === "POST") { // photos for an event page (main admin or a club admin)
      const r = await calImgSave(request, env, String(url.searchParams.get("ev") || "").slice(0, 60));
      return r.error ? jsonResponse({ error: r.error }, 400, corsHeaders) : jsonResponse(r, 201, corsHeaders);
    }
    if (path === "/api/admin/club-cal-terms" && request.method === "PUT") { // the terms every event's sign-up includes (main admin)
      if (leadCtx) return jsonResponse({ error: "Main admin only" }, 403, corsHeaders);
      let b; try { b = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const terms = (Array.isArray(b.terms) ? b.terms : []).map((t) => String(t || "").replace(/[\x00-\x08\x0b-\x1f\x7f<>]/g, " ").trim().slice(0, 1000)).filter(Boolean).slice(0, 10);
      await env.SITE_DATA.put("cal:terms", JSON.stringify(terms)); return jsonResponse({ terms }, 200, corsHeaders);
    }
    if (path === "/api/admin/albums" && request.method === "GET") {
      if (leadCtx) return jsonResponse({ error: "Main admin only" }, 403, corsHeaders);
      const evs = await readClubCal(env), out = [];
      for (const k of (await env.SITE_DATA.list({ prefix: "album:" })).keys) { let l = []; try { l = JSON.parse((await env.SITE_DATA.get(k.name)) || "[]"); } catch {} const id = k.name.slice(6), ev = evs.find((e) => e.id === id); for (const x of l) if (!x.ok) out.push({ ev: id, evTitle: ev ? ev.title : id === "wall" ? "📸 Photo wall" : "(removed event)", evDate: ev ? ev.date : "", img: x.img, name: x.name, at: x.at }); }
      out.sort((a, b) => b.at - a.at); return jsonResponse({ pending: out.slice(0, 200) }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
    }
    const admAlbumMatch = path.match(/^\/api\/admin\/albums\/([^/]+)\/([a-z0-9]{8,24})\/?$/);
    if (admAlbumMatch && request.method === "POST") {
      if (leadCtx) return jsonResponse({ error: "Main admin only" }, 403, corsHeaders);
      let b = {}; try { b = await request.json(); } catch {}
      const key = `album:${decodeURIComponent(admAlbumMatch[1])}`; let l = []; try { l = JSON.parse((await env.SITE_DATA.get(key)) || "[]"); } catch {}
      const i = l.findIndex((x) => x.img === admAlbumMatch[2]); if (i < 0) return jsonResponse({ error: "Photo not found" }, 404, corsHeaders);
      if (b.ok) l[i].ok = true; else { l.splice(i, 1); try { await env.DB.prepare("DELETE FROM cal_images WHERE id = ?").bind(admAlbumMatch[2]).run(); } catch {} }
      await env.SITE_DATA.put(key, JSON.stringify(l)); _wallMemo = { at: 0, data: null }; return jsonResponse({ ok: true }, 200, corsHeaders);
    }
    if (path === "/api/admin/spotlight/image" && request.method === "POST") {
      if (leadCtx) return jsonResponse({ error: "Main admin only" }, 403, corsHeaders);
      const r = await calImgSave(request, env, "spotlight"); return r.error ? jsonResponse({ error: r.error }, 400, corsHeaders) : jsonResponse(r, 201, corsHeaders);
    }
    if (path === "/api/admin/apply" && request.method === "PUT") {
      if (leadCtx) return jsonResponse({ error: "Main admin only" }, 403, corsHeaders);
      let b = {}; try { b = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const items = (Array.isArray(b.items) ? b.items : []).slice(0, 300).map(applyClean).filter((x) => x.title);
      await env.SITE_DATA.put("apply:list", JSON.stringify(items));
      return jsonResponse({ ok: true, items }, 200, corsHeaders);
    }
    const apSugMatch = path.match(/^\/api\/admin\/apply-suggestions(?:\/([a-z0-9]+))?$/);
    if (apSugMatch) {
      if (leadCtx) return jsonResponse({ error: "Main admin only" }, 403, corsHeaders);
      if (request.method === "GET") {
        const keys = (await env.SITE_DATA.list({ prefix: "apsug:", limit: 100 })).keys, out = [];
        for (const k of keys) { try { const v = JSON.parse(await env.SITE_DATA.get(k.name)); if (v) out.push(v); } catch {} }
        return jsonResponse({ suggestions: out.sort((a, b) => a.posted - b.posted) }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
      }
      if (request.method === "POST" && apSugMatch[1]) {
        const key = `apsug:${apSugMatch[1]}`, raw = await env.SITE_DATA.get(key);
        if (!raw) return jsonResponse({ ok: true }, 200, corsHeaders); // already handled
        let b = {}; try { b = await request.json(); } catch {}
        if (b.action === "approve") {
          const item = applyClean({ ...JSON.parse(raw), ...(b.item || {}), id: apSugMatch[1], posted: Date.now() });
          const list = (await applyRead(env)).filter((x) => x.id !== item.id); list.push(item);
          await env.SITE_DATA.put("apply:list", JSON.stringify(list));
        } else if (b.action !== "reject") return jsonResponse({ error: "Unknown action" }, 400, corsHeaders);
        await env.SITE_DATA.delete(key);
        return jsonResponse({ ok: true }, 200, corsHeaders);
      }
    }
    if (path === "/api/admin/spotlight" && (request.method === "GET" || request.method === "PUT")) {
      if (leadCtx) return jsonResponse({ error: "Main admin only" }, 403, corsHeaders);
      let sp = {}; try { sp = JSON.parse((await env.SITE_DATA.get("spotlight")) || "{}") || {}; } catch {}
      if (request.method === "PUT") {
        let b = {}; try { b = await request.json(); } catch {}
        const cl = (v, n) => String(v || "").replace(/[\x00-\x08\x0b-\x1f\x7f<>]/g, " ").trim().slice(0, n), img = /^\/api\/cal-img\/[a-z0-9]{8,24}$/.test(String(b.img || "")) ? String(b.img) : "";
        if (sp.img && sp.img !== img) { try { await env.DB.prepare("DELETE FROM cal_images WHERE id = ?").bind(sp.img.split("/").pop()).run(); } catch {} }
        sp = { on: !!b.on, name: cl(b.name, 60), fact: cl(b.fact, 280), club: cl(b.club, 60), img, week: torontoToday(), at: Date.now() };
        await env.SITE_DATA.put("spotlight", JSON.stringify(sp));
      }
      return jsonResponse({ on: !!sp.on, name: sp.name || "", fact: sp.fact || "", club: sp.club || "", img: sp.img || "" }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
    }
    if (path === "/api/admin/reports" && request.method === "GET") {
      if (leadCtx) return jsonResponse({ error: "Main admin only" }, 403, corsHeaders);
      const out = []; for (const k of (await env.SITE_DATA.list({ prefix: "report:" })).keys) { try { out.push(JSON.parse(await env.SITE_DATA.get(k.name))); } catch {} }
      out.sort((a, b) => b.at - a.at); return jsonResponse({ reports: out.filter(Boolean).slice(0, 200) }, 200, { ...corsHeaders, "Cache-Control": "no-store" });
    }
    const admRepMatch = path.match(/^\/api\/admin\/reports\/([\w-]+)\/?$/);
    if (admRepMatch && request.method === "DELETE") { if (leadCtx) return jsonResponse({ error: "Main admin only" }, 403, corsHeaders); await env.SITE_DATA.delete(`report:${admRepMatch[1]}`); return jsonResponse({ ok: true }, 200, corsHeaders); }
    if (path === "/api/admin/finance" || path.startsWith("/api/admin/finance/")) {
      if (leadCtx) return jsonResponse({ error: "Main admin only" }, 403, corsHeaders);
      return financeApi(request, env, path, (o, st = 200) => jsonResponse(o, st, { ...corsHeaders, "Cache-Control": "no-store" }), { readClubCal, readForm, calPriced, calAddonSelection, calBaseOf, leagues: bmReadLeagues, stepsEnsure, readStepRounds, docsMany, userNames: async () => ((await env.DB.prepare("SELECT id, name FROM users").all()).results || []) });
    }
    const adminReceiptMatch = path.match(/^\/api\/admin\/(club-cal|step-participants)\/([^/]+)\/receipt\/([\w-]{8,40})$/);
    if (adminReceiptMatch && request.method === "GET") { // an e-Transfer receipt: the main admin, or a club admin who was given this event's form
      const [, kind, evId, rid] = adminReceiptMatch, ev = kind === "club-cal" ? (await readClubCal(env)).find((e) => e.id === decodeURIComponent(evId)) : null;
      if (leadCtx && !(ev && Array.isArray(ev.formLeads) && ev.formLeads.includes(leadCtx.username))) return jsonResponse({ error: "Ask the main admin to give you access to this event's form" }, 403, corsHeaders);
      return (await receiptResponse(env, rid, kind === "club-cal" ? decodeURIComponent(evId) : `steps:${decodeURIComponent(evId)}`)) || jsonResponse({ error: "That receipt wasn't found" }, 404, corsHeaders);
    }
    const adminCalRespMatch = path.match(/^\/api\/admin\/club-cal\/([^/]+)\/responses\/?$/);
    if (adminCalRespMatch && request.method === "GET") {
      const ev = (await readClubCal(env)).find((e) => e.id === adminCalRespMatch[1]);
      if (!ev || (leadCtx && !(Array.isArray(ev.formLeads) && ev.formLeads.includes(leadCtx.username)))) return jsonResponse({ error: leadCtx && ev ? "Ask the main admin to give you access to this event's form" : "Event not found" }, leadCtx && ev ? 403 : 404, corsHeaders);
      let map = {}; try { map = (await readForm(env, ev.id)) || {}; } catch {}
      return jsonResponse({ form: calWithComment(ev.form) || null, responses: Object.keys(map).map((uid) => ({ userId: uid, name: map[uid].name, contact: map[uid].contact || "", guest: !!map[uid].guest, paid: !!((ev.rsvps || []).find((x) => x.id === uid) || {}).paid, volunteer: !!((ev.rsvps || []).find((x) => x.id === uid) || {}).volunteer, claimedPaid: !!((ev.rsvps || []).find((x) => x.id === uid) || {}).claimedPaid, receipt: ((ev.rsvps || []).find((x) => x.id === uid) || {}).receipt || "", status: ((ev.rsvps || []).find((x) => x.id === uid) || {}).status || (map[uid].cancelledAt ? "cancelled" : ""), cancelledAt: map[uid].cancelledAt || 0, addons: map[uid].addons || [], total: map[uid].total ?? null, answers: map[uid].answers, at: map[uid].at })).concat((ev.rsvps || []).filter((x) => !map[x.id]).map((x) => ({ userId: x.id, name: x.name, contact: "", guest: !!x.guest, noForm: true, paid: !!x.paid, volunteer: !!x.volunteer, claimedPaid: !!x.claimedPaid, receipt: x.receipt || "", status: x.status, cancelledAt: 0, addons: [], total: null, answers: {}, at: x.at }))).sort((a, b) => a.at - b.at) }, 200, corsHeaders);
    }
    const adminCalEditAnsMatch = path.match(/^\/api\/admin\/club-cal\/([^/]+)\/edit-answers\/?$/);
    if (adminCalEditAnsMatch && request.method === "POST") { // the organiser changes someone's time slot / activity picks (any limits are the organiser's call)
      const ev = (await readClubCal(env)).find((e) => e.id === adminCalEditAnsMatch[1]);
      if (!ev || !ev.form || (leadCtx && !(Array.isArray(ev.formLeads) && ev.formLeads.includes(leadCtx.username)))) return jsonResponse({ error: "Event not found" }, 404, corsHeaders);
      let b = {}; try { b = await request.json(); } catch {}
      let map = {}; try { map = (await readForm(env, ev.id)) || {}; } catch {}
      const uid = String(b.userId || ""), ent = map[uid]; if (!ent) return jsonResponse({ error: "That sign-up wasn't found" }, 404, corsHeaders);
      ent.answers = ent.answers || {};
      for (const [fid, val] of Object.entries(b.answers && typeof b.answers === "object" ? b.answers : {})) {
        const f = ev.form.fields.find((x) => x.id === fid && (x.type === "choice" || x.type === "multi")); if (!f) continue;
        if (f.type === "choice") { if (f.options.includes(String(val))) ent.answers[fid] = String(val); else if (val === "" || val == null) delete ent.answers[fid]; }
        else { const arr = (Array.isArray(val) ? val : []).map(String).filter((o) => f.options.includes(o)); if (arr.length) ent.answers[fid] = arr; else delete ent.answers[fid]; }
      }
      await writeForm(env, ev.id, map); await calSetPick(env, ev, uid, ent.answers);
      return jsonResponse({ ok: true, answers: ent.answers }, 200, corsHeaders);
    }
    if (path === "/api/admin/club-cal/sync-rallies" && request.method === "POST") { // make the calendar's "ISNA Rallies" events follow the Thursday leaderboard schedule
      if (leadCtx) return jsonResponse({ error: "Main admin only" }, 403, corsHeaders);
      const main = (await bmReadLeagues(env)).find((l) => l.id === "main") || {};
      let dates = bmLeagueDates(main);
      if (!dates.length) dates = ["2026-10-09", "2026-10-16", "2026-10-22", "2026-10-29", "2026-11-05", "2026-11-13", "2026-11-20", "2026-11-26", "2026-12-03", "2026-12-11", "2026-12-17", "2026-12-24", "2026-12-31", "2027-01-07", "2027-01-14", "2027-01-22", "2027-01-28"]; // the schedule the leaderboard page shows when none is saved
      const today = new Date().toISOString().slice(0, 10), future = dates.filter((d) => d >= today);
      const all = await readClubCal(env);
      const rall = all.filter((e) => e.clubId === "club-badminton" && /^isna rallies$/i.test(String(e.title || "").trim()) && e.date >= today).sort((a, b) => a.date.localeCompare(b.date));
      if (!rall.length) return jsonResponse({ error: "No upcoming “ISNA Rallies” events found on the calendar" }, 400, corsHeaders);
      let moved = 0, added = 0; const tmpl = rall[0];
      future.forEach((d, i) => {
        if (rall[i]) { if (rall[i].date !== d) { rall[i].date = d; moved++; } }
        else { const c = JSON.parse(JSON.stringify(tmpl)); c.id = crypto.randomUUID(); c.rsvps = []; c.date = d; c.at = Date.now(); delete c.slug; c.slug = calMakeSlug(all, c); all.push(c); added++; }
      });
      const extra = rall.slice(future.length).map((e) => e.date);
      await writeClubCal(env, all);
      return jsonResponse({ ok: true, moved, added, extra, total: future.length }, 200, corsHeaders);
    }
    const adminCohostMatch = path.match(/^\/api\/admin\/club-cal\/([^/]+)\/cohost\/?$/);
    if (adminCohostMatch) { // 🤝 the co-hosts' live link
      if (leadCtx) return jsonResponse({ error: "Main admin only" }, 403, corsHeaders);
      const ev = (await readClubCal(env)).find((e) => e.id === decodeURIComponent(adminCohostMatch[1])); if (!ev) return jsonResponse({ error: "Event not found" }, 404, corsHeaders);
      return cohostAdmin(request, env, ev, (o, st = 200) => jsonResponse(o, st, { ...corsHeaders, "Cache-Control": "no-store" }));
    }
    const adminCalInviteMatch = path.match(/^\/api\/admin\/club-cal\/([^/]+)\/invite-link\/?$/);
    if (adminCalInviteMatch && request.method === "GET") {
      const ev = (await readClubCal(env)).find((e) => e.id === adminCalInviteMatch[1]);
      if (!ev || (leadCtx && !calClubs(ev).some((c) => leadCtx.clubs.includes(c)) && !(ev.formLeads || []).includes(leadCtx.username))) return jsonResponse({ error: "Event not found" }, 404, corsHeaders);
      return jsonResponse({ link: `${env.SITE_ORIGIN || "https://4dasistas.ca"}/form/${ev.slug || ev.id}/${await calInviteCode(env, ev)}` }, 200, corsHeaders);
    }
    const adminCalCancelMatch = path.match(/^\/api\/admin\/club-cal\/([^/]+)\/cancel-registration\/?$/);
    if (adminCalCancelMatch && request.method === "POST") {
      const all = await readClubCal(env), ev = all.find((e) => e.id === adminCalCancelMatch[1]);
      if (!ev || (leadCtx && !(Array.isArray(ev.formLeads) && ev.formLeads.includes(leadCtx.username)) && !calClubs(ev).some((c) => leadCtx.clubs.includes(c)))) return jsonResponse({ error: "Event not found" }, 404, corsHeaders);
      let b = {}; try { b = await request.json(); } catch {}
      const uid = String(b.userId || ""), r = (ev.rsvps || []).find((x) => x.id === uid);
      let map = {}; try { map = (await readForm(env, ev.id)) || {}; } catch {}
      const ent = map[uid];
      if (!r && !ent) return jsonResponse({ error: "That sign-up wasn't found" }, 404, corsHeaders);
      const name = String((ent && ent.name) || (r && r.name) || "there");
      let email = okEmail(ent && ent.email) || okEmail(r && r.email) || okEmail(ent && ent.contact);
      if (!email && !uid.startsWith("g:")) { const u = await readUser(env, uid); email = okEmail(u && u.email); }
      const reason = String(b.reason || "").replace(/[\x00-\x08\x0b-\x1f\x7f<>]/g, " ").trim().slice(0, 500);
      if (r) ev.rsvps = ev.rsvps.filter((x) => x.id !== uid);
      if (ent) { map[uid].cancelledAt = Date.now(); map[uid].cancelledBy = "admin"; await writeForm(env, ev.id, map); } // kept (marked Cancelled), not erased, so the attendee list still counts and shows them
      await writeClubCal(env, all);
      ctx.waitUntil(calAfterRemoval(env, ctx, ev.id, uid, calHadSpot(r)));
      let emailed = false;
      if (email && env.RESEND_API_KEY && b.quiet !== true) { // quiet: "Cancel, no email"
        emailed = true;
        const origin = env.SITE_ORIGIN || "https://4dasistas.ca";
        const html = regCancelMail(env, ev, { name, pick: r && r.pick, heading: "Your spot was cancelled", intro: "we're so sorry, we can't keep your spot for this event, so your registration has been cancelled.", note: reason });
        ctx.waitUntil(postResend(env, { from: env.FROM_EMAIL || "4DASISTAS <updates@4dasistas.ca>", to: [email], bcc: [CAL_ADMIN_MAIL], subject: `Registration cancelled: ${ev.title}`, html, reply_to: CAL_ADMIN_MAIL }).catch(() => {}));
      }
      return jsonResponse({ ok: true, emailed, to: emailed ? email : "", event: ev }, 200, corsHeaders);
    }
    const adminCalRemapMatch = path.match(/^\/api\/admin\/club-cal\/([^/]+)\/remap-answers\/?$/);
    if (adminCalRemapMatch && request.method === "POST") { // move everyone who picked an old wording to another (current) option
      const ev = (await readClubCal(env)).find((e) => e.id === adminCalRemapMatch[1]);
      if (!ev || !ev.form || (leadCtx && !(Array.isArray(ev.formLeads) && ev.formLeads.includes(leadCtx.username)))) return jsonResponse({ error: "Event not found" }, 404, corsHeaders);
      let b = {}; try { b = await request.json(); } catch {}
      const f = ev.form.fields.find((x) => x.id === b.fieldId && (x.type === "choice" || x.type === "multi")); if (!f) return jsonResponse({ error: "Question not found" }, 404, corsHeaders);
      const from = String(b.from || ""), to = String(b.to || ""); if (!from || !(f.options || []).includes(to)) return jsonResponse({ error: "Pick one of the current options" }, 400, corsHeaders);
      const n = await calWithLock(env, "calform:" + ev.id, async () => {
        let map = {}; try { map = (await readForm(env, ev.id)) || {}; } catch {}
        let c = 0;
        for (const ent of Object.values(map)) { const v = ent && ent.answers && ent.answers[f.id]; if (Array.isArray(v) ? v.includes(from) : v === from) { ent.answers[f.id] = Array.isArray(v) ? [...new Set(v.map((x) => x === from ? to : x))] : to; c++; } }
        if (c) await writeForm(env, ev.id, map);
        return c;
      });
      return jsonResponse({ ok: true, moved: n }, 200, corsHeaders);
    }
    if (path === "/api/admin/club-cal-notices") {
      if (leadCtx) return jsonResponse({ notes: [] }, 200, corsHeaders); // club admins don't get these; the main admin does
      if (request.method === "GET") return jsonResponse({ notes: await readAdminNotes(env) }, 200, corsHeaders);
      if (request.method === "POST") { let b = {}; try { b = await request.json(); } catch {} const ids = new Set((Array.isArray(b.ids) ? b.ids : []).map(String)); const keep = (await readAdminNotes(env)).filter((n) => !ids.has(n.id)); await env.SITE_DATA.put(ADMIN_NOTES_KEY, JSON.stringify(keep)); return jsonResponse({ ok: true }, 200, corsHeaders); }
    }
    const adminCalQMatch = path.match(/^\/api\/admin\/club-cal\/([^/]+)\/email-queue(?:\/([^/]+))?\/?$/);
    if (adminCalQMatch) {
      const ev = (await readClubCal(env)).find((e) => e.id === adminCalQMatch[1]);
      if (!ev || (leadCtx && !(Array.isArray(ev.formLeads) && ev.formLeads.includes(leadCtx.username)))) return jsonResponse({ error: "Event not found" }, 404, corsHeaders);
      let q = await readEmailQ(env, ev.id);
      if (request.method === "GET") return jsonResponse({ items: q.filter((x) => x.status !== "sending").sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)) }, 200, corsHeaders);
      if (request.method === "DELETE") { q = q.filter((x) => x.id !== adminCalQMatch[2] || x.status === "sending"); await env.SITE_DATA.put(emailQKey(ev.id), JSON.stringify(q)); return jsonResponse({ ok: true }, 200, corsHeaders); }
      if (request.method === "POST") {
        let b = {}; try { b = await request.json(); } catch {}
        const subject = String(b.subject || "").replace(/[\r\n]+/g, " ").trim().slice(0, 150), message = String(b.message || "").slice(0, 3000), userIds = [...new Set((Array.isArray(b.userIds) ? b.userIds : []).map(String))].slice(0, 300);
        const schedule = b.action === "schedule", sendAt = schedule ? Math.round(Number(b.sendAt)) : 0;
        if (!message.trim()) return jsonResponse({ error: "Write a message first" }, 400, corsHeaders);
        if (schedule) { if (!userIds.length) return jsonResponse({ error: "Pick at least one person" }, 400, corsHeaders); if (!(sendAt > Date.now() + 30000)) return jsonResponse({ error: "Pick a time in the future" }, 400, corsHeaders); }
        const id = String(b.id || ""), cur = q.find((x) => x.id === id && x.status !== "sending" && x.status !== "sent");
        const item = { id: cur ? cur.id : crypto.randomUUID(), subject, message, mode: ["updated", "reminder"].includes(b.mode) ? b.mode : "", userIds, sendAt: schedule ? sendAt : 0, status: schedule ? "scheduled" : "draft", createdAt: cur ? cur.createdAt : Date.now(), updatedAt: Date.now() };
        q = cur ? q.map((x) => (x.id === cur.id ? item : x)) : [item, ...q].slice(0, 50);
        await env.SITE_DATA.put(emailQKey(ev.id), JSON.stringify(q));
        return jsonResponse({ ok: true, item }, 200, corsHeaders);
      }
      return jsonResponse({ error: "Not allowed" }, 405, corsHeaders);
    }
    const adminCalMarkCxMatch = path.match(/^\/api\/admin\/club-cal\/([^/]+)\/mark-cancelled\/?$/);
    if (adminCalMarkCxMatch && request.method === "POST") { // main admin only: record people who were cancelled earlier (before cancellations were kept) so the attendee list counts them
      if (leadCtx) return jsonResponse({ error: "Main admin only" }, 403, corsHeaders);
      const ev = (await readClubCal(env)).find((e) => e.id === adminCalMarkCxMatch[1]);
      if (!ev) return jsonResponse({ error: "Event not found" }, 404, corsHeaders);
      let b = {}; try { b = await request.json(); } catch {}
      const people = (Array.isArray(b.people) ? b.people : []).slice(0, 60);
      const added = await calWithLock(env, "calform:" + ev.id, async () => {
        let map = {}; try { map = (await readForm(env, ev.id)) || {}; } catch {}
        let n = 0;
        for (const p of people) {
          const name = sanitizePersonName(p && p.name); if (!name) continue;
          const uid = p.userId && !(ev.rsvps || []).some((r) => r.id === String(p.userId) && r.status) ? String(p.userId) : "";
          if (uid && map[uid]) { if (!map[uid].cancelledAt && !(ev.rsvps || []).some((r) => r.id === uid)) { map[uid].cancelledAt = Number(p.at) || Date.now(); map[uid].cancelledBy = "admin"; n++; } continue; }
          const key = uid || `g:cx${crypto.randomUUID().slice(0, 8)}`;
          if (!uid && Object.values(map).some((x) => x && x.cancelledAt && String(x.name || "").toLowerCase() === name.toLowerCase())) continue; // already recorded
          map[key] = { name, answers: {}, at: Number(p.at) || Date.now(), cancelledAt: Number(p.at) || Date.now(), cancelledBy: "admin" }; n++;
        }
        if (n) await writeForm(env, ev.id, map);
        return n;
      });
      return jsonResponse({ ok: true, added }, 200, corsHeaders);
    }
    const adminCalResendMatch = path.match(/^\/api\/admin\/club-cal\/([^/]+)\/resend-confirm\/?$/);
    if (adminCalResendMatch && request.method === "POST") {
      const ev = (await readClubCal(env)).find((e) => e.id === adminCalResendMatch[1]);
      if (!ev || (leadCtx && !(Array.isArray(ev.formLeads) && ev.formLeads.includes(leadCtx.username)))) return jsonResponse({ error: "Event not found" }, 404, corsHeaders);
      let b = {}; try { b = await request.json(); } catch {}
      let map = {}; try { map = (await readForm(env, ev.id)) || {}; } catch {}
      const uid = String(b.userId || ""), ent = map[uid], r = (ev.rsvps || []).find((x) => x.id === uid);
      if (!ent || !r) return jsonResponse({ error: "That sign-up wasn't found" }, 404, corsHeaders);
      let email = okEmail(ent.email) || okEmail(ent.contact);
      if (!email && !uid.startsWith("g:")) { const u = await readUser(env, uid); email = okEmail(u && u.email); }
      if (!email) return jsonResponse({ error: "We don't have an email address for them" }, 400, corsHeaders);
      const pay = (ev.form && ev.form.payment) || {};
      calConfirmEmail(env, ctx, ev, { mode: ["updated", "reminder"].includes(b.mode) ? b.mode : "", customMsg: String(b.message || "").slice(0, 3000), subject: String(b.subject || "").replace(/[\r\n]+/g, " ").trim(), changes: Array.isArray(b.changes) ? b.changes.slice(0, 10).map((x) => String(x).slice(0, 300)) : [], answers: ent.answers, name: ent.name, email, status: r.status, paid: !!r.paid, total: ent.total, addons: (pay.addons || []).filter((a) => (ent.addons || []).includes(a.id)).map((a) => a.label) });
      return jsonResponse({ ok: true, to: email }, 200, corsHeaders);
    }
    const adminCalMatch = path.match(/^\/api\/admin\/club-cal(?:\/([^/]+)(?:\/rsvp\/([^/]+)\/(accept|decline|remove|add|paid|unpaid|wa|nowa|help|nohelp|vol|unvol)|\/(message|edit-link|restore|choose-date|cancel))?)?\/?$/);
    if (adminCalMatch) {
      const M = request.method;
      const canClub = (cid) => !leadCtx || leadCtx.clubs.includes(cid);
      // A club admin manages any event their club is part of (collabs included) — but an event's FORM (editing it, the answers, who's paid) is only theirs when the main admin ticked them in `formLeads`.
      const canForm = (e) => !leadCtx || (Array.isArray(e.formLeads) && e.formLeads.includes(leadCtx.username));
      const canEv = (e) => calClubs(e).some(canClub) || canForm(e);
      const roster = await readClubRoster(env);
      const clubTitle = (id) => (roster.find((c) => c.id === id) || {}).title || "";
      const view = (e) => ({ ...(typeof e.potluck === "boolean" ? { potluck: e.potluck } : {}), waGroup: !!e.waGroup, volEvent: !!e.volEvent, priceText: e.priceText || "", placePrivate: !!e.placePrivate, inviteOnly: !!e.inviteOnly, endDate: e.endDate || "", altDates: e.altDates || [], signup: e.signup || "", contactUrl: e.contactUrl || "", spotsAlert: e.spotsAlert || null, id: e.id, slug: e.slug || "", clubId: e.clubId, clubIds: calClubs(e), clubTitle: calClubs(e).map(clubTitle).filter(Boolean).join(" × "), title: e.title, date: e.date, time: e.time || "", place: e.place || "", mapUrl: e.mapUrl || "", desc: e.desc || "", blocks: e.blocks || [], theme: e.theme || null, hosts: e.hosts || [], editToken: canForm(e) ? (e.editToken || "") : "", histN: e.histN || 0, rsvpBy: e.rsvpBy || "", rsvpHide: !!e.rsvpHide, form: canForm(e) ? (e.form || null) : null, hasForm: !!e.form, canForm: canForm(e), ...(leadCtx ? {} : { formLeads: e.formLeads || [] }), publicForm: !!e.publicForm, capacity: calCap(e), rsvps: e.rsvps || [], ...(e.tbd ? { tbd: true, interest: e.interest || [] } : {}) });
      const all = await readClubCal(env);
      if (!adminCalMatch[1] && M === "GET") { const links = await bmCalLinks(env, all); return jsonResponse({ events: all.filter(canEv).sort((a, b) => a.date.localeCompare(b.date)).map((e) => ({ ...view(e), ...(links.get(e.id) || {}) })) }, 200, corsHeaders); }
      let body = {};
      if ((M === "POST" || M === "PUT") && !adminCalMatch[2]) { try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); } }
      if (!adminCalMatch[1] && M === "POST") {
        const clubIds = [...new Set((Array.isArray(body.clubIds) ? body.clubIds : [body.clubId]).map(String))].filter((id) => roster.some((c) => c.id === id)).slice(0, 8);
        if (!clubIds.length) return jsonResponse({ error: "Pick at least one club" }, 400, corsHeaders);
        if (!clubIds.some(canClub)) return jsonResponse({ error: "You can only add events for your own clubs" }, 403, corsHeaders);
        const clubId = clubIds[0];
        if (String(body.mapUrl || "").trim() && !isGoogleMapsUrl(body.mapUrl)) return jsonResponse({ error: "That isn't a Google Maps link — in Google Maps tap Share → Copy link" }, 400, corsHeaders);
        const f = calFields(body);
        if (f.title.length < 3) return jsonResponse({ error: "Give the event a name (3+ letters)" }, 400, corsHeaders);
        const tbd = !!body.tbd; // "date to be decided": members of the club can show interest instead of RSVPing
        if (tbd) { f.date = ""; f.rsvpBy = ""; f.altDates = []; } else if (!isValidDateString(f.date)) return jsonResponse({ error: "Pick a date" }, 400, corsHeaders);
        const ev = { id: crypto.randomUUID(), clubId, clubIds, ...f, ...calDesignFieldsObj(body), ...(tbd ? { tbd: true, interest: [] } : {}), rsvps: [], at: Date.now() };
        { const cf = sanitizeCalForm(body.form); if (cf && !tbd) { if (cf.rsvpBy !== undefined) { ev.rsvpBy = cf.rsvpBy || ev.rsvpBy || ""; } if (cf.desc !== undefined) ev.desc = cf.desc; delete cf.rsvpBy; delete cf.desc; ev.form = cf; if (leadCtx) ev.formLeads = [leadCtx.username]; } }
        calDateForm(ev);
        if (body.publicForm) ev.publicForm = true;
        // Attendees chosen right in the "Add event" form: members (by id) and people without a profile (by name).
        for (const at of (Array.isArray(body.attendees) ? body.attendees : []).slice(0, 200)) {
          if (at && at.userId) { const u = await readUser(env, String(at.userId)); if (u && !ev.rsvps.some((r) => r.id === u.id)) ev.rsvps.push({ id: u.id, name: sanitizePersonName(u.name) || "Member", status: "going", at: Date.now(), added: true }); }
          else if (at && sanitizePersonName(at.name).length >= 2) ev.rsvps.push({ id: `g:${crypto.randomUUID().slice(0, 12)}`, name: sanitizePersonName(at.name), status: "going", at: Date.now(), added: true, guest: true });
        }
        ev.slug = calMakeSlug(all, ev); all.push(ev); await writeClubCal(env, all);
        return jsonResponse({ ok: true, event: view(ev) }, 201, corsHeaders);
      }
      const ev = all.find((e) => e.id === adminCalMatch[1]);
      if (!ev || !canEv(ev)) return jsonResponse({ error: "Event not found" }, 404, corsHeaders);
      if (!adminCalMatch[2] && M === "PUT") {
        if (Array.isArray(body.clubIds)) {
          const ids = [...new Set(body.clubIds.map(String))].filter((id) => roster.some((c) => c.id === id)).slice(0, 8);
          if (!ids.length) return jsonResponse({ error: "Pick at least one club" }, 400, corsHeaders);
          if (!ids.some(canClub)) return jsonResponse({ error: "Keep at least one of your own clubs on the event" }, 403, corsHeaders);
          ev.clubIds = ids; ev.clubId = ids[0];
        }
        if (body.mapUrl !== undefined && String(body.mapUrl || "").trim() && !isGoogleMapsUrl(body.mapUrl)) return jsonResponse({ error: "That isn't a Google Maps link — in Google Maps tap Share → Copy link" }, 400, corsHeaders);
        const f = calFields({ ...ev, ...body });
        if (f.title.length < 3) return jsonResponse({ error: "Give the event a name (3+ letters)" }, 400, corsHeaders);
        const wantTbd = body.tbd !== undefined ? !!body.tbd : !!ev.tbd;
        if (wantTbd) { f.date = ""; f.rsvpBy = ""; f.altDates = []; } else if (!isValidDateString(f.date)) return jsonResponse({ error: "Pick a date" }, 400, corsHeaders);
        let migrated = 0; const capBefore = calCap(ev), titleBefore = ev.title, optsBefore = calOpts(ev);

        Object.assign(ev, f); calApplyDesign(ev, calDesignFields(body));
        if (ev.slug && ev.title !== titleBefore && !ev.slugCustom) { ev.oldSlugs = [...new Set([...(ev.oldSlugs || []), ev.slug])].slice(-5); ev.slug = ""; ev.slug = calMakeSlug(all, ev); } // renamed: new readable link, the old one still works
        if (typeof body.slug === "string" && body.slug.trim()) { // the admin typed their own page address
          const want = calSlugify(body.slug); if (want.length < 3) return jsonResponse({ error: "The page address needs at least 3 letters or numbers" }, 400, corsHeaders);
          if (want !== ev.slug) { if (CAL_SLUG_RESERVED.has(want) || all.some((e) => e.id !== ev.id && (e.slug === want || (e.oldSlugs || []).includes(want)))) return jsonResponse({ error: `“${want}” is already used by another event — try another address` }, 400, corsHeaders); ev.oldSlugs = [...new Set([...(ev.oldSlugs || []), ev.slug].filter(Boolean))].slice(-5); ev.slug = want; ev.slugCustom = true; }
        }
        if (wantTbd) { ev.tbd = true; ev.interest = ev.interest || []; } else delete ev.tbd; // (the interest list stays on the event so the admin still sees who was keen)
        if (body.form !== undefined) { // (a club admin without access never sees the form, so their edit of the event details must not touch it)
          try { // renamed a time slot / activity: keep its seat limit and info (they are keyed by the option's text)
            for (const bf of (body.form && body.form.fields) || []) {
              const of = ((ev.form && ev.form.fields) || []).find((x) => x.id === bf.id); if (!of || !Array.isArray(bf.options) || !Array.isArray(of.options) || bf.options.length !== of.options.length) continue;
              for (const key of ["caps", "info"]) { const m = bf[key]; if (!m || typeof m !== "object") continue; for (const k of Object.keys(m)) { if (bf.options.includes(k)) continue; const i = of.options.indexOf(k); if (i >= 0 && bf.options[i] && !(bf.options[i] in m)) { m[bf.options[i]] = m[k]; } delete m[k]; } }
            }
          } catch {}
          const cf = sanitizeCalForm(body.form);
          if (cf) { if (cf.rsvpBy !== undefined && (canForm(ev) || !ev.form)) ev.rsvpBy = cf.rsvpBy; if (cf.desc !== undefined && (canForm(ev) || !ev.form)) ev.desc = cf.desc; delete cf.rsvpBy; delete cf.desc; }
          if (canForm(ev)) { const oldForm = ev.form; if (cf) ev.form = cf; else delete ev.form; if (cf && oldForm) { try { migrated = await calMigrateAnswers(env, ev.id, oldForm, cf); } catch (e) { console.error('migrate answers', String(e && e.message || e)); } } }
          else if (!ev.form && cf) { ev.form = cf; ev.formLeads = [...new Set([...(ev.formLeads || []), leadCtx.username])]; } // they created the form, so it's theirs
        }
        calDateForm(ev); await calMoveDates(env, ev, optsBefore);
        if (body.formLeads !== undefined && !leadCtx) {
          const names = [...new Set((Array.isArray(body.formLeads) ? body.formLeads : []).map(String))].slice(0, 30), good = [];
          for (const u of names) if (await env.SITE_DATA.get(`clublead:${u}`)) good.push(u);
          if (good.length) ev.formLeads = good; else delete ev.formLeads;
        }
        if (body.publicForm !== undefined) { if (body.publicForm) ev.publicForm = true; else delete ev.publicForm; }
        await writeClubCal(env, all);
        if (calCap(ev) !== capBefore) ctx.waitUntil((async () => { await calSyncSpots(env, ev); await calWaitRun(env, ctx, ev.id, !calCap(ev) || (capBefore > 0 && calCap(ev) > capBefore)); })()); // limit changed: rebuild the claims, and email the waitlist if there's more room now
        return jsonResponse({ ok: true, event: view(ev) }, 200, corsHeaders);
      }
      if (!adminCalMatch[2] && M === "DELETE") { await writeClubCal(env, all.filter((e) => e.id !== ev.id)); await docDel(env, calFormKey(ev.id)).catch(() => {}); if (env.DB) await cohostDrop(env, ev.id).catch((e) => console.error("co-host link clean-up", String(e))); await potluckDrop(env, ev.id).catch((e) => console.error("potluck clean-up", String(e))); await env.SITE_DATA.delete(`calhist:${ev.id}`).catch(() => {}); ctx.waitUntil(calSyncSpots(env, { id: ev.id, capacity: 0 }).catch(() => {})); return jsonResponse({ ok: true }, 200, corsHeaders); }
      if (adminCalMatch[4] === "edit-link" && M === "POST") { // make / replace / turn off the secret "anyone with this link can edit the page" link
        if (!canForm(ev)) return jsonResponse({ error: "Ask the main admin to give you access to this event's form" }, 403, corsHeaders);
        if (body.action === "off") delete ev.editToken; else ev.editToken = Array.from(crypto.getRandomValues(new Uint8Array(12)), (x) => x.toString(16).padStart(2, "0")).join("");
        await writeClubCal(env, all);
        return jsonResponse({ ok: true, editToken: ev.editToken || "" }, 200, corsHeaders);
      }
      if (adminCalMatch[4] === "cancel" && M === "POST") { // cancel an event, or several dates of a repeating one, in one go. step "tell" first (a few people per call, until `next` is null), then "remove"
        const ids = [...new Set([ev.id, ...(Array.isArray(body.ids) ? body.ids : [])].map(String))].slice(0, 80), gone = all.filter((e) => ids.includes(e.id) && canEv(e)).sort((a, b) => String(a.date).localeCompare(String(b.date)));
        if (gone.length !== ids.length) return jsonResponse({ error: "Some of these dates changed. Refresh the page and try again." }, 409, corsHeaders);
        if (body.step === "tell") {
          const ppl = new Map(); // one message per person, listing all their dates
          for (const e of gone) for (const r of e.rsvps || []) { if (!["going", "waitlist", "pending"].includes(r.status)) continue; const p = ppl.get(r.id) || { id: r.id, name: r.name || "", email: okEmail(r.email), dates: [], paid: false, evs: [] }; p.dates.push(e.tbd ? "" : calWhen(e, r.pick)); p.evs.push(e.id); if (!p.ev) { p.ev = e; p.pick = r.pick; } p.paid = p.paid || !!((r.paid && !r.volunteer) || r.claimedPaid); ppl.set(r.id, p); }
          const list = [...ppl.values()].sort((a, b) => a.id.localeCompare(b.id)), off = Math.max(0, parseInt(body.offset, 10) || 0), missed = []; let sent = 0;
          const note = String(body.note || "").replace(/[\x00-\x08\x0b-\x1f\x7f<>]/g, " ").trim().slice(0, 500);
          for (const p of list.slice(off, off + 4)) {
            const member = !p.id.startsWith("g:");
            if (!p.email) { for (const id of p.evs) { const ent = ((await readForm(env, id).catch(() => ({}))) || {})[p.id]; p.email = okEmail(ent && ent.email) || okEmail(ent && ent.contact); if (p.email) break; } }
            if (!p.email && member) { const u = await readUser(env, p.id); p.email = okEmail(u && u.email); }
            const when = [...new Set(p.dates.filter(Boolean))].join(", "); let ok = false;
            if (p.email && env.RESEND_API_KEY) {
              const html = regCancelMail(env, p.ev, { name: p.name, pick: p.pick, dates: [...new Set(p.dates.filter(Boolean))], heading: "This event is cancelled", intro: "we're sorry, this event is cancelled. You don't need to do anything.", note, paid: p.paid });
              try { const rs = await postResend(env, { from: env.FROM_EMAIL || "4DASISTAS <updates@4dasistas.ca>", to: [p.email], subject: `Cancelled: ${ev.title}`, html, reply_to: CAL_ADMIN_MAIL }); ok = rs.ok; } catch {}
              await sleepMs(550); // the email service takes about 2 a second
            }
            if (member) { try { const pr = await sendPushToUser(env, p.id, { title: `Cancelled: ${ev.title}`, body: when || "This event is cancelled.", url: "/#/calendar", cat: "events" }); if (pr && pr.sent > 0) ok = true; } catch {} }
            if (ok) sent++; else missed.push(p.name || "Someone");
          }
          return jsonResponse({ ok: true, total: list.length, sent, missed, next: off + 4 >= list.length ? null : off + 4 }, 200, corsHeaders);
        }
        // a copy is kept for 30 days in case it was a mistake (restored by hand)
        try { const forms = {}; for (const e of gone) forms[e.id] = await docGet(env, calFormKey(e.id)); await env.SITE_DATA.put(`calgone:${Date.now()}`, JSON.stringify({ events: gone, forms }), { expirationTtl: 30 * 86400 }); } catch (e) { console.error("cancel backup", String(e)); return jsonResponse({ error: "Couldn't save a safety copy, so nothing was cancelled. Please try again." }, 503, corsHeaders); }
        await writeClubCal(env, all.filter((e) => !ids.includes(e.id)));
        for (const id of ids) { await docDel(env, calFormKey(id)).catch(() => {}); if (env.DB) await cohostDrop(env, id).catch((e) => console.error("co-host link clean-up", String(e))); await potluckDrop(env, id).catch((e) => console.error("potluck clean-up", String(e))); await env.SITE_DATA.delete(`calhist:${id}`).catch(() => {}); }
        ctx.waitUntil((async () => { for (const id of ids) await calSyncSpots(env, { id, capacity: 0 }).catch(() => {}); })());
        return jsonResponse({ ok: true, removed: ids.length }, 200, corsHeaders);
      }
      if (adminCalMatch[4] === "choose-date" && M === "POST") { // several weekends were offered: this is the one it's on. Everyone stays signed up; whoever picked another date is marked.
        if (!canForm(ev)) return jsonResponse({ error: "Ask the main admin to give you access to this event's form" }, 403, corsHeaders);
        const o = calOpts(ev).find((x) => x.date === String(body.date || "")); if (!o) return jsonResponse({ error: "Pick one of the event's dates" }, 400, corsHeaders);
        const opts = calOpts(ev), lab = calOptLabel(o);
        for (const r of ev.rsvps || []) { const w = r.pick && r.pick !== o.date && opts.find((x) => x.date === r.pick); if (w) { r.pickedOther = calOptLabel(w); r.log = [...(Array.isArray(r.log) ? r.log : []), { at: Date.now(), what: `Picked ${r.pickedOther}, but you chose ${lab}` }].slice(-30); } delete r.pick; }
        if (ev.form && !ev.form.payment && !ev.form.fields.some((x) => x.id !== CAL_DQ)) ev.form.fields.push({ id: "datenote", type: "text", label: "Anything we should know?", required: false }); // the dates were its only question: keep the sign-up form open to everyone
        ev.date = o.date; ev.endDate = o.endDate; ev.altDates = []; calDateForm(ev);
        await writeClubCal(env, all);
        return jsonResponse({ ok: true, event: view(ev) }, 200, corsHeaders);
      }
      if (adminCalMatch[4] === "restore" && M === "POST") { // undo the last edit made through the edit link
        if (!canForm(ev)) return jsonResponse({ error: "Ask the main admin to give you access to this event's form" }, 403, corsHeaders);
        const hk = `calhist:${ev.id}`; let h = []; try { h = JSON.parse((await env.SITE_DATA.get(hk)) || "[]"); } catch {}
        if (!h.length) return jsonResponse({ error: "Nothing to undo" }, 400, corsHeaders);
        const sn = h.shift(), keepPay = ev.form && ev.form.payment;
        Object.assign(ev, { title: sn.title, ...(sn.altDates ? { endDate: sn.endDate || "", altDates: sn.altDates } : {}), date: sn.date, time: sn.time, place: sn.place, mapUrl: sn.mapUrl, desc: sn.desc, rsvpBy: sn.rsvpBy, rsvpHide: !!sn.rsvpHide });
        for (const k of ["blocks", "theme", "hosts"]) { if (sn[k]) ev[k] = sn[k]; else delete ev[k]; }
        if (sn.form) { ev.form = sn.form; if (keepPay) ev.form.payment = keepPay; else delete ev.form.payment; } else delete ev.form;
        calDateForm(ev);
        ev.histN = h.length; await writeClubCal(env, all); await env.SITE_DATA.put(hk, JSON.stringify(h));
        return jsonResponse({ ok: true, event: view(ev) }, 200, corsHeaders);
      }
      if (adminCalMatch[4] === "message" && M === "POST") { // message everyone who's going (a few at a time: the page calls again with `offset` until `next` is null)
        const text = String(body.text || "").replace(/[\x00-\x1f\x7f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, 300);
        if (text.length < 3) return jsonResponse({ error: "Write the message first (3+ letters)" }, 400, corsHeaders);
        const aud = body.audience === "waitlist" ? ["waitlist"] : body.audience === "all" ? ["going", "waitlist"] : ["going"];
        const targets = (ev.rsvps || []).filter((r) => aud.includes(r.status)), members = targets.filter((r) => !String(r.id).startsWith("g:"));
        const off = Math.max(0, parseInt(body.offset, 10) || 0), batch = members.slice(off, off + 10);
        let reached = 0;
        for (const r of batch) { try { const res = await sendPushToUser(env, r.id, { title: cleanCalText(body.title, 60) || ev.title, body: text, url: `/#/form/${ev.slug || ev.id}`, cat: "events" }); if (res.sent > 0) reached++; } catch {} }
        return jsonResponse({ ok: true, total: members.length, noProfile: targets.length - members.length, reached, next: off + batch.length >= members.length ? null : off + batch.length }, 200, corsHeaders);
      }
      if (adminCalMatch[2] && M === "POST" && adminCalMatch[3] === "add") {
        // Mark someone as having come along (used for past events, also for people who never RSVPed).
        if (adminCalMatch[2] === "guest") { // someone WITHOUT a profile: just a name
          let gb = {}; try { gb = await request.json(); } catch {}
          const gname = sanitizePersonName(gb.name);
          if (gname.length < 2) return jsonResponse({ error: "Type their name (2+ letters)" }, 400, corsHeaders);
          ev.rsvps = ev.rsvps || [];
          const gid2 = `g:${crypto.randomUUID().slice(0, 12)}`;
          ev.rsvps.push({ id: gid2, name: gname, status: "going", at: Date.now(), added: true, guest: true });
          await calClaimSpot(env, ev, gid2, true);
          await writeClubCal(env, all);
          return jsonResponse({ ok: true, event: view(ev) }, 200, corsHeaders);
        }
        const u = await readUser(env, adminCalMatch[2]);
        if (!u) return jsonResponse({ error: "That member no longer exists" }, 404, corsHeaders);
        ev.rsvps = (ev.rsvps || []).filter((x) => x.id !== u.id);
        ev.rsvps.push({ id: u.id, name: sanitizePersonName(u.name) || "Member", status: "going", at: Date.now(), added: true });
        await calClaimSpot(env, ev, u.id, true);
        await writeClubCal(env, all);
        return jsonResponse({ ok: true, event: view(ev) }, 200, corsHeaders);
      }
      if (adminCalMatch[2] && M === "POST") {
        const r = (ev.rsvps || []).find((x) => x.id === (() => { try { return decodeURIComponent(adminCalMatch[2]); } catch { return adminCalMatch[2]; } })());
        if (!r) return jsonResponse({ error: "Not on the list" }, 404, corsHeaders);
        if (["paid", "unpaid", "vol", "unvol"].includes(adminCalMatch[3]) && !canForm(ev)) return jsonResponse({ error: "Ask the main admin to give you access to this event's form" }, 403, corsHeaders);
        let freed = false;
        const rlog = (what) => { r.log = [...(Array.isArray(r.log) ? r.log : []), { at: Date.now(), what }].slice(-30); };
        if (adminCalMatch[3] === "accept") { const wasHeld = r.status === "unpaid", wasWait = r.status === "waitlist"; r.status = "going"; delete r.holdAt; delete r.wl; rlog("You let them in"); await calClaimSpot(env, ev, r.id, true); if (wasHeld) await calHoldDone(env, ctx, ev, r, {}); if (wasWait) await calLetInMail(env, ctx, ev, r); } // the organiser can always let someone in, even over the limit
        else if (adminCalMatch[3] === "paid") { const wasPaid = r.paid; r.paid = true; if (!wasPaid) { r.paidAt = Date.now(); if (!r.paidVia) r.paidVia = "admin"; rlog("You marked it paid"); } delete r.claimedPaid; if (!wasPaid && url.searchParams.get("quiet") !== "1") calPaidNotify(env, ctx, ev, r, true); } // quiet: Finance, for events already over
        else if (adminCalMatch[3] === "unpaid") { delete r.paid; delete r.paidAt; delete r.volunteer; if (r.paidVia === "admin" || r.paidVia === "volunteer") delete r.paidVia; rlog("You marked it not paid"); }
        else if (adminCalMatch[3] === "vol") { r.paid = true; r.volunteer = Date.now(); r.paidVia = "volunteer"; r.paidAt = Date.now(); r.paidAmount = 0; delete r.claimedPaid; rlog("You marked her as a volunteer — fee waived"); }
        else if (adminCalMatch[3] === "unvol") { delete r.paid; delete r.volunteer; delete r.paidAt; delete r.paidAmount; if (r.paidVia === "volunteer") delete r.paidVia; rlog("You removed volunteer — fee applies again"); }
        else if (adminCalMatch[3] === "help") { r.helper = Date.now(); rlog("You marked them as a volunteer"); } // already paid, or a free event: what they paid stays as it is
        else if (adminCalMatch[3] === "nohelp") { delete r.helper; rlog("You unticked volunteer"); }
        else if (adminCalMatch[3] === "wa") { r.wa = Date.now(); rlog("You added her to the WhatsApp group"); }
        else if (adminCalMatch[3] === "nowa") { delete r.wa; rlog("You unticked the WhatsApp group"); }
        else { ev.rsvps = ev.rsvps.filter((x) => x.id !== r.id); freed = true; }
        await writeClubCal(env, all);
        if (freed) ctx.waitUntil(calAfterRemoval(env, ctx, ev.id, r.id, calHadSpot(r)));
        return jsonResponse({ ok: true, event: view(ev) }, 200, corsHeaders);
      }
      return jsonResponse({ error: "Not found" }, 404, corsHeaders);
    }

    const adminEventsMatch = path.match(/^\/api\/admin\/club-events\/([^/]+)\/?$/);
    if (adminEventsMatch && request.method === "GET") {
      const clubId = decodeURIComponent(adminEventsMatch[1]);
      return jsonResponse({ events: await readClubEvents(env, clubId) }, 200, corsHeaders);
    }

    if (adminEventsMatch && request.method === "POST") {
      const clubId = decodeURIComponent(adminEventsMatch[1]);
      let body;
      try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const title = String(body.title || "").trim().slice(0, 80);
      const desc = String(body.desc || "").trim().slice(0, 500);
      const startDate = String(body.startDate || "");
      const endDate = String(body.endDate || "");
      const startHour = Number(body.startHour);
      const endHour = Number(body.endHour);
      if (!title) return jsonResponse({ error: "Title is required" }, 400, corsHeaders);
      if (!isValidDateString(startDate) || !isValidDateString(endDate) || endDate < startDate) {
        return jsonResponse({ error: "Valid start and end dates are required (end on or after start)" }, 400, corsHeaders);
      }
      if (!Number.isInteger(startHour) || !Number.isInteger(endHour) || startHour < 0 || endHour > 24 || endHour <= startHour) {
        return jsonResponse({ error: "Start/end hour must be whole numbers, 0-24, with end after start" }, 400, corsHeaders);
      }
      const dates = dateRange(startDate, endDate);
      if (!dates.length) return jsonResponse({ error: "Date range is too long (max 31 days)" }, 400, corsHeaders);
      const event = { id: crypto.randomUUID(), title, desc, startDate, endDate, dates, startHour, endHour, createdAt: Date.now() };
      const events = await readClubEvents(env, clubId);
      events.push(event);
      await writeClubEvents(env, clubId, events);
      return jsonResponse(event, 201, corsHeaders);
    }

    const adminEventDeleteMatch = path.match(/^\/api\/admin\/club-events\/([^/]+)\/([^/]+)\/?$/);
    if (adminEventDeleteMatch && request.method === "DELETE") {
      const clubId = decodeURIComponent(adminEventDeleteMatch[1]);
      const eventId = decodeURIComponent(adminEventDeleteMatch[2]);
      const events = await readClubEvents(env, clubId);
      await writeClubEvents(env, clubId, events.filter(e => e.id !== eventId));
      await env.SITE_DATA.delete(clubEventResponsesKey(clubId, eventId)).catch(() => {});
      return jsonResponse({ ok: true }, 200, corsHeaders);
    }

    // Admin: create a brand-new calendar event — commits a new source file straight to GitHub
    if (path === "/api/admin/calendar-event" && request.method === "POST") {
      if (!env.GITHUB_TOKEN) return jsonResponse({ error: "Server misconfigured: GITHUB_TOKEN is not set" }, 500, corsHeaders);
      let body;
      try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const fields = body.fields;
      if (!fields || typeof fields !== "object") return jsonResponse({ error: "fields object is required" }, 400, corsHeaders);
      const title = String(fields.title || "").trim();
      if (!title) return jsonResponse({ error: "Title is required" }, 400, corsHeaders);
      if (!CALENDAR_SECTIONS.includes(fields.section)) return jsonResponse({ error: "A valid Calendar tab is required" }, 400, corsHeaders);
      if (!isValidDateString(fields.eventDate)) return jsonResponse({ error: "A valid Event date is required" }, 400, corsHeaders);
      if (!fields.virtual && !String(fields.location || "").trim()) return jsonResponse({ error: "A location is required (or mark the event as virtual)" }, 400, corsHeaders);

      const baseSlug = slugify(title);
      if (!CALENDAR_ID_RE.test(baseSlug)) return jsonResponse({ error: "Could not derive a valid id from the title" }, 400, corsHeaders);
      let finalSlug = baseSlug;
      for (let n = 2; await githubGetFile(env, calendarFilePath(finalSlug)); n++) {
        if (n > 50) return jsonResponse({ error: "Could not find a unique id for this title" }, 500, corsHeaders);
        finalSlug = `${baseSlug}-${n}`;
      }

      const { id: _drop, ...content } = fields;
      const commitMessage = `Create "${title}" via site admin editor`;
      const res = await githubPutFile(env, calendarFilePath(finalSlug), content, undefined, commitMessage);
      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        return jsonResponse({ error: "GitHub commit failed", detail }, 502, corsHeaders);
      }
      return jsonResponse({ ok: true, id: finalSlug, content }, 201, corsHeaders);
    }

    // Admin: read/edit a calendar event's real source file — commits straight to GitHub
    const adminCalEventMatch = path.match(/^\/api\/admin\/calendar-event\/([^/]+)\/?$/);
    if (adminCalEventMatch && (request.method === "GET" || request.method === "PUT" || request.method === "DELETE")) {
      if (!env.GITHUB_TOKEN) return jsonResponse({ error: "Server misconfigured: GITHUB_TOKEN is not set" }, 500, corsHeaders);
      const id = decodeURIComponent(adminCalEventMatch[1]);
      if (!CALENDAR_ID_RE.test(id)) return jsonResponse({ error: "Invalid event id" }, 400, corsHeaders);

      if (request.method === "GET") {
        const resolved = await resolveCalendarFile(env, id);
        if (!resolved) return jsonResponse({ error: "Event source file not found" }, 404, corsHeaders);
        return jsonResponse(resolved.file.content, 200, corsHeaders);
      }

      if (request.method === "DELETE") {
        const resolved = await resolveCalendarFile(env, id);
        if (!resolved) return jsonResponse({ error: "Event source file not found" }, 404, corsHeaders);
        const { file, path: filePath } = resolved;
        const commitMessage = `Delete "${file.content.title || id}" via site admin editor`;
        const res = await githubDeleteFile(env, filePath, file.sha, commitMessage);
        if (!res.ok) {
          const detail = await res.text().catch(() => "");
          return jsonResponse({ error: "GitHub delete failed", detail }, 502, corsHeaders);
        }
        return jsonResponse({ ok: true, deleted: id, path: filePath }, 200, corsHeaders);
      }

      let body;
      try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      if (!body.fields || typeof body.fields !== "object") return jsonResponse({ error: "fields object is required" }, 400, corsHeaders);
      const resolved = await resolveCalendarFile(env, id);
      if (!resolved) return jsonResponse({ error: "Event source file not found" }, 404, corsHeaders);
      const { file, path: filePath } = resolved;
      const updated = { ...file.content, ...body.fields };
      // A few pre-migration files still carry a legacy `category` field (e.g.
      // "functions") left over from before `section` became authoritative. If left
      // in place it silently overrides any reclassification in the site's tagClass()
      // logic, so strip it on every edit going through this endpoint.
      delete updated.category;
      const commitMessage = `Edit "${updated.title || id}" via site admin editor`;
      const res = await githubPutFile(env, filePath, updated, file.sha, commitMessage);
      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        return jsonResponse({ error: "GitHub commit failed", detail }, 502, corsHeaders);
      }
      return jsonResponse({ ok: true, content: updated }, 200, corsHeaders);
    }

    // Admin: create a brand-new Resources/Small-Business listing — same GitHub pattern as calendar events
    if (path === "/api/admin/resource" && request.method === "POST") {
      if (!env.GITHUB_TOKEN) return jsonResponse({ error: "Server misconfigured: GITHUB_TOKEN is not set" }, 500, corsHeaders);
      let body;
      try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const fields = body.fields;
      if (!fields || typeof fields !== "object") return jsonResponse({ error: "fields object is required" }, 400, corsHeaders);
      const title = String(fields.title || "").trim();
      if (!title) return jsonResponse({ error: "Title is required" }, 400, corsHeaders);
      if (!(await resourceGenres(env)).all.includes(fields.category)) return jsonResponse({ error: "A valid category is required" }, 400, corsHeaders);

      const baseSlug = slugify(title);
      if (!CALENDAR_ID_RE.test(baseSlug)) return jsonResponse({ error: "Could not derive a valid id from the title" }, 400, corsHeaders);
      let finalSlug = baseSlug;
      for (let n = 2; await githubGetFile(env, resourceFilePath(finalSlug)); n++) {
        if (n > 50) return jsonResponse({ error: "Could not find a unique id for this title" }, 500, corsHeaders);
        finalSlug = `${baseSlug}-${n}`;
      }

      const { id: _drop, ...content } = fields;
      if (content.image !== undefined) content.image = sanitizePhoto(content.image);
      const commitMessage = `Create "${title}" via site admin editor`;
      const res = await githubPutFile(env, resourceFilePath(finalSlug), content, undefined, commitMessage);
      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        return jsonResponse({ error: "GitHub commit failed", detail }, 502, corsHeaders);
      }
      return jsonResponse({ ok: true, id: finalSlug, content }, 201, corsHeaders);
    }

    // Admin: read/edit a Resources/Small-Business listing
    const adminResourceMatch = path.match(/^\/api\/admin\/resource\/([^/]+)\/?$/);
    if (adminResourceMatch && (request.method === "GET" || request.method === "PUT" || request.method === "DELETE")) {
      if (!env.GITHUB_TOKEN) return jsonResponse({ error: "Server misconfigured: GITHUB_TOKEN is not set" }, 500, corsHeaders);
      const id = decodeURIComponent(adminResourceMatch[1]);
      if (!CALENDAR_ID_RE.test(id)) return jsonResponse({ error: "Invalid resource id" }, 400, corsHeaders);

      if (request.method === "GET") {
        const resolved = await resolveResourceFile(env, id);
        if (!resolved) return jsonResponse({ error: "Resource source file not found" }, 404, corsHeaders);
        return jsonResponse(resolved.file.content, 200, corsHeaders);
      }

      if (request.method === "DELETE") {
        const resolvedDel = await resolveResourceFile(env, id);
        if (!resolvedDel) return jsonResponse({ error: "Resource source file not found" }, 404, corsHeaders);
        const delRes = await githubDeleteFile(env, resolvedDel.path, resolvedDel.file.sha, `Delete "${resolvedDel.file.content.title || id}" via site admin editor`);
        if (!delRes.ok) return jsonResponse({ error: "GitHub delete failed", detail: await delRes.text().catch(() => "") }, 502, corsHeaders);
        return jsonResponse({ ok: true, deleted: id }, 200, corsHeaders);
      }

      let body;
      try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      if (!body.fields || typeof body.fields !== "object") return jsonResponse({ error: "fields object is required" }, 400, corsHeaders);
      const resolved = await resolveResourceFile(env, id);
      if (!resolved) return jsonResponse({ error: "Resource source file not found" }, 404, corsHeaders);
      const { file, path: filePath } = resolved;
      const fields = { ...body.fields };
      if (fields.image !== undefined) fields.image = sanitizePhoto(fields.image);
      const updated = { ...file.content, ...fields };
      const commitMessage = `Edit "${updated.title || id}" via site admin editor`;
      const res = await githubPutFile(env, filePath, updated, file.sha, commitMessage);
      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        return jsonResponse({ error: "GitHub commit failed", detail }, 502, corsHeaders);
      }
      return jsonResponse({ ok: true, content: updated }, 200, corsHeaders);
    }

    // Admin: edit sitetext.json (one fixed file — page copy, home-tile text, and now
    // the About/Rules page content) — same GitHub-commit pattern, no slug/id needed.
    if (path === "/api/admin/sitetext" && (request.method === "GET" || request.method === "PUT")) {
      if (!env.GITHUB_TOKEN) return jsonResponse({ error: "Server misconfigured: GITHUB_TOKEN is not set" }, 500, corsHeaders);
      const filePath = "data/sitetext.json";

      if (request.method === "GET") {
        const file = await githubGetFile(env, filePath);
        if (!file) return jsonResponse({ error: "sitetext.json not found" }, 404, corsHeaders);
        return jsonResponse(file.content, 200, corsHeaders);
      }

      let body;
      try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      if (!body.fields || typeof body.fields !== "object") return jsonResponse({ error: "fields object is required" }, 400, corsHeaders);
      const file = await githubGetFile(env, filePath);
      if (!file) return jsonResponse({ error: "sitetext.json not found" }, 404, corsHeaders);
      const updated = { ...file.content, ...body.fields };
      const res = await githubPutFile(env, filePath, updated, file.sha, "Edit page text via site admin editor");
      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        return jsonResponse({ error: "GitHub commit failed", detail }, 502, corsHeaders);
      }
      return jsonResponse({ ok: true, content: updated }, 200, corsHeaders);
    }

    // Admin: the Clubs directory (data/clubs.json - one array file, not per-entry
    // like calendar/resources, since there are only a handful and low churn).
    const CLUBS_FILE_PATH = "data/clubs.json";
    if (path === "/api/admin/clubs" && (request.method === "GET" || request.method === "POST")) {
      if (!env.GITHUB_TOKEN) return jsonResponse({ error: "Server misconfigured: GITHUB_TOKEN is not set" }, 500, corsHeaders);
      const file = await githubGetFile(env, CLUBS_FILE_PATH);
      if (!file) return jsonResponse({ error: "clubs.json not found" }, 404, corsHeaders);
      // The file on disk is { items: [...] }, not a bare array.
      const clubs = Array.isArray(file.content?.items) ? file.content.items : (Array.isArray(file.content) ? file.content : []);

      if (request.method === "GET") return jsonResponse({ clubs }, 200, corsHeaders);

      let body;
      try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      const fields = body.fields;
      if (!fields || typeof fields !== "object") return jsonResponse({ error: "fields object is required" }, 400, corsHeaders);
      const title = String(fields.title || "").trim();
      if (!title) return jsonResponse({ error: "Title is required" }, 400, corsHeaders);
      const desc = String(fields.desc || "").trim();
      if (!desc) return jsonResponse({ error: "Description is required" }, 400, corsHeaders);

      const shortSlug = slugify(title);
      const baseSlug = `club-${shortSlug}`;
      let finalId = baseSlug;
      let finalSlug = shortSlug;
      for (let n = 2; clubs.some((c) => c.id === finalId || c.slug === finalSlug); n++) {
        if (n > 50) return jsonResponse({ error: "Could not find a unique id for this title" }, 500, corsHeaders);
        finalId = `${baseSlug}-${n}`;
        finalSlug = `${shortSlug}-${n}`;
      }

      const newClub = { id: finalId, slug: finalSlug, title, desc };
      const emoji = String(fields.emoji || "").trim().slice(0, 8);
      if (emoji) newClub.emoji = emoji;
      const colour = sanitizeColour(fields.colour);
      if (colour) newClub.colour = colour;
      const textColour = sanitizeColour(fields.textColour);
      if (textColour) newClub.textColour = textColour;
      if (typeof fields.logo === "string" && fields.logo.startsWith("data:")) {
        const photo = sanitizePhoto(fields.logo);
        if (fields.logo && !photo) return jsonResponse({ error: "Logo image is too large or not a supported format" }, 400, corsHeaders);
        if (photo) newClub.logo = photo;
      }
      if (String(fields.signup || "").trim()) newClub.signup = String(fields.signup).trim();

      const updated = [...clubs, newClub];
      const res = await githubPutFile(env, CLUBS_FILE_PATH, { items: updated }, file.sha, `Add club "${title}" via site admin editor`);
      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        return jsonResponse({ error: "GitHub commit failed", detail }, 502, corsHeaders);
      }
      await writeClubRoster(env, updated);
      await setClubDeleted(env, finalId, false).catch(() => {});
      return jsonResponse({ ok: true, id: finalId, club: newClub }, 201, corsHeaders);
    }

    // Main admin: name (or clear) one member as a club's leader. Optional; kept in KV, not in clubs.json.
    const adminLeaderMatch = path.match(/^\/api\/admin\/clubs\/([^/]+)\/leader\/?$/);
    if (adminLeaderMatch && request.method === "PUT") {
      if (leadCtx) return jsonResponse({ error: "Main admin only" }, 403, corsHeaders);
      const clubId = decodeURIComponent(adminLeaderMatch[1]);
      if (!(await isKnownClubId(env, clubId))) return jsonResponse({ error: "Unknown club" }, 404, corsHeaders);
      let b; try { b = await request.json(); } catch { b = {}; }
      const userId = String((b && b.userId) || "");
      const leaders = await readClubLeaders(env);
      if (!userId) delete leaders[clubId];
      else { if (!(await readClubMemberIds(env, clubId)).includes(userId)) return jsonResponse({ error: "They need to be a member of this club first" }, 400, corsHeaders); leaders[clubId] = userId; }
      await env.SITE_DATA.put("clubleaders", JSON.stringify(leaders));
      return jsonResponse({ ok: true }, 200, corsHeaders);
    }
    const adminClubMatch = path.match(/^\/api\/admin\/clubs\/([^/]+)\/?$/);
    if (adminClubMatch && (request.method === "PUT" || request.method === "DELETE")) {
      if (!env.GITHUB_TOKEN) return jsonResponse({ error: "Server misconfigured: GITHUB_TOKEN is not set" }, 500, corsHeaders);
      const id = decodeURIComponent(adminClubMatch[1]);
      const file = await githubGetFile(env, CLUBS_FILE_PATH);
      if (!file) return jsonResponse({ error: "clubs.json not found" }, 404, corsHeaders);
      // The file on disk is { items: [...] }, not a bare array.
      const clubs = Array.isArray(file.content?.items) ? file.content.items : (Array.isArray(file.content) ? file.content : []);
      const idx = clubs.findIndex((c) => c.id === id);
      if (request.method === "DELETE") {
        // Remember the deletion FIRST so the file sync can't bring the club back, even while the old clubs.json is still deployed.
        await setClubDeleted(env, id, true);
        if (idx !== -1) {
          const removed = clubs[idx];
          const updated = clubs.filter((c) => c.id !== id);
          const res = await githubPutFile(env, CLUBS_FILE_PATH, { items: updated }, file.sha, `Remove club "${removed.title || id}" via site admin editor`);
          if (!res.ok) {
            const detail = await res.text().catch(() => "");
            return jsonResponse({ error: "GitHub commit failed", detail }, 502, corsHeaders);
          }
        }
        const rosterNow = await env.SITE_DATA.get(CLUB_ROSTER_KV_KEY).then((r) => { try { const a = JSON.parse(r); return Array.isArray(a) ? a : []; } catch { return []; } });
        await writeClubRoster(env, rosterNow.filter((c) => c.id !== id));
        return jsonResponse({ ok: true, deleted: id }, 200, corsHeaders);
      }
      if (idx === -1) return jsonResponse({ error: "Club not found" }, 404, corsHeaders);

      let body;
      try { body = await request.json(); } catch { return jsonResponse({ error: "Invalid request" }, 400, corsHeaders); }
      if (!body.fields || typeof body.fields !== "object") return jsonResponse({ error: "fields object is required" }, 400, corsHeaders);
      const fields = { ...body.fields };
      if (fields.signup !== undefined) { const v = String(fields.signup || "").trim().slice(0, 500); if (v && !/^https:\/\//i.test(v)) return jsonResponse({ error: "The link must start with https://" }, 400, corsHeaders); fields.signup = v; }
      delete fields.id; // immutable once created
      delete fields.slug; // immutable once created — shared links point at it
      if (fields.emoji !== undefined) fields.emoji = String(fields.emoji || "").trim().slice(0, 8);
      if (fields.colour !== undefined) {
        const colour = sanitizeColour(fields.colour);
        if (fields.colour && !colour) return jsonResponse({ error: "Colour must look like #rrggbb" }, 400, corsHeaders);
        fields.colour = colour;
      }
      if (fields.textColour !== undefined) {
        const textColour = sanitizeColour(fields.textColour);
        if (fields.textColour && !textColour) return jsonResponse({ error: "Text colour must look like #rrggbb" }, 400, corsHeaders);
        fields.textColour = textColour;
      }
      // Only touch logo when the submitted value is an actual new upload (a
      // data: URL) - an edit form re-sending the existing plain-path value
      // unchanged must never silently null it out.
      if (fields.logo !== undefined) {
        if (typeof fields.logo === "string" && fields.logo.startsWith("data:")) {
          const photo = sanitizePhoto(fields.logo);
          if (!photo) return jsonResponse({ error: "Logo image is too large or not a supported format" }, 400, corsHeaders);
          fields.logo = photo;
        } else {
          delete fields.logo;
        }
      }
      if (fields.hidden !== undefined) fields.hidden = fields.hidden === true; // true = temporarily hidden from the public site
      if (fields.memberLimit !== undefined) fields.memberLimit = Math.max(0, Math.min(9999, parseInt(fields.memberLimit, 10) || 0)); // 0 = no limit
      if (fields.desc !== undefined) { fields.desc = String(fields.desc || "").trim().slice(0, 1500); if (!fields.desc) return jsonResponse({ error: "Description can't be empty" }, 400, corsHeaders); }
      const updatedClub = { ...clubs[idx], ...fields };
      const updated = clubs.slice();
      updated[idx] = updatedClub;
      const res = await githubPutFile(env, CLUBS_FILE_PATH, { items: updated }, file.sha, `Edit club "${updatedClub.title || id}" via site admin editor`);
      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        return jsonResponse({ error: "GitHub commit failed", detail }, 502, corsHeaders);
      }
      await writeClubRoster(env, updated);
      return jsonResponse({ ok: true, club: updatedClub }, 200, corsHeaders);
    }

    if (path.startsWith("/api/data/")) {
      const key = path.replace("/api/data/", "");

      if (request.method === "GET") {
        const value = await env.SITE_DATA.get(key);
        return new Response(value || "null", {
          headers: { "Content-Type": "application/json", ...corsHeaders },
        });
      }

      if (request.method === "POST") {
        const body = await request.text();
        await env.SITE_DATA.put(key, body);
        return new Response("OK", { headers: corsHeaders });
      }
    }

    // ---- Editor UI ----

    if (path === "/editor" || path === "/editor/") {
      return new Response(`<!DOCTYPE html>
<html>
<head>
  <title>4DASISTAS Editor</title>
  <style>
    body { font-family: system-ui; max-width: 800px; margin: 40px auto; padding: 20px; }
    textarea { width: 100%; height: 400px; font-family: monospace; }
    button { padding: 10px 20px; background: #373d3b; color: white; border: none; cursor: pointer; }
    .header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 20px; }
    a { color: #373d3b; text-decoration: none; }
  </style>
</head>
<body>
  <div class="header">
    <h1>4DASISTAS Tab Editor</h1>
    <a href="/logout">Logout</a>
  </div>
  <p>Select a data key to edit below.</p>
  <div style="margin-bottom: 20px;">
    <select id="keySelect" onchange="loadKey()">
      <option value="">-- Select data key --</option>
      <option value="sports">Sports</option>
      <option value="gatherings">Gatherings</option>
      <option value="dayactivities">Day Activities</option>
      <option value="trips">Trips</option>
      <option value="clubs">Clubs</option>
      <option value="resources">Resources</option>
      <option value="smallbusinesses">Small Businesses</option>
      <option value="mosquegatherings">Mosque Gatherings</option>
    </select>
  </div>
  <textarea id="editor" placeholder="Select a key above to load data..."></textarea>
  <br><br>
  <button onclick="save()">Save</button>
  <p id="status" style="margin-top: 10px;"></p>
  <script>
    async function loadKey() {
      const key = document.getElementById('keySelect').value;
      if (!key) return;
      const res = await fetch('/api/data/' + key);
      document.getElementById('editor').value = await res.text();
      document.getElementById('status').textContent = 'Loaded: ' + key;
    }
    async function save() {
      const key = document.getElementById('keySelect').value;
      if (!key) { alert('Select a key first'); return; }
      const data = document.getElementById('editor').value;
      const res = await fetch('/api/data/' + key, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: data
      });
      if (res.ok) {
        document.getElementById('status').textContent = 'Saved!';
      } else {
        document.getElementById('status').textContent = 'Error: ' + res.status;
      }
    }
  </script>

  <hr style="margin: 40px 0;">
  <h2>Club Members Schedule — Admin</h2>
  <p style="font-size: 13px; color: #666;">View every club's member list and reset a member's PIN if they lose it (they'll need the new PIN to sign back in).</p>
  <div id="clubMembersPanel">Loading…</div>
  <script>
    function escapeCmAdmin(s) {
      const d = document.createElement('div');
      d.textContent = s == null ? '' : String(s);
      return d.innerHTML;
    }
    async function loadClubMembers() {
      const panel = document.getElementById('clubMembersPanel');
      const res = await fetch('/api/admin/club-members', { credentials: 'include' });
      if (!res.ok) { panel.textContent = 'Failed to load (' + res.status + ')'; return; }
      const data = await res.json();
      const clubIds = Object.keys(data).filter(id => data[id].length);
      if (!clubIds.length) { panel.textContent = 'No club members yet.'; return; }
      panel.innerHTML = clubIds.map(clubId => {
        const members = data[clubId];
        return '<h3>' + escapeCmAdmin(clubId) + '</h3><table style="width:100%;border-collapse:collapse;margin-bottom:20px;">' +
          members.map(m => '<tr style="border-bottom:1px solid #ddd;"><td style="padding:6px;">' +
            (m.photo ? '<img src="' + escapeCmAdmin(m.photo) + '" style="width:28px;height:28px;border-radius:50%;object-fit:cover;vertical-align:middle;margin-right:8px;">' : '') +
            escapeCmAdmin(m.name) + ' <span style="color:#888;">@' + escapeCmAdmin(m.username || '?') + '</span></td>' +
            '<td style="padding:6px;text-align:right;"><button onclick="resetClubMemberPin(\\'' + clubId + '\\',\\'' + m.id + '\\')">Reset PIN</button> ' +
            '<button onclick="removeClubMember(\\'' + clubId + '\\',\\'' + m.id + '\\')" style="background:#c00;">Remove</button></td></tr>').join('') +
          '</table>';
      }).join('');
    }
    async function resetClubMemberPin(clubId, memberId) {
      const res = await fetch('/api/admin/club-members/' + encodeURIComponent(clubId) + '/' + encodeURIComponent(memberId) + '/reset-pin', { method: 'POST', credentials: 'include' });
      const data = await res.json();
      if (res.ok) alert('New PIN: ' + data.pin + '\\n\\nTell this member their new PIN so they can sign back in.');
      else alert('Error: ' + (data.error || res.status));
    }
    async function removeClubMember(clubId, memberId) {
      if (!confirm('Remove this member? This cannot be undone.')) return;
      const res = await fetch('/api/admin/club-members/' + encodeURIComponent(clubId) + '/' + encodeURIComponent(memberId), { method: 'DELETE', credentials: 'include' });
      if (res.ok) loadClubMembers(); else alert('Error: ' + res.status);
    }
    loadClubMembers();
  </script>
</body>
</html>`, {
        headers: { "Content-Type": "text/html", ...corsHeaders },
      });
    }

    // ---- Default ----

    // The app shell (index.html, and the service worker / manifest that control it) must never be cached
    // at Cloudflare's edge. It kept coming back "cf-cache-status: HIT" on a stale copy after a deploy, so a
    // link/routing change that already shipped could still look broken for a while depending which edge
    // node a visitor hit. Everything else (images, /data/*.json, fonts) keeps its normal caching.
    if (env.ASSETS) {
      const res = await env.ASSETS.fetch(request);
      const isShell = path === "/" || path === "/index.html" || path === "/service-worker.js" || path === "/manifest.webmanifest";
      if (isShell) {
        const fresh = new Response(res.body, res);
        fresh.headers.set("Cache-Control", "no-store, must-revalidate");
        return fresh;
      }
      return res;
    }
    return new Response("4DASISTAS Worker — use /api/data/:key, /editor, /login, or /logout", {
      headers: { "Content-Type": "text/plain", ...corsHeaders },
    });
  },

  async scheduled(controller, env, ctx) {
    if (controller.cron === "*/5 * * * *") {
      ctx.waitUntil(adminQFlush(env).catch((e) => console.log("admin emails failed", String(e && e.message))));
      ctx.waitUntil(remindersCron(env, remKit()).catch((e) => console.error("event reminder queue failed", String(e && e.message))));
      ctx.waitUntil(clubDailySend(env, controller.scheduledTime || Date.now()).catch((e) => console.error("club daily email failed", String(e && e.message))));
      ctx.waitUntil((async () => { // duplicate accounts, a few at a time: "run" (set every night) = exact copies; a list of [id, id] = pairs the admin confirmed
        const job = (await env.SITE_DATA.get("job:mergedupes")) || ""; if (job !== "run" && job[0] !== "[") return;
        if (job[0] === "[") { const pairs = JSON.parse(job), now = pairs.shift(); await env.SITE_DATA.put("job:mergedupes", pairs.length ? JSON.stringify(pairs) : "run"); if (now) await mergePair(env, now[0], now[1]); return; }
        const x = await mergeSomeDupes(env); if (!x.left) await env.SITE_DATA.put("job:mergedupes", "done");
      })().catch((e) => console.error("merge duplicates failed", String(e && e.stack || e))));
      ctx.waitUntil(calWaitCron(env, ctx).catch((e) => console.error("waitlist check failed", String(e && e.message))));
      if (new Date(controller.scheduledTime || Date.now()).getUTCMinutes() !== 25) return;
      // hourly: event reminders (a few people per run)
      ctx.waitUntil(calSendReminders(env, ctx).catch((e) => console.log("event reminders failed", String(e && e.message))));
      ctx.waitUntil(emailQRun(env, ctx).catch((e) => console.log("scheduled emails failed", String(e && e.message))));
      ctx.waitUntil((async () => { try { let n = 0; let items = []; try { const rr = await fetchSiteFile(env, "/data/resources.json"); const j = rr && rr.ok ? await rr.json() : {}; items = Array.isArray(j.items) ? j.items : []; } catch {} for (const r of items) { const m = String((r && r.instagram) || "").match(/instagram\.com\/([A-Za-z0-9._]{1,30})/); if (!m) continue; const u = m[1].toLowerCase(); if (await env.SITE_DATA.get(`igok:${u}`)) continue; await igCheck(env, u); if (++n >= 8) break; } } catch {} })()); // keep the "Instagram works" list fresh for the business of the day
      return;
    }
    ctx.waitUntil(env.SITE_DATA.put("job:mergedupes", "run").catch(() => {})); // nightly: any exact copy that slipped through gets merged
    ctx.waitUntil((async () => { try { if (!(await env.SITE_DATA.get("phoneidx:built"))) await rebuildPhoneIndex(env); if (await seenEnsure(env)) await env.DB.prepare("DELETE FROM rate_limits WHERE exp < ?").bind(Date.now()).run(); } catch (e) { console.log("maintenance failed", e && e.message); } })());
    ctx.waitUntil((async () => { try { const claimed = await claimBackupSlot(env); console.log("daily backup slot", claimed ? "claimed — sending" : "already taken — skipping"); if (claimed) await sendBackupEmail(env, "Daily backup"); } catch (e) { console.error("Backup email failed", String(e)); } })()); // once a day; independent of the digest below
    if (!env.RESEND_API_KEY) return;
    let subscribers = JSON.parse((await env.SITE_DATA.get(SUBSCRIBER_INDEX_KEY)) || "[]");
    { const seenE = new Set(); subscribers = subscribers.filter((x) => x && x.email && !x.paused && !seenE.has(x.email) && seenE.add(x.email)); } // one email per address, none to paused ones
    if (!subscribers.length) return;
    const { dateString, events } = await readTodayEvents(env);
    if (!events.length) return;
    if (!(await claimBackupSlot(env, "digest"))) { console.log("daily digest already sent today — skipping"); return; } // the cron fired more than once (that's why the digest arrived 4 times)
    const origin = env.SITE_ORIGIN || "https://4dasistas.ca";
    const subject = `What's on today at 4DASISTAS — ${dateString}`;
    for (const subscriber of subscribers) {
      const unsubscribeUrl = `${origin}/api/unsubscribe?token=${encodeURIComponent(subscriber.token)}`, manageUrl = `${origin}/api/manage-subscription?token=${encodeURIComponent(subscriber.token)}`;
      ctx.waitUntil(postResend(env, { from: env.FROM_EMAIL || "4DASISTAS <updates@4dasistas.ca>", to: [subscriber.email], subject, html: digestEmailHtml(env, dateString, events, unsubscribeUrl, manageUrl) }));
    }
  },
};
