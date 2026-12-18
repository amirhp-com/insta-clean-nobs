// Deterministic fake Instagram account for local development and tests.
// Same seed, same accounts, same lists. Times are relative to `now`.

export const VIEWER_ID = '1000';
export const VIEWER_USERNAME = 'demo.account';
export const DEFAULT_PIC_MARK = '44884218_345707102882519_2446069589734326272_n';

const DAY = 86_400_000;

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FIRST = [
  'sara', 'ali', 'maryam', 'reza', 'nina', 'omid', 'leila', 'arash', 'mina', 'kian', 'emma', 'liam', 'olivia', 'noah',
  'ava', 'lucas', 'mia', 'ethan', 'zahra', 'amir', 'niloofar', 'hamed', 'parisa', 'babak', 'sophia', 'daniel', 'chloe',
  'mateo', 'yasmin', 'karim', 'elena', 'marco', 'hana', 'kenji', 'ines', 'pablo', 'aria', 'dariush', 'shirin', 'farid',
];
const LAST = [
  'ahmadi', 'rezaei', 'karimi', 'hosseini', 'moradi', 'smith', 'johnson', 'garcia', 'rossi', 'muller', 'nakamura', 'silva',
  'tehrani', 'jafari', 'sadeghi', 'novak', 'kowalski', 'dubois', 'larsen', 'costa', 'bauer', 'haddad', 'nazari', 'farahani',
  'stone', 'reyes', 'kaya', 'yilmaz', 'park', 'kim',
];
const WORDS = [
  'travels', 'photo', 'studio', 'art', 'daily', 'kitchen', 'design', 'coffee', 'books', 'films', 'fit', 'music', 'garden',
  'lens', 'notes', 'craft', 'style', 'yoga', 'bakes', 'trails', 'ink', 'clay', 'code', 'vibes', 'journal',
];
const BIOS = [
  'Coffee first.', 'Photographer based in Tehran', 'Designer / maker', 'Travel, food and long walks', 'Books and bad puns',
  'Product designer. Opinions are my own.', 'Plant parent', 'Running on espresso', 'Architecture student', 'Home cook',
  'Small business owner', 'Film photography only', 'Teacher and runner', 'Making things with clay', '',
];
const GHOST_BIOS = ['', '', '', '', 'follow back', 'dm for promo', 'earn $500 daily, link below', 'crypto signals'];
const COMMENTS = [
  'Love this!', 'So good', 'Beautiful shot', 'Where is this?', 'Amazing', 'This made my day', 'Need this', 'Wow',
  'Great colors', 'Saving this', 'Congrats!', 'Haha yes', 'Miss this place', 'Perfect light',
];
const COLORS = ['#e76f51', '#2a9d8f', '#264653', '#e9c46a', '#8e7dbe', '#f4a261', '#3a86ff', '#ef476f', '#06d6a0', '#118ab2'];

export function avatarUrl(user) {
  if (user.defaultPic) {
    const svg =
      `<svg xmlns='http://www.w3.org/2000/svg' width='150' height='150' viewBox='0 0 150 150'>` +
      `<rect width='150' height='150' fill='#dbdbdb'/><circle cx='75' cy='58' r='27' fill='#fff'/>` +
      `<ellipse cx='75' cy='140' rx='48' ry='40' fill='#fff'/></svg>`;
    // The fragment carries the default-avatar file name the client looks for, like the real CDN URL does.
    return `data:image/svg+xml,${encodeURIComponent(svg)}#${DEFAULT_PIC_MARK}.jpg`;
  }
  const letters = (user.fullName || user.username).split(/[\s._]+/).filter(Boolean).slice(0, 2).map((s) => s[0].toUpperCase()).join('') || '?';
  const color = COLORS[Number(user.id) % COLORS.length];
  const svg =
    `<svg xmlns='http://www.w3.org/2000/svg' width='150' height='150' viewBox='0 0 150 150'>` +
    `<rect width='150' height='150' fill='${color}'/>` +
    `<text x='75' y='77' font-family='Arial,sans-serif' font-size='56' fill='#fff' text-anchor='middle' dominant-baseline='middle'>${letters}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/**
 * Build the whole fake world.
 * kinds: ghost (default avatar, nothing posted, follows thousands), active, dormant (stopped posting years ago),
 * casual (few posts), celeb (verified), gone (deactivated, profile lookups 404).
 */
export function buildDataset({ seed = 20240611, now = Date.now() } = {}) {
  const rnd = mulberry32(seed);
  const int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
  const chance = (p) => rnd() < p;

  const users = new Map();
  const byName = new Map();
  let nextId = 5_000_000_000;

  const uniqueName = (make) => {
    for (let i = 0; ; i++) {
      const name = i < 20 ? make() : `${make()}${i}`;
      if (!byName.has(name) && name !== VIEWER_USERNAME) return name;
    }
  };

  const realName = (f, l) => {
    switch (int(0, 5)) {
      case 0: return `${f}.${l}`;
      case 1: return `${f}_${l}`;
      case 2: return `${f}${l}`;
      case 3: return `${f}.${pick(WORDS)}`;
      case 4: return `${pick(WORDS)}.by.${f}`;
      default: return `${f}${int(1, 99)}`;
    }
  };
  const ghostName = () => {
    switch (int(0, 3)) {
      case 0: return `user${int(10_000_000, 99_999_999)}`;
      case 1: return `${pick(FIRST)}${pick(LAST)}${int(1000, 99_999)}`;
      case 2: return `${pick(FIRST)}_${Math.floor(rnd() * 1e8).toString(36)}${int(10, 999)}`;
      default: return `${pick(FIRST)}.${pick(LAST)}.${int(100_000, 9_999_999)}`;
    }
  };
  const title = (s) => s.charAt(0).toUpperCase() + s.slice(1);

  const postTimes = (count, newestAgoDays, spreadDays) => {
    const out = [];
    let t = now - newestAgoDays * DAY - int(0, 20) * 3_600_000;
    for (let i = 0; i < Math.min(12, count); i++) {
      out.push(t);
      t -= Math.max(1, Math.floor(rnd() * spreadDays)) * DAY;
    }
    return out;
  };

  const add = (kind) => {
    const id = String(nextId);
    nextId += int(1, 97_331);
    let u;
    if (kind === 'ghost') {
      const username = uniqueName(ghostName);
      const posts = chance(0.82) ? 0 : int(1, 3);
      u = {
        id, username, kind,
        fullName: chance(0.6) ? '' : `${title(pick(FIRST))} ${title(pick(LAST))}`,
        isPrivate: chance(0.5), isVerified: false, defaultPic: chance(0.85), isBusiness: false,
        posts, followers: int(0, 60), following: int(800, 7500),
        bio: pick(GHOST_BIOS), externalUrl: '',
        postTimes: posts ? postTimes(posts, int(400, 1500), 200) : [],
      };
    } else if (kind === 'celeb') {
      const username = uniqueName(() => `${pick(FIRST)}${pick(['', '.official', 'official', '.studio'])}`);
      const posts = int(300, 4000);
      u = {
        id, username, kind,
        fullName: `${title(pick(FIRST))} ${title(pick(LAST))}`,
        isPrivate: false, isVerified: true, defaultPic: false, isBusiness: chance(0.5),
        posts, followers: int(50_000, 3_000_000), following: int(50, 900),
        bio: pick(BIOS), externalUrl: `https://example.com/${username}`,
        postTimes: postTimes(posts, int(0, 3), 3),
      };
    } else {
      const f = pick(FIRST);
      const l = pick(LAST);
      const username = uniqueName(() => realName(f, l));
      const active = kind === 'active';
      const posts = kind === 'casual' ? int(1, 6) : active ? int(30, 900) : int(5, 200);
      const newest = active ? int(0, 20) : kind === 'casual' ? int(10, 120) : int(400, 1800);
      u = {
        id, username, kind,
        fullName: chance(0.9) ? `${title(f)} ${title(l)}` : title(f),
        isPrivate: chance(active ? 0.3 : 0.4), isVerified: false, defaultPic: kind === 'casual' && chance(0.3),
        isBusiness: active && chance(0.1),
        posts, followers: int(80, 5000), following: int(100, 1200),
        bio: pick(BIOS), externalUrl: active && chance(0.15) ? `https://example.com/${username}` : '',
        postTimes: postTimes(posts, newest, active ? 12 : 60),
      };
    }
    u.deactivated = kind === 'gone';
    users.set(id, u);
    byName.set(u.username, id);
    return u;
  };

  // followers, newest first once shuffled
  const followerKinds = [
    ['ghost', 7200], ['active', 2940], ['celeb', 60], ['dormant', 1500], ['casual', 285], ['gone', 15],
  ];
  const followers = [];
  for (const [kind, n] of followerKinds) {
    for (let i = 0; i < n; i++) followers.push(add(kind).id);
  }
  const followerSet = new Set(followers);
  shuffle(followers, rnd);

  // following: half mutual (from real accounts), half people who don't follow back
  const realFollowers = followers.filter((id) => ['active', 'celeb', 'casual'].includes(users.get(id).kind));
  const following = [];
  const followingSet = new Set();
  const follow = (id) => {
    if (followingSet.has(id)) return;
    followingSet.add(id);
    following.push(id);
  };
  shuffle([...realFollowers], rnd).slice(0, 450).forEach(follow);
  for (let i = 0; i < 80; i++) follow(add('celeb').id);
  for (let i = 0; i < 330; i++) follow(add(chance(0.8) ? 'active' : 'dormant').id);
  for (let i = 0; i < 25; i++) follow(followers[int(0, followers.length - 1)]);
  shuffle(following, rnd);

  const activePool = [...users.values()].filter((u) => u.kind === 'active' || u.kind === 'celeb').map((u) => u.id);
  const dormantPool = followers.filter((id) => users.get(id).kind === 'dormant');
  const ghostPool = followers.filter((id) => users.get(id).kind === 'ghost');

  const sample = (pool, n) => {
    const out = new Set();
    while (out.size < Math.min(n, pool.length)) out.add(pool[Math.floor(rnd() * pool.length)]);
    return [...out];
  };

  // 30 own posts, one every few days
  const media = [];
  let t = now - int(1, 3) * DAY;
  for (let i = 0; i < 30; i++) {
    const pk = String(3_100_000_000_000_000_000n + BigInt(i * 7919 + 13));
    const likers = [...new Set([...sample(activePool, int(90, 420)), ...sample(dormantPool, int(0, 25)), ...sample(ghostPool, int(0, 6))])];
    const comments = sample(activePool, int(0, 22)).map((uid) => ({
      userId: uid,
      at: t + int(60, 3 * 86_400) * 1000,
      text: pick(COMMENTS),
    }));
    comments.sort((a, b) => b.at - a.at);
    media.push({ pk, code: shortcode(rnd), takenAt: t, likers, comments });
    t -= int(2, 7) * DAY;
  }

  // three live stories from the last day
  const stories = [0, 1, 2].map((i) => ({
    pk: String(3_200_000_000_000_000_000n + BigInt(i * 101 + 7)),
    takenAt: now - (20 - i * 6) * 3_600_000,
    viewers: [...new Set([...sample(activePool, int(80, 260)), ...sample(ghostPool, int(5, 30))])],
  }));

  // 40 direct threads, a few of them groups
  const mutuals = following.filter((id) => followerSet.has(id));
  const threads = [];
  for (let i = 0; i < 40; i++) {
    const group = i % 13 === 5;
    threads.push({
      id: `34028236692093846346${String(i).padStart(4, '0')}`,
      userIds: group ? sample(mutuals, int(2, 4)) : [mutuals[(i * 37) % mutuals.length]],
      lastActivityAt: now - int(0, 300) * DAY - int(0, 86_400) * 1000,
    });
  }
  threads.sort((a, b) => b.lastActivityAt - a.lastActivityAt);

  const viewer = {
    id: VIEWER_ID,
    username: VIEWER_USERNAME,
    fullName: 'Demo Account',
    isPrivate: false,
    isVerified: false,
    defaultPic: false,
    isBusiness: false,
    bio: 'Testing ground for Insta Clean NoBS',
    externalUrl: '',
    kind: 'viewer',
    postTimes: media.slice(0, 12).map((m) => m.takenAt),
  };

  return {
    now,
    viewer,
    users,
    byName,
    followers,
    following,
    followerSet,
    followingSet,
    blocked: new Set(),
    requested: new Set(),
    media,
    stories,
    threads,
  };
}

function shuffle(arr, rnd) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function shortcode(rnd) {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';
  let s = 'C';
  for (let i = 0; i < 10; i++) s += abc[Math.floor(rnd() * abc.length)];
  return s;
}
