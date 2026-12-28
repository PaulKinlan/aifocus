// Minimal D1 stand-in over node:sqlite, enough for the reader functions:
// prepare().bind().first()/all()/run() and db.batch().
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

class Statement {
  constructor(db, sql, params = []) {
    this.db = db;
    this.sql = sql;
    this.params = params;
  }
  bind(...params) {
    return new Statement(this.db, this.sql, params);
  }
  async first() {
    return this.db.prepare(this.sql).get(...this.params) ?? null;
  }
  async all() {
    return this.allSync();
  }
  allSync() {
    return { results: this.db.prepare(this.sql).all(...this.params), success: true };
  }
  async run() {
    return this.runSync();
  }
  runSync() {
    const info = this.db.prepare(this.sql).run(...this.params);
    return { success: true, meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) } };
  }
  exec() {
    return /^\s*select/i.test(this.sql) ? this.allSync() : this.runSync();
  }
}

// `migrations` is one migration file path or a list of them, applied in order.
export function createD1(migrations) {
  const db = new DatabaseSync(":memory:");
  for (const path of [migrations].flat().filter(Boolean)) db.exec(readFileSync(path, "utf8"));
  return {
    raw: db,
    prepare(sql) {
      return new Statement(db, sql);
    },
    // Runs without yielding, as D1 does: no other statement lands inside it.
    async batch(statements) {
      db.exec("BEGIN");
      try {
        const out = [];
        for (const s of statements) out.push(s.exec());
        db.exec("COMMIT");
        return out;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
  };
}
