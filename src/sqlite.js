'use strict';
/**
 * Node.js'in yerleşik SQLite modülü (node:sqlite) için ince adaptör.
 * Derleme (Visual Studio / node-gyp) gerektirmez. Node.js 22.13+ gerekir.
 * better-sqlite3 ile aynı API'nin kullanılan kısmını sağlar:
 *   prepare().get/all/run/iterate, exec, pragma, transaction (iç içe -> SAVEPOINT)
 */
let DatabaseSync = null;
try { ({ DatabaseSync } = require('node:sqlite')); } catch { /* eski Node.js: better-sqlite3'e düşülür */ }

class Database {
  constructor(file) {
    this.db = new DatabaseSync(file);
    this.depth = 0;
    this.cache = new Map();
  }
  prepare(sql) {
    let st = this.cache.get(sql);
    if (!st) {
      const s = this.db.prepare(sql);
      st = {
        get: (...a) => { const r = s.get(...a); return r === undefined ? undefined : { ...r }; },
        all: (...a) => s.all(...a).map(r => ({ ...r })),
        iterate: (...a) => s.all(...a).map(r => ({ ...r }))[Symbol.iterator](),
        run: (...a) => { const r = s.run(...a); return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) }; },
      };
      this.cache.set(sql, st);
    }
    return st;
  }
  exec(sql) { this.db.exec(sql); return this; }
  pragma(p) { this.db.exec(`PRAGMA ${p}`); }
  close() { this.db.close(); }
  transaction(fn) {
    return (...args) => {
      const outer = this.depth === 0;
      const sp = `sp${this.depth}`;
      this.db.exec(outer ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${sp}`);
      this.depth++;
      try {
        const r = fn(...args);
        this.depth--;
        this.db.exec(outer ? 'COMMIT' : `RELEASE ${sp}`);
        return r;
      } catch (e) {
        this.depth--;
        try { this.db.exec(outer ? 'ROLLBACK' : `ROLLBACK TO ${sp}; RELEASE ${sp}`); } catch { /* yoksay */ }
        throw e;
      }
    };
  }
}

// Node.js 22.13'ten eski sürümlerde (ör. hosting panelinde Node 18/20) yerleşik modül yoktur;
// bu durumda opsiyonel bağımlılık better-sqlite3 kullanılır (Linux sunucularda hazır derlenmiş gelir).
function load() {
  if (DatabaseSync) return Database;
  try { return require('better-sqlite3'); } catch {
    throw new Error(`SQLite sürücüsü bulunamadı. Node.js ${process.version} kullanılıyor; Node.js 22.13 veya üzerini seçin ya da "npm install better-sqlite3" çalıştırın.`);
  }
}

module.exports = load();
