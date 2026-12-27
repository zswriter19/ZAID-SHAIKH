'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DB_PATH = path.join(DATA_DIR, 'syr.db');

fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || typeof storedHash !== 'string' || !storedHash.includes(':')) {
    return false;
  }
  const [salt, keyHex] = storedHash.split(':');
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

function slugify(text) {
  const base = String(text || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return base || `entry-${crypto.randomBytes(3).toString('hex')}`;
}

function uniqueSlug(title, excludeId = null) {
  const base = slugify(title);
  let candidate = base;
  let n = 2;
  while (true) {
    const existing = excludeId
      ? db.prepare('SELECT id FROM writings WHERE slug = ? AND id != ?').get(candidate, excludeId)
      : db.prepare('SELECT id FROM writings WHERE slug = ?').get(candidate);
    if (!existing) return candidate;
    candidate = `${base}-${n++}`;
  }
}

function initSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS admin_users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      admin_id INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      FOREIGN KEY (admin_id) REFERENCES admin_users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS writings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT UNIQUE NOT NULL,
      title TEXT NOT NULL,
      category TEXT NOT NULL CHECK (category IN ('shayari', 'thought', 'note')),
      content TEXT NOT NULL,
      excerpt TEXT DEFAULT '',
      mood TEXT DEFAULT '',
      tags TEXT DEFAULT '',
      script_dir TEXT NOT NULL DEFAULT 'ltr' CHECK (script_dir IN ('ltr', 'rtl')),
      language TEXT DEFAULT 'English / Hinglish',
      written_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('published', 'draft')),
      is_featured INTEGER NOT NULL DEFAULT 0,
      recommend_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS reviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      writing_id INTEGER NOT NULL,
      author_name TEXT NOT NULL,
      rating INTEGER CHECK (rating IS NULL OR (rating >= 1 AND rating <= 5)),
      comment TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
      operator_reply TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      moderated_at TEXT,
      FOREIGN KEY (writing_id) REFERENCES writings(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS recommendations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      rec_type TEXT NOT NULL CHECK (rec_type IN ('book', 'music', 'topic', 'movie', 'prompt', 'other')),
      description TEXT NOT NULL,
      link_url TEXT DEFAULT '',
      suggested_by TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
      operator_note TEXT DEFAULT '',
      is_featured INTEGER NOT NULL DEFAULT 0,
      upvotes INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      moderated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS reaction_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      target_type TEXT NOT NULL CHECK (target_type IN ('writing', 'recommendation')),
      target_id INTEGER NOT NULL,
      voter_key TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(target_type, target_id, voter_key)
    );

    CREATE INDEX IF NOT EXISTS idx_writings_date ON writings(written_date DESC);
    CREATE INDEX IF NOT EXISTS idx_writings_category ON writings(category);
    CREATE INDEX IF NOT EXISTS idx_writings_status ON writings(status);
    CREATE INDEX IF NOT EXISTS idx_reviews_writing ON reviews(writing_id);
    CREATE INDEX IF NOT EXISTS idx_reviews_status ON reviews(status);
    CREATE INDEX IF NOT EXISTS idx_recs_status ON recommendations(status);
  `);
}

function seedIfNeeded() {
  const now = new Date().toISOString();

  // Default settings
  const defaultSettings = {
    site_title: 'Syr',
    site_tagline: 'Shayari, quiet thoughts, and late-night notes — dated and kept for anyone who wishes to read.',
    author_name: 'Syr Journal',
    about_text: 'A personal literary corner collecting Urdu & Hinglish shayari, fleeting thoughts, and honest everyday notes. Readers may leave reviews and recommend books, songs, or future writing prompts — thoughtfully reviewed before appearing.',
    auto_approve_reviews: 'false',
    auto_approve_recommendations: 'false',
  };

  const insertSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(defaultSettings)) {
    insertSetting.run(k, v);
  }

  // Default admin user
  const adminCount = db.prepare('SELECT COUNT(*) AS count FROM admin_users').get().count;
  if (adminCount === 0) {
    const initialUser = process.env.ADMIN_USER || 'admin';
    const initialPass = process.env.ADMIN_PASSWORD || '1907';
    db.prepare('INSERT INTO admin_users (username, password_hash, updated_at) VALUES (?, ?, ?)').run(
      initialUser,
      hashPassword(initialPass),
      now
    );
  }

  // Seed initial writings only on a fresh database
  const writingCount = db.prepare('SELECT COUNT(*) AS count FROM writings').get().count;
  if (writingCount === 0) {
    const insertWriting = db.prepare(`
      INSERT INTO writings (
        slug, title, category, content, excerpt, mood, tags, script_dir, language,
        written_date, status, is_featured, recommend_count, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const seedWritings = [
      {
        title: 'Khamoshi Ki Aawaz',
        category: 'shayari',
        content: [
          'Khamoshiyon mein bhi ek guftagu si rehti hai,',
          'Har be-khabar lamhe mein ek aarzoo si rehti hai.',
          '',
          'Log kehte hain bhool jao jo beet gaya,',
          'Magar shaam ke aangan mein wahi khushboo si rehti hai.'
        ].join('\n'),
        excerpt: 'On the quiet conversations that linger long after dusk.',
        mood: 'Reflective',
        tags: 'khamoshi,shaam,yaadein',
        script_dir: 'ltr',
        language: 'Hinglish',
        written_date: '2026-12-26',
        status: 'published',
        is_featured: 1,
        recommend_count: 18,
      },
      {
        title: 'On Keeping Small Promises',
        category: 'thought',
        content: [
          'Most of us wait for grand turning points to feel like we are becoming someone better. Yet trust in ourselves is quietly built through the smallest promises: sleeping when the night asks for rest, writing down one honest line before the day slips away, calling a friend back without waiting for a perfect excuse.',
          '',
          'Consistency does not announce itself loudly. It looks ordinary up close, and unmistakable from a year away.'
        ].join('\n'),
        excerpt: 'How quiet, ordinary consistency builds self-trust over time.',
        mood: 'Calm',
        tags: 'habits,clarity,growth',
        script_dir: 'ltr',
        language: 'English',
        written_date: '2026-12-22',
        status: 'published',
        is_featured: 0,
        recommend_count: 12,
      },
      {
        title: 'Chaand Aur Chhat',
        category: 'shayari',
        content: [
          'Aasman ki chhat pe jab tanha chaand utarta hai,',
          'Dil ka koi purana kona dheere se sanwarta hai.',
          '',
          'Likha nahi jo kagaz par, woh aankhon ne padh liya,',
          'Waqt tha gehra magar, ek muskurahat mein guzar gaya.'
        ].join('\n'),
        excerpt: 'A couplet written on a winter rooftop.',
        mood: 'Nostalgic',
        tags: 'chaand,raat,sukoon',
        script_dir: 'ltr',
        language: 'Hinglish',
        written_date: '2026-12-18',
        status: 'published',
        is_featured: 0,
        recommend_count: 24,
      },
      {
        title: 'Winter Reading & Chai Notes',
        category: 'note',
        content: [
          'Things worth returning to before the year closes:',
          '',
          '1. Re-read two chapters of old favorite poetry slowly, aloud.',
          '2. Write down five moments from 2026 that felt unexpectedly kind.',
          '3. Keep a pocket notebook beside the kettle — half of the best lines arrive uninvited when the hands are warm and the phone is in another room.',
          '4. Draft a longer note on how music changes the temperature of a memory.'
        ].join('\n'),
        excerpt: 'A short end-of-December checklist for slow reading and writing.',
        mood: 'Grounded',
        tags: 'notebook,winter,reading',
        script_dir: 'ltr',
        language: 'English',
        written_date: '2026-12-14',
        status: 'published',
        is_featured: 0,
        recommend_count: 9,
      },
      {
        title: 'Distance Doesn’t Always Mean Far',
        category: 'thought',
        content: [
          'There is a curious kindness in knowing that some people understand your silences even from miles away, while sometimes two chairs across the same table can feel worlds apart.',
          '',
          'Closeness is measured in attention, not geography. When someone listens without rushing to fix your sentence, distance quietly shrinks.'
        ].join('\n'),
        excerpt: 'Attention, not geography, defines closeness.',
        mood: 'Warm',
        tags: 'connection,reflection,silence',
        script_dir: 'ltr',
        language: 'English',
        written_date: '2026-12-09',
        status: 'published',
        is_featured: 0,
        recommend_count: 15,
      },
      {
        title: 'Unfinished Draft: Subah Ki Dhoop',
        category: 'note',
        content: [
          'Working note to expand later:',
          '',
          'Morning sunlight lands differently in December — softer, unhurried, like a letter someone folded carefully before leaving it at the doorstep. Turn this image into a 4-line shayari when the rhythm clicks.'
        ].join('\n'),
        excerpt: 'A private draft note for a future winter shayari.',
        mood: 'Hopeful',
        tags: 'draft,dhoop,subah',
        script_dir: 'ltr',
        language: 'English / Hinglish',
        written_date: '2026-12-25',
        status: 'draft',
        is_featured: 0,
        recommend_count: 0,
      },
    ];

    for (const w of seedWritings) {
      insertWriting.run(
        uniqueSlug(w.title),
        w.title,
        w.category,
        w.content,
        w.excerpt,
        w.mood,
        w.tags,
        w.script_dir,
        w.language,
        w.written_date,
        w.status,
        w.is_featured,
        w.recommend_count,
        now,
        now
      );
    }

    // Seed reviews (2 approved, 1 pending for the operator queue)
    const first = db.prepare('SELECT id FROM writings ORDER BY id ASC LIMIT 1').get();
    const third = db.prepare('SELECT id FROM writings ORDER BY id ASC LIMIT 1 OFFSET 2').get();
    const second = db.prepare('SELECT id FROM writings ORDER BY id ASC LIMIT 1 OFFSET 1').get();

    const insertReview = db.prepare(`
      INSERT INTO reviews (writing_id, author_name, rating, comment, status, operator_reply, created_at, moderated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    if (first) {
      insertReview.run(
        first.id,
        'Aarav',
        5,
        'That closing line about "shaam ke aangan" stayed with me all evening. Really gentle rhythm.',
        'approved',
        'Thank you for reading so closely, Aarav. Glad it resonated.',
        '2026-12-26T10:15:00.000Z',
        '2026-12-26T11:00:00.000Z'
      );
      insertReview.run(
        first.id,
        'Meera',
        5,
        'Would love to read a companion shayari on winter mornings next!',
        'pending',
        '',
        '2026-12-26T15:30:00.000Z',
        null
      );
    }

    if (third) {
      insertReview.run(
        third.id,
        'Kabir',
        4,
        'Simple words, deeply visual. Felt like sitting on a terrace in December.',
        'approved',
        '',
        '2026-12-19T18:20:00.000Z',
        '2026-12-20T09:05:00.000Z'
      );
    }

    if (second) {
      insertReview.run(
        second.id,
        'Nisha',
        5,
        'Needed the reminder about ordinary consistency today. Saving this note.',
        'approved',
        'Grateful you stopped by — wishing you steady days ahead.',
        '2026-12-23T08:40:00.000Z',
        '2026-12-23T12:10:00.000Z'
      );
    }

    // Seed recommendations (2 approved, 1 pending)
    const insertRec = db.prepare(`
      INSERT INTO recommendations (
        title, rec_type, description, link_url, suggested_by, status, operator_note, is_featured, upvotes, created_at, moderated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    insertRec.run(
      'Diwan-e-Ghalib (Selected Couplets)',
      'book',
      'An essential collection for anyone who loves layers of meaning packed into two spare lines.',
      '',
      'Rohan',
      'approved',
      'Always on the bedside table — a timeless pick.',
      1,
      14,
      '2026-12-15T14:00:00.000Z',
      '2026-12-15T16:30:00.000Z'
    );

    insertRec.run(
      'Prompt: Write about a city that remembers you',
      'topic',
      'A shayari or short note about old streets, stations, or tea stalls that still hold fragments of who you were.',
      '',
      'Ananya',
      'approved',
      'Added to the January writing list!',
      0,
      9,
      '2026-12-21T11:25:00.000Z',
      '2026-12-21T14:15:00.000Z'
    );

    insertRec.run(
      'Late Night Acoustic Ghazals Playlist',
      'music',
      'Slow instrumental and acoustic renditions that pair beautifully with writing notes after midnight.',
      '',
      'Dev',
      'pending',
      '',
      0,
      0,
      '2026-12-26T16:10:00.000Z',
      null
    );
  }
}

initSchema();
seedIfNeeded();

module.exports = {
  db,
  DB_PATH,
  hashPassword,
  verifyPassword,
  uniqueSlug,
  slugify,
};
