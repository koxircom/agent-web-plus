"use strict";
// Windows uses SQLite's native Win32 VFS for synchronous, transactional receipt
// publication. No directory-fsync emulation, shell helpers or relaxed fsync gate.
// This backend is only for new records. Legacy JSON is never migrated implicitly.
// eslint-disable-next-line @typescript-eslint/no-require-imports -- This server-only helper is CommonJS for lazy platform loading.
const { existsSync, lstatSync, openSync, writeFileSync, fsyncSync, closeSync, readFileSync } = require("node:fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports -- This server-only helper is CommonJS for lazy platform loading.
const { join, dirname, resolve } = require("node:path");
function regular(file) {
  const s=lstatSync(file);
  if (!s.isFile() || s.isSymbolicLink() || s.nlink !== 1) throw Error("Invalid prompt receipt database path");
}
function open(dir, write) {
  const file = join(dir, "receipts-v2.sqlite"), marker=join(dir,"receipts-v2.initialized");
  // In addition to the caller's private-root check, reject reparse aliases and
  // hard-linked database/sidecar files. No permission widening is attempted.
  for (let p=resolve(dir);;p=dirname(p)) {
    if (existsSync(p) && lstatSync(p).isSymbolicLink()) throw Error("Prompt receipt directory alias is unsupported");
    if (p===dirname(p)) break;
  }
  let fresh=false;
  if (!existsSync(file)) {
    if (existsSync(marker)) throw Error("Prompt receipt database disappeared or initialization was interrupted");
    if (!write) return null;
    const fd=openSync(marker,"wx",0o600);
    try { writeFileSync(fd,"sqlite-win32-v2\n"); fsyncSync(fd); } finally {closeSync(fd);}
    fresh=true;
  } else {
    regular(file);
    if (!existsSync(marker)) throw Error("Prompt receipt database initialization marker disappeared");
  }
  regular(marker);
  if (readFileSync(marker,"utf8") !== "sqlite-win32-v2\n") throw Error("Invalid prompt receipt initialization marker");
  for (const suffix of ["-journal","-wal","-shm"]) if(existsSync(file+suffix)) regular(file+suffix);
  let DatabaseSync;
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- Load SQLite only on Windows use, not Linux module import.
  try { ({DatabaseSync}=require("node:sqlite")); } catch { throw Error("Windows prompt persistence requires Node.js with node:sqlite support"); }
  if (typeof DatabaseSync !== "function") throw Error("Windows prompt persistence requires DatabaseSync support");
  const db = new DatabaseSync(file, { readOnly: !write });
  try {
    db.exec("PRAGMA busy_timeout=0; PRAGMA trusted_schema=OFF;");
    if (!fresh && db.prepare("PRAGMA user_version").get().user_version !== 2) throw Error("Unsupported prompt receipt database schema");
    if (write) {
      const mode = db.prepare("PRAGMA journal_mode=DELETE").get();
      if (mode.journal_mode !== "delete") throw Error("Prompt receipt journal mode is unsupported");
      db.exec("PRAGMA synchronous=EXTRA;");
      if (db.prepare("PRAGMA synchronous").get().synchronous !== 3) throw Error("Prompt receipt synchronization is unavailable");
      if (fresh) {
        db.exec("BEGIN IMMEDIATE; CREATE TABLE receipts (request_id TEXT PRIMARY KEY NOT NULL, record TEXT NOT NULL) WITHOUT ROWID; CREATE TABLE session_recovery (singleton INTEGER PRIMARY KEY CHECK(singleton=1), session_id TEXT NOT NULL, session_file TEXT NOT NULL, content TEXT NOT NULL); PRAGMA user_version=2; COMMIT;");
      }
    }
    if(db.prepare("PRAGMA user_version").get().user_version !== 2) throw Error("Unsupported prompt receipt database schema");
    // Missing schema/corrupt bytes are not an empty inbox.
    db.prepare("SELECT request_id, record FROM receipts LIMIT 0").all();
    db.prepare("SELECT session_id, session_file, content FROM session_recovery LIMIT 0").all();
    return db;
  } catch (error) { db.close(); throw error; }
}
function rows(dir) {
  const db = open(dir, false); if (!db) return [];
  try { return db.prepare("SELECT request_id, record FROM receipts").all().map(r => ({ requestId:r.request_id, record:JSON.parse(r.record) })); }
  finally { db.close(); }
}
function read(dir, id) {
  const db = open(dir, false); if (!db) return null;
  try { const r=db.prepare("SELECT record FROM receipts WHERE request_id=?").get(id); return r ? JSON.parse(r.record) : null; }
  finally { db.close(); }
}
function write(dir, id, record, initial) {
  const db=open(dir,true); let transaction=false;
  try {
    db.exec("BEGIN IMMEDIATE"); transaction=true;
    const prior=db.prepare("SELECT record FROM receipts WHERE request_id=?").get(id);
    if (initial && prior) { db.exec("ROLLBACK"); transaction=false; return false; }
    if (!initial && !prior) throw Error("Prompt receipt disappeared before update");
    if (prior && JSON.parse(prior.record).fingerprint !== record.fingerprint) throw Error("Prompt request ID already belongs to another submission");
    if (initial) db.prepare("INSERT INTO receipts(request_id,record) VALUES(?,?)").run(id,JSON.stringify(record));
    else db.prepare("UPDATE receipts SET record=? WHERE request_id=?").run(JSON.stringify(record),id);
    db.exec("COMMIT"); transaction=false;
    return true;
  } finally {
    if (transaction) { try { db.exec("ROLLBACK"); } catch {} }
    db.close();
  }
}
function backup(dir, sessionId, sessionFile, content) {
  const db=open(dir,true); let transaction=false;
  try {
    db.exec("BEGIN IMMEDIATE"); transaction=true;
    const old=db.prepare("SELECT session_id, session_file FROM session_recovery WHERE singleton=1").get();
    if(old && (old.session_id!==sessionId || old.session_file!==sessionFile)) throw Error("Session recovery identity conflict");
    db.prepare("INSERT INTO session_recovery(singleton,session_id,session_file,content) VALUES(1,?,?,?) ON CONFLICT(singleton) DO UPDATE SET content=excluded.content").run(sessionId,sessionFile,content);
    db.exec("COMMIT"); transaction=false;
  } finally { if(transaction){try{db.exec("ROLLBACK")}catch{}} db.close(); }
}
function recovery(dir) {
  const db=open(dir,false); if(!db)return null;
  try{return db.prepare("SELECT session_id,session_file,content FROM session_recovery WHERE singleton=1").get() || null}finally{db.close()}
}
module.exports={rows,read,write,backup,recovery};
