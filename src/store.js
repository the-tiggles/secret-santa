// Tiny JSON-file store. Fine for a single-process app with modest traffic.
const fs = require('fs');
const path = require('path');

const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, '..', 'data', 'db.json');

let db = { groups: {} };

function load() {
  try {
    db = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    if (!db.groups) db.groups = {};
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    db = { groups: {} };
  }
}

function save() {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  const tmp = `${DATA_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DATA_FILE); // atomic replace, so a crash can't leave a half-written file
}

function getGroup(id) {
  return db.groups[String(id).toUpperCase()] || null;
}

function addGroup(group) {
  db.groups[group.id] = group;
  save();
}

load();

module.exports = { getGroup, addGroup, save };
