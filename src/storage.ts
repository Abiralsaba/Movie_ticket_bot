import type {
  DetectedEvent,
  HealthMetrics,
  InlineButton,
  MonitorConfig,
  MonitoredMovieConfig,
  MovieSnapshot,
  OutboxRecord,
  SourceHealth,
} from "./types.ts";

const SCHEMA_VERSION = 1;

/**
 * Lightweight SQLite-backed persistence layer for the SentinelMonitor Durable Object.
 * Designed for minimal row writes to stay comfortably inside the Cloudflare Free Tier.
 */
export class SentinelStorage {
  private readonly sql: SqlStorage;

  constructor(sql: SqlStorage) {
    this.sql = sql;
  }

  initialize(defaults: {
    movieSlug: string;
    movieTitle: string;
    primaryIntervalSec: number;
    catalogueIntervalSec: number;
    failureAlertThreshold: number;
  }): void {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS schema_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS monitored_movies (
        slug TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        movie_id TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS movie_state (
        slug TEXT PRIMARY KEY,
        snapshot_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS source_health (
        source_name TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        consecutive_failures INTEGER NOT NULL DEFAULT 0,
        last_success_at TEXT,
        last_error_at TEXT,
        last_error_message TEXT,
        next_retry_at TEXT,
        alert_sent INTEGER NOT NULL DEFAULT 0,
        suspended INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS detected_events (
        fingerprint TEXT PRIMARY KEY,
        movie_slug TEXT NOT NULL,
        event_type TEXT NOT NULL,
        summary TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        detected_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_detected_events_slug_time
        ON detected_events (movie_slug, detected_at DESC);

      CREATE TABLE IF NOT EXISTS notification_outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        fingerprint TEXT NOT NULL UNIQUE,
        event_type TEXT NOT NULL,
        text TEXT NOT NULL,
        buttons_json TEXT,
        status TEXT NOT NULL DEFAULT 'PENDING',
        attempts INTEGER NOT NULL DEFAULT 0,
        next_attempt_at INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        created_at TEXT NOT NULL,
        sent_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_outbox_status_next
        ON notification_outbox (status, next_attempt_at);

      CREATE TABLE IF NOT EXISTS monitor_config (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        enabled INTEGER NOT NULL DEFAULT 0,
        initialized INTEGER NOT NULL DEFAULT 0,
        primary_interval_sec INTEGER NOT NULL,
        catalogue_interval_sec INTEGER NOT NULL,
        failure_alert_threshold INTEGER NOT NULL,
        last_catalogue_check_at INTEGER NOT NULL DEFAULT 0,
        last_manual_check_at INTEGER NOT NULL DEFAULT 0,
        last_venue_refresh_at INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS health_metrics (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        total_checks INTEGER NOT NULL DEFAULT 0,
        successful_checks INTEGER NOT NULL DEFAULT 0,
        failed_checks INTEGER NOT NULL DEFAULT 0,
        consecutive_failures INTEGER NOT NULL DEFAULT 0,
        avg_response_time_ms REAL NOT NULL DEFAULT 0,
        last_check_at TEXT,
        last_success_at TEXT,
        next_check_at TEXT,
        last_notification_status TEXT
      );

      CREATE TABLE IF NOT EXISTS venue_cache (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        venues_json TEXT NOT NULL,
        halls_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS subscribers (
        chat_id TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        added_at TEXT NOT NULL
      );
    `);

    const now = new Date().toISOString();
    this.sql.exec(
      `INSERT OR IGNORE INTO schema_meta (key, value) VALUES ('version', ?)`,
      String(SCHEMA_VERSION)
    );

    this.sql.exec(
      `INSERT OR IGNORE INTO monitored_movies (slug, title, movie_id, enabled, updated_at)
       VALUES (?, ?, NULL, 1, ?)`,
      defaults.movieSlug,
      defaults.movieTitle,
      now
    );

    this.sql.exec(
      `INSERT OR IGNORE INTO monitor_config (
         id, enabled, initialized, primary_interval_sec, catalogue_interval_sec,
         failure_alert_threshold, last_catalogue_check_at, last_manual_check_at, last_venue_refresh_at
       ) VALUES (1, 0, 0, ?, ?, ?, 0, 0, 0)`,
      defaults.primaryIntervalSec,
      defaults.catalogueIntervalSec,
      defaults.failureAlertThreshold
    );

    this.sql.exec(
      `INSERT OR IGNORE INTO health_metrics (
         id, total_checks, successful_checks, failed_checks, consecutive_failures, avg_response_time_ms
       ) VALUES (1, 0, 0, 0, 0, 0)`
    );

    // Safe forward migration for existing databases missing last_success_at
    const cols = this.sql
      .exec(`PRAGMA table_info(health_metrics)`)
      .toArray() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === "last_success_at")) {
      this.sql.exec(`ALTER TABLE health_metrics ADD COLUMN last_success_at TEXT`);
    }
  }

  getConfig(): MonitorConfig {
    const row = this.sql
      .exec(`SELECT * FROM monitor_config WHERE id = 1`)
      .one() as Record<string, number>;
    return {
      enabled: row.enabled === 1,
      initialized: row.initialized === 1,
      primaryIntervalSec: Number(row.primary_interval_sec),
      catalogueIntervalSec: Number(row.catalogue_interval_sec),
      failureAlertThreshold: Number(row.failure_alert_threshold),
      lastCatalogueCheckAt: Number(row.last_catalogue_check_at),
      lastManualCheckAt: Number(row.last_manual_check_at),
      lastVenueRefreshAt: Number(row.last_venue_refresh_at),
    };
  }

  saveConfig(cfg: MonitorConfig): void {
    this.sql.exec(
      `UPDATE monitor_config
       SET enabled = ?, initialized = ?, primary_interval_sec = ?, catalogue_interval_sec = ?,
           failure_alert_threshold = ?, last_catalogue_check_at = ?, last_manual_check_at = ?,
           last_venue_refresh_at = ?
       WHERE id = 1`,
      cfg.enabled ? 1 : 0,
      cfg.initialized ? 1 : 0,
      cfg.primaryIntervalSec,
      cfg.catalogueIntervalSec,
      cfg.failureAlertThreshold,
      cfg.lastCatalogueCheckAt,
      cfg.lastManualCheckAt,
      cfg.lastVenueRefreshAt
    );
  }

  getMonitoredMovies(): MonitoredMovieConfig[] {
    const rows = this.sql
      .exec(`SELECT slug, title, movie_id, enabled FROM monitored_movies ORDER BY slug ASC`)
      .toArray() as Array<{ slug: string; title: string; movie_id: string | null; enabled: number }>;
    return rows.map((r) => ({
      slug: r.slug,
      title: r.title,
      movieId: r.movie_id,
      enabled: r.enabled === 1,
    }));
  }

  updateMovieId(slug: string, movieId: string, title?: string): void {
    this.sql.exec(
      `UPDATE monitored_movies SET movie_id = ?, title = COALESCE(?, title), updated_at = ? WHERE slug = ?`,
      movieId,
      title ?? null,
      new Date().toISOString(),
      slug
    );
  }

  getMovieSnapshot(slug: string): MovieSnapshot | null {
    const rows = this.sql
      .exec(`SELECT snapshot_json FROM movie_state WHERE slug = ?`, slug)
      .toArray() as Array<{ snapshot_json: string }>;
    if (rows.length === 0) return null;
    try {
      return JSON.parse(rows[0]!.snapshot_json) as MovieSnapshot;
    } catch {
      return null;
    }
  }

  saveMovieSnapshot(snapshot: MovieSnapshot): void {
    this.sql.exec(
      `INSERT INTO movie_state (slug, snapshot_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(slug) DO UPDATE SET snapshot_json = excluded.snapshot_json, updated_at = excluded.updated_at`,
      snapshot.slug,
      JSON.stringify(snapshot),
      snapshot.lastSuccessfulCheckAt
    );
  }

  getSourceHealth(sourceName: string): SourceHealth {
    const rows = this.sql
      .exec(`SELECT * FROM source_health WHERE source_name = ?`, sourceName)
      .toArray() as Array<Record<string, string | number | null>>;
    if (rows.length === 0) {
      return {
        sourceName,
        status: "HEALTHY",
        consecutiveFailures: 0,
        lastSuccessAt: null,
        lastErrorAt: null,
        lastErrorMessage: null,
        nextRetryAt: null,
        alertSent: false,
        suspended: false,
      };
    }
    const r = rows[0]!;
    return {
      sourceName: String(r.source_name),
      status: String(r.status) as SourceHealth["status"],
      consecutiveFailures: Number(r.consecutive_failures ?? 0),
      lastSuccessAt: (r.last_success_at as string | null) ?? null,
      lastErrorAt: (r.last_error_at as string | null) ?? null,
      lastErrorMessage: (r.last_error_message as string | null) ?? null,
      nextRetryAt: (r.next_retry_at as string | null) ?? null,
      alertSent: Number(r.alert_sent ?? 0) === 1,
      suspended: Number(r.suspended ?? 0) === 1,
    };
  }

  getAllSourceHealth(): SourceHealth[] {
    const rows = this.sql
      .exec(`SELECT * FROM source_health ORDER BY source_name ASC`)
      .toArray() as Array<Record<string, string | number | null>>;
    return rows.map((r) => ({
      sourceName: String(r.source_name),
      status: String(r.status) as SourceHealth["status"],
      consecutiveFailures: Number(r.consecutive_failures ?? 0),
      lastSuccessAt: (r.last_success_at as string | null) ?? null,
      lastErrorAt: (r.last_error_at as string | null) ?? null,
      lastErrorMessage: (r.last_error_message as string | null) ?? null,
      nextRetryAt: (r.next_retry_at as string | null) ?? null,
      alertSent: Number(r.alert_sent ?? 0) === 1,
      suspended: Number(r.suspended ?? 0) === 1,
    }));
  }

  saveSourceHealth(health: SourceHealth): void {
    this.sql.exec(
      `INSERT INTO source_health (
         source_name, status, consecutive_failures, last_success_at, last_error_at,
         last_error_message, next_retry_at, alert_sent, suspended
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(source_name) DO UPDATE SET
         status = excluded.status,
         consecutive_failures = excluded.consecutive_failures,
         last_success_at = excluded.last_success_at,
         last_error_at = excluded.last_error_at,
         last_error_message = excluded.last_error_message,
         next_retry_at = excluded.next_retry_at,
         alert_sent = excluded.alert_sent,
         suspended = excluded.suspended`,
      health.sourceName,
      health.status,
      health.consecutiveFailures,
      health.lastSuccessAt,
      health.lastErrorAt,
      health.lastErrorMessage,
      health.nextRetryAt,
      health.alertSent ? 1 : 0,
      health.suspended ? 1 : 0
    );
  }

  /**
   * Atomically records a detected event and enqueues its Telegram notification if its
   * fingerprint has never been seen before. Returns true if newly enqueued, false if duplicate.
   */
  recordEventAndEnqueue(
    event: DetectedEvent,
    text: string,
    buttons: InlineButton[],
    nowMs: number = Date.now()
  ): boolean {
    const existing = this.sql
      .exec(`SELECT 1 FROM detected_events WHERE fingerprint = ?`, event.fingerprint)
      .toArray();
    if (existing.length > 0) return false;

    this.sql.exec(
      `INSERT INTO detected_events (fingerprint, movie_slug, event_type, summary, payload_json, detected_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      event.fingerprint,
      event.movieSlug,
      event.eventType,
      event.summary,
      JSON.stringify(event.payload),
      event.detectedAt
    );

    this.sql.exec(
      `INSERT OR IGNORE INTO notification_outbox (
         fingerprint, event_type, text, buttons_json, status, attempts, next_attempt_at, created_at
       ) VALUES (?, ?, ?, ?, 'PENDING', 0, ?, ?)`,
      event.fingerprint,
      event.eventType,
      text,
      buttons.length > 0 ? JSON.stringify(buttons) : null,
      nowMs,
      event.detectedAt
    );

    // Keep detected_events bounded to most recent 500 records
    this.sql.exec(
      `DELETE FROM detected_events WHERE fingerprint NOT IN (
         SELECT fingerprint FROM detected_events ORDER BY detected_at DESC LIMIT 500
       )`
    );

    return true;
  }

  getDueOutboxItems(nowMs: number = Date.now(), limit = 5): OutboxRecord[] {
    const rows = this.sql
      .exec(
        `SELECT * FROM notification_outbox
         WHERE status = 'PENDING' AND next_attempt_at <= ?
         ORDER BY id ASC LIMIT ?`,
        nowMs,
        limit
      )
      .toArray() as Array<Record<string, string | number | null>>;
    return rows.map((r) => ({
      id: Number(r.id),
      fingerprint: String(r.fingerprint),
      eventType: String(r.event_type) as OutboxRecord["eventType"],
      text: String(r.text),
      buttonsJson: (r.buttons_json as string | null) ?? null,
      status: String(r.status) as OutboxRecord["status"],
      attempts: Number(r.attempts),
      nextAttemptAt: Number(r.next_attempt_at),
      lastError: (r.last_error as string | null) ?? null,
      createdAt: String(r.created_at),
      sentAt: (r.sent_at as string | null) ?? null,
    }));
  }

  countPendingOutbox(): number {
    const row = this.sql
      .exec(`SELECT COUNT(*) AS cnt FROM notification_outbox WHERE status = 'PENDING'`)
      .one() as { cnt: number };
    return Number(row.cnt ?? 0);
  }

  markOutboxSent(id: number, sentAtIso: string): void {
    this.sql.exec(
      `UPDATE notification_outbox SET status = 'SENT', sent_at = ?, last_error = NULL WHERE id = ?`,
      sentAtIso,
      id
    );
    // Keep outbox bounded to most recent 200 completed entries
    this.sql.exec(
      `DELETE FROM notification_outbox
       WHERE status != 'PENDING' AND id NOT IN (
         SELECT id FROM notification_outbox WHERE status != 'PENDING' ORDER BY id DESC LIMIT 200
       )`
    );
  }

  markOutboxRetry(
    id: number,
    attempts: number,
    nextAttemptAt: number,
    error: string,
    terminalFailed: boolean
  ): void {
    this.sql.exec(
      `UPDATE notification_outbox
       SET status = ?, attempts = ?, next_attempt_at = ?, last_error = ?
       WHERE id = ?`,
      terminalFailed ? "FAILED" : "PENDING",
      attempts,
      nextAttemptAt,
      error.slice(0, 300),
      id
    );
  }

  getMetrics(): HealthMetrics {
    const r = this.sql
      .exec(`SELECT * FROM health_metrics WHERE id = 1`)
      .one() as Record<string, string | number | null>;
    return {
      totalChecks: Number(r.total_checks ?? 0),
      successfulChecks: Number(r.successful_checks ?? 0),
      failedChecks: Number(r.failed_checks ?? 0),
      consecutiveFailures: Number(r.consecutive_failures ?? 0),
      avgResponseTimeMs: Math.round(Number(r.avg_response_time_ms ?? 0)),
      lastCheckAt: (r.last_check_at as string | null) ?? null,
      lastSuccessAt: (r.last_success_at as string | null) ?? null,
      nextCheckAt: (r.next_check_at as string | null) ?? null,
      lastNotificationStatus: (r.last_notification_status as string | null) ?? null,
    };
  }

  saveMetrics(m: HealthMetrics): void {
    this.sql.exec(
      `UPDATE health_metrics
       SET total_checks = ?, successful_checks = ?, failed_checks = ?, consecutive_failures = ?,
           avg_response_time_ms = ?, last_check_at = ?, last_success_at = ?, next_check_at = ?,
           last_notification_status = ?
       WHERE id = 1`,
      m.totalChecks,
      m.successfulChecks,
      m.failedChecks,
      m.consecutiveFailures,
      m.avgResponseTimeMs,
      m.lastCheckAt,
      m.lastSuccessAt,
      m.nextCheckAt,
      m.lastNotificationStatus
    );
  }

  getVenueCache(): { venues: Map<string, string>; halls: Map<string, string>; updatedAt: number } {
    const rows = this.sql
      .exec(`SELECT venues_json, halls_json, updated_at FROM venue_cache WHERE id = 1`)
      .toArray() as Array<{ venues_json: string; halls_json: string; updated_at: number }>;
    if (rows.length === 0) {
      return { venues: new Map(), halls: new Map(), updatedAt: 0 };
    }
    try {
      const venuesObj = JSON.parse(rows[0]!.venues_json) as Record<string, string>;
      const hallsObj = JSON.parse(rows[0]!.halls_json) as Record<string, string>;
      return {
        venues: new Map(Object.entries(venuesObj)),
        halls: new Map(Object.entries(hallsObj)),
        updatedAt: Number(rows[0]!.updated_at ?? 0),
      };
    } catch {
      return { venues: new Map(), halls: new Map(), updatedAt: 0 };
    }
  }

  saveVenueCache(venues: Map<string, string>, halls: Map<string, string>, updatedAt: number): void {
    this.sql.exec(
      `INSERT INTO venue_cache (id, venues_json, halls_json, updated_at)
       VALUES (1, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         venues_json = excluded.venues_json,
         halls_json = excluded.halls_json,
         updated_at = excluded.updated_at`,
      JSON.stringify(Object.fromEntries(venues)),
      JSON.stringify(Object.fromEntries(halls)),
      updatedAt
    );
  }

  getEventCount(): number {
    const row = this.sql
      .exec(`SELECT COUNT(*) AS cnt FROM detected_events`)
      .one() as { cnt: number };
    return Number(row.cnt ?? 0);
  }

  getSubscribers(): Array<{ chatId: string; label: string; addedAt: string }> {
    const rows = this.sql
      .exec(`SELECT chat_id, label, added_at FROM subscribers ORDER BY added_at ASC`)
      .toArray() as Array<{ chat_id: string; label: string; added_at: string }>;
    return rows.map((r) => ({
      chatId: r.chat_id,
      label: r.label,
      addedAt: r.added_at,
    }));
  }

  addSubscriber(chatId: string, label: string, addedAt: string = new Date().toISOString()): void {
    this.sql.exec(
      `INSERT INTO subscribers (chat_id, label, added_at)
       VALUES (?, ?, ?)
       ON CONFLICT(chat_id) DO UPDATE SET label = excluded.label`,
      chatId,
      label.slice(0, 80),
      addedAt
    );
  }

  removeSubscriber(chatId: string): boolean {
    const existing = this.sql
      .exec(`SELECT 1 FROM subscribers WHERE chat_id = ?`, chatId)
      .toArray();
    if (existing.length === 0) return false;
    this.sql.exec(`DELETE FROM subscribers WHERE chat_id = ?`, chatId);
    return true;
  }
}
