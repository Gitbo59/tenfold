import { DurableObject } from "cloudflare:workers";
import type { TopTen } from "./ai";
import { normalize } from "./match";
import type { Env } from "./types";
import { num } from "./util";

const CACHE_MAX_ROWS = 1500;
const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const REPORTS_MAX_ROWS = 1000;
const REPORTS_PER_IP_PER_DAY = 20;
const TOPIC_SUGGESTIONS_MAX_ROWS = 500;

export interface ReportInput {
  listKey: string;
  topic: string;
  difficulty: string | null;
  kind: "wrong" | "rank" | "alias";
  rank: number;
  answer: string;
  ip: string;
}

/**
 * One global instance for:
 *  - AI request usage telemetry
 *  - a cap on rooms created per connection per hour
 *  - a cache of generated lists (cache hits cost nothing)
 *  - the log of player reports
 * Only hashed connection ids are stored, never raw IP addresses.
 */
export class Quota extends DurableObject<Env> {
  private sweptDay = "";

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const sql = ctx.storage.sql;
    sql.exec("CREATE TABLE IF NOT EXISTS counters (key TEXT PRIMARY KEY, bucket TEXT NOT NULL, n INTEGER NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS cache (key TEXT PRIMARY KEY, payload TEXT NOT NULL, created INTEGER NOT NULL, plays INTEGER NOT NULL DEFAULT 0)");
    sql.exec(
      "CREATE TABLE IF NOT EXISTS reports (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, list_key TEXT NOT NULL, topic TEXT, difficulty TEXT, kind TEXT NOT NULL, rank INTEGER, answer TEXT, ip TEXT)",
    );
    sql.exec("CREATE TABLE IF NOT EXISTS topic_suggestions (key TEXT PRIMARY KEY, title TEXT NOT NULL, created INTEGER NOT NULL)");
  }

  // ---------------------------------------------------------------- counters

  private day(): string {
    return new Date().toISOString().slice(0, 10);
  }

  private hour(): string {
    return new Date().toISOString().slice(0, 13);
  }

  private get(key: string): number {
    const rows = this.ctx.storage.sql.exec("SELECT n FROM counters WHERE key = ?", key).toArray();
    return rows.length ? Number(rows[0].n) : 0;
  }

  private add(key: string, bucket: string, by: number): void {
    this.ctx.storage.sql.exec(
      "INSERT INTO counters (key, bucket, n) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET n = MAX(0, n + ?)",
      key,
      bucket,
      Math.max(0, by),
      by,
    );
  }

  /** Drop counters from earlier days (at most once per day). */
  private sweep(day: string): void {
    if (this.sweptDay === day) return;
    this.sweptDay = day;
    this.ctx.storage.sql.exec("DELETE FROM counters WHERE substr(bucket, 1, 10) < ?", day);
  }

  private caps() {
    return {
      roomsPerHour: Math.max(1, Math.floor(num(this.env.IP_ROOMS_PER_HOUR, 10))),
    };
  }

  // --------------------------------------------------------------- AI request usage

  async reserveGeneration(): Promise<void> {
    const day = this.day();
    this.sweep(day);
    this.add(`gen:${day}`, day, 1);
  }

  async refundGeneration(): Promise<void> {
    const day = this.day();
    this.add(`gen:${day}`, day, -1);
  }

  async reserveSystem(): Promise<void> {
    await this.reserveGeneration();
  }

  async refundSystem(): Promise<void> {
    await this.refundGeneration();
  }

  async allowRoomCreate(ip: string): Promise<boolean> {
    const { roomsPerHour } = this.caps();
    const hour = this.hour();
    const key = `room:${ip}:${hour}`;
    if (this.get(key) >= roomsPerHour) return false;
    this.add(key, hour, 1);
    return true;
  }

  // ---------------------------------------------------------------- list cache

  async cacheGet(key: string): Promise<TopTen | null> {
    const sql = this.ctx.storage.sql;
    const rows = sql.exec("SELECT payload, created FROM cache WHERE key = ?", key).toArray();
    if (!rows.length) return null;
    if (Number(rows[0].created) < Date.now() - CACHE_TTL_MS) {
      sql.exec("DELETE FROM cache WHERE key = ?", key);
      return null;
    }
    sql.exec("UPDATE cache SET plays = plays + 1 WHERE key = ?", key);
    try {
      return JSON.parse(String(rows[0].payload)) as TopTen;
    } catch {
      sql.exec("DELETE FROM cache WHERE key = ?", key);
      return null;
    }
  }

  async cachePut(key: string, list: TopTen): Promise<void> {
    const sql = this.ctx.storage.sql;
    sql.exec("INSERT OR REPLACE INTO cache (key, payload, created, plays) VALUES (?, ?, ?, 0)", key, JSON.stringify(list), Date.now());
    const count = Number(sql.exec("SELECT COUNT(*) AS n FROM cache").one().n);
    if (count > CACHE_MAX_ROWS) {
      sql.exec("DELETE FROM cache WHERE key IN (SELECT key FROM cache ORDER BY plays ASC, created ASC LIMIT ?)", count - CACHE_MAX_ROWS);
    }
  }

  async recordTopicSuggestion(rawTitle: string): Promise<void> {
    const title = rawTitle.replace(/[\u0000-\u001f<>]/g, "").replace(/\s+/g, " ").trim().slice(0, 120);
    const key = normalize(title);
    if (key.length < 3) return;
    const sql = this.ctx.storage.sql;
    sql.exec(
      "INSERT INTO topic_suggestions (key, title, created) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET title = excluded.title, created = excluded.created",
      key,
      title,
      Date.now(),
    );
    sql.exec(
      "DELETE FROM topic_suggestions WHERE key IN (SELECT key FROM topic_suggestions ORDER BY created DESC LIMIT -1 OFFSET ?)",
      TOPIC_SUGGESTIONS_MAX_ROWS,
    );
  }

  async topicSuggestions(limit = TOPIC_SUGGESTIONS_MAX_ROWS): Promise<string[]> {
    return this.ctx.storage.sql
      .exec("SELECT title FROM topic_suggestions ORDER BY created DESC LIMIT ?", Math.max(1, Math.min(TOPIC_SUGGESTIONS_MAX_ROWS, limit)))
      .toArray()
      .map((row) => String(row.title));
  }

  // ---------------------------------------------------------------- reports

  async report(r: ReportInput): Promise<{ ok: boolean; evicted: boolean }> {
    const sql = this.ctx.storage.sql;
    const day = this.day();
    if (this.get(`rep:${r.ip}:${day}`) >= REPORTS_PER_IP_PER_DAY) return { ok: false, evicted: false };
    this.add(`rep:${r.ip}:${day}`, day, 1);

    sql.exec(
      "INSERT INTO reports (ts, list_key, topic, difficulty, kind, rank, answer, ip) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      Date.now(),
      r.listKey,
      r.topic.slice(0, 160),
      r.difficulty,
      r.kind,
      r.rank,
      r.answer.slice(0, 120),
      r.ip,
    );
    sql.exec("DELETE FROM reports WHERE id <= (SELECT MAX(id) FROM reports) - ?", REPORTS_MAX_ROWS);

    // Enough independent reporters retire the cached copy so nobody is served it again.
    let evicted = false;
    if (r.kind !== "alias") {
      const need = Math.max(1, Math.floor(num(this.env.REPORT_EVICT_AFTER, 2)));
      const n = Number(
        sql.exec("SELECT COUNT(DISTINCT ip) AS n FROM reports WHERE list_key = ? AND kind != 'alias'", r.listKey).one().n,
      );
      if (n >= need && sql.exec("SELECT 1 FROM cache WHERE key = ?", r.listKey).toArray().length) {
        sql.exec("DELETE FROM cache WHERE key = ?", r.listKey);
        evicted = true;
      }
    }
    return { ok: true, evicted };
  }

  // ---------------------------------------------------------------- admin

  async stats() {
    const sql = this.ctx.storage.sql;
    const { roomsPerHour } = this.caps();
    return {
      day: this.day(),
      aiRequestsToday: this.get(`gen:${this.day()}`),
      roomsPerIpPerHour: roomsPerHour,
      cachedLists: Number(sql.exec("SELECT COUNT(*) AS n FROM cache").one().n),
      storedReports: Number(sql.exec("SELECT COUNT(*) AS n FROM reports").one().n),
    };
  }

  async listReports(limit = 100) {
    const sql = this.ctx.storage.sql;
    const rows = sql
      .exec("SELECT ts, list_key, topic, difficulty, kind, rank, answer FROM reports ORDER BY id DESC LIMIT ?", Math.min(500, limit))
      .toArray();
    return rows.map((r) => ({
      time: new Date(Number(r.ts)).toISOString(),
      list: r.list_key,
      topic: r.topic,
      difficulty: r.difficulty,
      kind: r.kind,
      rank: r.rank,
      answer: r.answer,
    }));
  }
}
