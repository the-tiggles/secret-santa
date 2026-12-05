// Group storage. Each group is one JSON document.
//
// - With DATABASE_URL set (e.g. Neon), groups live in Postgres and survive deploys.
// - Without it, they live in a local JSON file (handy for development and tests).
//
// API (all async):
//   get(id)             -> group or null
//   create(group)       -> stores a new group
//   update(id, fn)      -> loads the group with a lock, runs fn(group) which may mutate it,
//                          saves it, and returns fn's result. Returns undefined if not found.
//                          If fn throws, nothing is saved.

const normId = (id) => String(id).toUpperCase();

// ---------- Postgres ----------

function postgresStore(connectionString) {
  const { Pool } = require('pg');
  // Neon URLs say sslmode=require; pg already treats that as full certificate checks,
  // so say so explicitly (silences pg's deprecation warning, same security).
  connectionString = connectionString.replace(/sslmode=(require|prefer|verify-ca)\b/, 'sslmode=verify-full');
  const pool = new Pool({ connectionString, max: 5 });
  pool.on('error', (err) => console.error('Postgres pool error:', err.message));

  let ready;
  const init = () =>
    (ready ??= pool.query(`
      CREATE TABLE IF NOT EXISTS groups (
        id         text PRIMARY KEY,
        data       jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`).catch((err) => { ready = undefined; throw err; }));

  return {
    kind: 'postgres',
    init,
    async get(id) {
      await init();
      const { rows } = await pool.query('SELECT data FROM groups WHERE id = $1', [normId(id)]);
      return rows[0]?.data ?? null;
    },
    async create(group) {
      await init();
      await pool.query('INSERT INTO groups (id, data) VALUES ($1, $2)', [group.id, group]);
    },
    async update(id, fn) {
      await init();
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        // FOR UPDATE locks the row so two people joining at once can't overwrite each other.
        const { rows } = await client.query('SELECT data FROM groups WHERE id = $1 FOR UPDATE', [normId(id)]);
        if (!rows[0]) {
          await client.query('ROLLBACK');
          return undefined;
        }
        const group = rows[0].data;
        const result = await fn(group);
        await client.query('UPDATE groups SET data = $2, updated_at = now() WHERE id = $1', [normId(id), group]);
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

// ---------- JSON file ----------

function fileStore(file) {
  const fs = require('fs');
  const path = require('path');
  let db;
  try {
    db = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  if (!db?.groups) db = { groups: {} };

  function save() {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(db, null, 2));
    fs.renameSync(`${file}.tmp`, file); // atomic replace
  }
  const clone = (g) => (g ? structuredClone(g) : null);

  return {
    kind: 'file',
    init: async () => {},
    get: async (id) => clone(db.groups[normId(id)]),
    async create(group) {
      db.groups[group.id] = clone(group);
      save();
    },
    async update(id, fn) {
      const current = db.groups[normId(id)];
      if (!current) return undefined;
      const group = clone(current); // work on a copy so a throwing fn changes nothing
      const result = await fn(group);
      db.groups[normId(id)] = group;
      save();
      return result;
    },
    close: async () => {},
  };
}

const store = process.env.DATABASE_URL
  ? postgresStore(process.env.DATABASE_URL)
  : fileStore(process.env.DATA_FILE || require('path').join(__dirname, '..', 'data', 'db.json'));

module.exports = store;
