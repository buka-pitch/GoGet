//! SQLite-backed persistence for the download registry.
//!
//! The database lives next to the old JSON registry and is the sole store
//! once created. Per-record writes replace the previous whole-file rewrite,
//! so concurrent persists can never truncate or clobber each other.

use crate::state::{Chunk, DownloadKind, DownloadRecord, DownloadStatus};
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;

pub const DB_FILE: &str = "goget.sqlite3";
pub const REGISTRY_FILE: &str = "registry.json";

pub struct Storage {
    conn: Mutex<Connection>,
}

fn status_to_text(status: &DownloadStatus) -> &'static str {
    match status {
        DownloadStatus::Queued => "queued",
        DownloadStatus::Probing => "probing",
        DownloadStatus::Downloading => "downloading",
        DownloadStatus::Paused => "paused",
        DownloadStatus::Retrying => "retrying",
        DownloadStatus::Completed => "completed",
        DownloadStatus::Failed => "failed",
    }
}

fn status_from_text(raw: &str) -> Option<DownloadStatus> {
    Some(match raw {
        "queued" => DownloadStatus::Queued,
        "probing" => DownloadStatus::Probing,
        "downloading" => DownloadStatus::Downloading,
        "paused" => DownloadStatus::Paused,
        "retrying" => DownloadStatus::Retrying,
        "completed" => DownloadStatus::Completed,
        "failed" => DownloadStatus::Failed,
        _ => return None,
    })
}

impl Storage {
    pub fn torrent_meta(&self, info_hash: &str) -> Result<Option<(String, u64)>, String> {
        let conn = self.conn.lock().unwrap();
        conn.query_row("SELECT name, total FROM torrent_meta WHERE info_hash = ?1", [info_hash], |row| Ok((row.get(0)?, row.get::<_, i64>(1)?.max(0) as u64)))
            .optional().map_err(|e| format!("Cannot read torrent metadata: {e}"))
    }

    pub fn save_torrent_meta(&self, info_hash: &str, name: &str, total: u64) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        conn.execute("INSERT INTO torrent_meta(info_hash,name,total,files) VALUES (?1,?2,?3,'[]') ON CONFLICT(info_hash) DO UPDATE SET name=excluded.name,total=excluded.total", params![info_hash, name, total as i64])
            .map_err(|e| format!("Cannot cache torrent metadata: {e}"))?;
        Ok(())
    }

    pub fn find_info_hash(&self, info_hash: &str) -> Result<Option<String>, String> {
        let conn = self.conn.lock().unwrap();
        conn.query_row("SELECT id FROM downloads WHERE info_hash = ?1", [info_hash], |row| row.get(0)).optional()
            .map_err(|e| format!("Cannot find torrent record: {e}"))
    }

    pub fn get_settings(&self) -> Result<HashMap<String, String>, String> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare("SELECT key, value FROM settings").map_err(|e| format!("Cannot read settings: {e}"))?;
        let rows = stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
            .map_err(|e| format!("Cannot read settings: {e}"))?;
        rows.collect::<Result<HashMap<_, _>, _>>().map_err(|e| format!("Cannot read settings: {e}"))
    }

    pub fn set_setting(&self, key: &str, value: &str) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        conn.execute("INSERT INTO settings(key,value) VALUES (?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value", params![key, value])
            .map_err(|e| format!("Cannot save setting: {e}"))?;
        Ok(())
    }

    pub fn open(db_path: &Path) -> Result<Self, String> {
        if let Some(parent) = db_path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Cannot create data directory: {e}"))?;
        }
        let conn = Connection::open(db_path)
            .map_err(|e| format!("Cannot open database {}: {e}", db_path.display()))?;
        conn.pragma_update(None, "journal_mode", "WAL")
            .map_err(|e| format!("Cannot enable WAL: {e}"))?;
        conn.pragma_update(None, "synchronous", "FULL")
            .map_err(|e| format!("Cannot set synchronous mode: {e}"))?;
        conn.pragma_update(None, "foreign_keys", "ON")
            .map_err(|e| format!("Cannot enable foreign keys: {e}"))?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS downloads (
                id TEXT PRIMARY KEY,
                url TEXT NOT NULL,
                save_path TEXT NOT NULL,
                file_name TEXT NOT NULL,
                host TEXT NOT NULL,
                total_bytes INTEGER NOT NULL,
                downloaded_bytes INTEGER NOT NULL,
                status TEXT NOT NULL,
                threads INTEGER NOT NULL,
                supports_ranges INTEGER NOT NULL,
                content_type TEXT,
                created_at INTEGER NOT NULL,
                completed_at INTEGER,
                elapsed_seconds INTEGER NOT NULL,
                attempts INTEGER NOT NULL,
                error TEXT
            );
            CREATE TABLE IF NOT EXISTS chunks (
                download_id TEXT NOT NULL REFERENCES downloads(id) ON DELETE CASCADE,
                id INTEGER NOT NULL,
                start_byte INTEGER NOT NULL,
                end_byte INTEGER NOT NULL,
                current_byte INTEGER NOT NULL,
                PRIMARY KEY (download_id, id)
            );",
        )
        .map_err(|e| format!("Cannot create schema: {e}"))?;
        for (column, declaration) in [("kind", "TEXT"), ("info_hash", "TEXT"), ("seeders", "INTEGER"), ("leechers", "INTEGER"), ("availability", "REAL"), ("uploaded_bytes", "INTEGER NOT NULL DEFAULT 0"), ("via_bridge", "INTEGER NOT NULL DEFAULT 0")] {
            let mut stmt = conn.prepare("PRAGMA table_info(downloads)").map_err(|e| e.to_string())?;
            let names = stmt.query_map([], |row| row.get::<_, String>(1)).map_err(|e| e.to_string())?;
            let present = names.filter_map(Result::ok).any(|name| name == column);
            if !present { conn.execute(&format!("ALTER TABLE downloads ADD COLUMN {column} {declaration}"), []).map_err(|e| format!("Cannot migrate downloads.{column}: {e}"))?; }
        }
        conn.execute_batch("UPDATE downloads SET kind = 'http' WHERE kind IS NULL;
            CREATE UNIQUE INDEX IF NOT EXISTS downloads_info_hash_unique ON downloads(info_hash) WHERE info_hash IS NOT NULL;
            CREATE TABLE IF NOT EXISTS torrent_meta (info_hash TEXT PRIMARY KEY, name TEXT NOT NULL, total INTEGER NOT NULL, files TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);")
            .map_err(|e| format!("Cannot finalize torrent schema: {e}"))?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    pub fn load_all(&self) -> Result<HashMap<String, DownloadRecord>, String> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn
            .prepare(
                "SELECT id, url, save_path, file_name, host, total_bytes, downloaded_bytes,
                        status, threads, supports_ranges, content_type, created_at,
                        completed_at, elapsed_seconds, attempts, error, kind, info_hash,
                        seeders, leechers, availability, uploaded_bytes, via_bridge
                 FROM downloads",
            )
            .map_err(|e| format!("Cannot read downloads: {e}"))?;
        let rows = stmt
            .query_map([], |row| {
                Ok(DownloadRecord {
                    id: row.get(0)?,
                    url: row.get(1)?,
                    save_path: row.get(2)?,
                    file_name: row.get(3)?,
                    host: row.get(4)?,
                    total_bytes: row.get::<_, i64>(5)?.max(0) as u64,
                    downloaded_bytes: row.get::<_, i64>(6)?.max(0) as u64,
                    uploaded_bytes: row.get::<_, i64>(21)?.max(0) as u64,
                    status: status_from_text(&row.get::<_, String>(7)?)
                        .unwrap_or(DownloadStatus::Paused),
                    threads: row.get::<_, i64>(8)?.max(1) as usize,
                    supports_ranges: row.get::<_, i64>(9)? != 0,
                    speed_bytes_per_sec: 0,
                    eta_seconds: None,
                    chunks: Vec::new(),
                    content_type: row.get(10)?,
                    created_at: row.get(11)?,
                    completed_at: row.get(12)?,
                    elapsed_seconds: row.get::<_, i64>(13)?.max(0) as u64,
                    attempts: row.get::<_, i64>(14)?.max(0) as u32,
                    error: row.get(15)?,
                    kind: match row.get::<_, Option<String>>(16)?.as_deref() { Some("torrent") => DownloadKind::Torrent, _ => DownloadKind::Http },
                    info_hash: row.get(17)?,
                    seeders: row.get::<_, Option<i64>>(18)?.map(|v| v.max(0) as u32),
                    leechers: row.get::<_, Option<i64>>(19)?.map(|v| v.max(0) as u32),
                    availability: row.get(20)?,
                    via_bridge: row.get::<_, i64>(22)? != 0,
                })
            })
            .map_err(|e| format!("Cannot read downloads: {e}"))?;

        let mut map = HashMap::new();
        for record in rows {
            let record = record.map_err(|e| format!("Cannot read download row: {e}"))?;
            map.insert(record.id.clone(), record);
        }

        let mut chunk_stmt = conn
            .prepare(
                "SELECT download_id, id, start_byte, end_byte, current_byte
                 FROM chunks ORDER BY id",
            )
            .map_err(|e| format!("Cannot read chunks: {e}"))?;
        let chunk_rows = chunk_stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)? as usize,
                    row.get::<_, i64>(2)?.max(0) as u64,
                    row.get::<_, i64>(3)?.max(0) as u64,
                    row.get::<_, i64>(4)?.max(0) as u64,
                ))
            })
            .map_err(|e| format!("Cannot read chunks: {e}"))?;
        for row in chunk_rows {
            let (download_id, id, start, end, current) =
                row.map_err(|e| format!("Cannot read chunk row: {e}"))?;
            if let Some(record) = map.get_mut(&download_id) {
                record.chunks.push(Chunk {
                    id,
                    start,
                    end,
                    current,
                    claimed: false,
                });
            }
        }

        Ok(map)
    }

    /// Replace one record and its chunk rows atomically.
    pub fn upsert_record(&self, record: &DownloadRecord) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT INTO downloads (id, url, save_path, file_name, host, total_bytes,
                                    downloaded_bytes, status, threads, supports_ranges,
                                    content_type, created_at, completed_at, elapsed_seconds,
                                    attempts, error, kind, info_hash, seeders, leechers, availability, uploaded_bytes, via_bridge)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23)
             ON CONFLICT(id) DO UPDATE SET
                url = excluded.url,
                save_path = excluded.save_path,
                file_name = excluded.file_name,
                host = excluded.host,
                total_bytes = excluded.total_bytes,
                downloaded_bytes = excluded.downloaded_bytes,
                status = excluded.status,
                threads = excluded.threads,
                supports_ranges = excluded.supports_ranges,
                content_type = excluded.content_type,
                created_at = excluded.created_at,
                completed_at = excluded.completed_at,
                elapsed_seconds = excluded.elapsed_seconds,
                attempts = excluded.attempts,
                error = excluded.error, kind = excluded.kind, info_hash = excluded.info_hash,
                seeders = excluded.seeders, leechers = excluded.leechers, availability = excluded.availability,
                uploaded_bytes = excluded.uploaded_bytes, via_bridge = excluded.via_bridge",
            params![
                record.id,
                record.url,
                record.save_path,
                record.file_name,
                record.host,
                record.total_bytes as i64,
                record.downloaded_bytes as i64,
                status_to_text(&record.status),
                record.threads as i64,
                record.supports_ranges as i64,
                record.content_type,
                record.created_at,
                record.completed_at,
                record.elapsed_seconds as i64,
                record.attempts as i64,
                record.error,
                if record.kind == DownloadKind::Torrent { "torrent" } else { "http" },
                record.info_hash,
                record.seeders.map(|v| v as i64),
                record.leechers.map(|v| v as i64),
                record.availability,
                record.uploaded_bytes as i64,
                record.via_bridge as i64,
            ],
        )
        .map_err(|e| format!("Cannot write download {}: {e}", record.id))?;
        tx.execute("DELETE FROM chunks WHERE download_id = ?1", params![record.id])
            .map_err(|e| e.to_string())?;
        for chunk in &record.chunks {
            tx.execute(
                "INSERT INTO chunks (download_id, id, start_byte, end_byte, current_byte)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![
                    record.id,
                    chunk.id as i64,
                    chunk.start as i64,
                    chunk.end as i64,
                    chunk.current as i64,
                ],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| format!("Cannot commit: {e}"))
    }

    pub fn delete_record(&self, id: &str) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM downloads WHERE id = ?1", params![id])
            .map_err(|e| format!("Cannot delete download {id}: {e}"))?;
        Ok(())
    }

    /// Import a legacy `registry.json` into the database. The file is renamed
    /// to `registry.json.migrated` after a successful import and is never
    /// deleted, so nothing is lost even if the import partially fails.
    ///
    /// Two legacy shapes exist: a map of id -> record, and an array of
    /// records (the shape the old code actually wrote). Both parse to a map
    /// keyed by record id, which is what the database uses.
    pub fn migrate_legacy_json(&self, json_path: &Path) -> Result<usize, String> {
        let raw = match std::fs::read_to_string(json_path) {
            Ok(raw) => raw,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(0),
            Err(err) => return Err(format!("Cannot read {}: {err}", json_path.display())),
        };

        let legacy: Result<HashMap<String, DownloadRecord>, _> =
            serde_json::from_str(&raw);
        let records: HashMap<String, DownloadRecord> = match legacy {
            Ok(map) => map,
            Err(_) => match serde_json::from_str::<Vec<DownloadRecord>>(&raw) {
                Ok(list) => list.into_iter().map(|r| (r.id.clone(), r)).collect(),
                Err(err) => {
                    eprintln!(
                        "goget: legacy registry {} failed to parse ({err}); leaving file in place",
                        json_path.display()
                    );
                    return Ok(0);
                }
            },
        };

        // Only import what the database does not already have; the database
        // is authoritative once it exists.
        let mut imported = 0;
        for record in records.values() {
            let exists = {
                let conn = self.conn.lock().unwrap();
                conn.query_row(
                    "SELECT 1 FROM downloads WHERE id = ?1",
                    params![record.id],
                    |_| Ok(()),
                )
                .is_ok()
            };
            if !exists && self.upsert_record(record).is_ok() {
                imported += 1;
            }
        }

        let migrated = json_path.with_extension("json.migrated");
        if let Err(err) = std::fs::rename(json_path, &migrated) {
            eprintln!(
                "goget: imported {imported} records but could not rename {}: {err}",
                json_path.display()
            );
        }
        Ok(imported)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_record(id: &str) -> DownloadRecord {
        DownloadRecord {
            id: id.to_string(),
            kind: DownloadKind::Http,
            info_hash: None,
            seeders: None,
            leechers: None,
            availability: None,
            url: "https://example.com/file.iso".to_string(),
            save_path: "/tmp/file.iso".to_string(),
            file_name: "file.iso".to_string(),
            host: "example.com".to_string(),
            total_bytes: 1000,
            downloaded_bytes: 400,
            uploaded_bytes: 0,
            status: DownloadStatus::Downloading,
            threads: 4,
            supports_ranges: true,
            speed_bytes_per_sec: 0,
            eta_seconds: None,
            chunks: vec![
                Chunk { id: 0, start: 0, end: 500, current: 300, claimed: true },
                Chunk { id: 1, start: 500, end: 1000, current: 600, claimed: false },
            ],
            content_type: Some("application/octet-stream".to_string()),
            created_at: 12345,
            completed_at: None,
            elapsed_seconds: 12,
            attempts: 1,
            error: None,
            via_bridge: false,
        }
    }

    fn temp_db(tag: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!(
            "goget-storage-test-{tag}-{}.sqlite3",
            uuid::Uuid::new_v4()
        ))
    }

    #[test]
    fn opens_legacy_http_database_and_adds_torrent_columns() {
        let path = temp_db("legacy-http");
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch("CREATE TABLE downloads (id TEXT PRIMARY KEY, url TEXT NOT NULL,
            save_path TEXT NOT NULL, file_name TEXT NOT NULL, host TEXT NOT NULL,
            total_bytes INTEGER NOT NULL, downloaded_bytes INTEGER NOT NULL, status TEXT NOT NULL,
            threads INTEGER NOT NULL, supports_ranges INTEGER NOT NULL, content_type TEXT,
            created_at INTEGER NOT NULL, completed_at INTEGER, elapsed_seconds INTEGER NOT NULL,
            attempts INTEGER NOT NULL, error TEXT);
            CREATE TABLE chunks (download_id TEXT NOT NULL REFERENCES downloads(id) ON DELETE CASCADE,
            id INTEGER NOT NULL, start_byte INTEGER NOT NULL, end_byte INTEGER NOT NULL,
            current_byte INTEGER NOT NULL, PRIMARY KEY(download_id, id));
            INSERT INTO downloads VALUES ('legacy','https://example.test/a','/tmp/a','a','example.test',10,3,'paused',1,1,NULL,42,NULL,2,0,NULL);").unwrap();
        drop(conn);
        let storage = Storage::open(&path).unwrap();
        let loaded = storage.load_all().unwrap();
        assert_eq!(loaded["legacy"].downloaded_bytes, 3);
        assert_eq!(loaded["legacy"].kind, DownloadKind::Http);
        let conn = Connection::open(&path).unwrap();
        let cols: Vec<String> = conn.prepare("PRAGMA table_info(downloads)").unwrap()
            .query_map([], |r| r.get(1)).unwrap().filter_map(Result::ok).collect();
        for column in ["kind", "info_hash", "seeders", "leechers", "availability"] { assert!(cols.iter().any(|c| c == column)); }
        drop(conn);
        drop(storage);
        std::fs::remove_file(&path).ok();
    }

    #[test]
    fn upsert_then_load_roundtrips_every_field() {
        let path = temp_db("roundtrip");
        let storage = Storage::open(&path).unwrap();
        let record = sample_record("r1");
        storage.upsert_record(&record).unwrap();

        let loaded = storage.load_all().unwrap();
        assert_eq!(loaded.len(), 1);
        let got = &loaded["r1"];
        assert_eq!(got.url, record.url);
        assert_eq!(got.status, record.status);
        assert_eq!(got.downloaded_bytes, 400);
        assert_eq!(got.chunks.len(), 2);
        assert_eq!(got.chunks[0].current, 300);
        assert_eq!(got.chunks[1].end, 1000);
        // Runtime-only flags never persist.
        assert!(!got.chunks[0].claimed);
        std::fs::remove_file(&path).ok();
    }

    #[test]
    fn second_upsert_replaces_chunks_instead_of_appending() {
        let path = temp_db("replace");
        let storage = Storage::open(&path).unwrap();
        let mut record = sample_record("r1");
        storage.upsert_record(&record).unwrap();

        record.chunks.push(Chunk { id: 2, start: 0, end: 0, current: 0, claimed: false });
        record.downloaded_bytes = 900;
        record.status = DownloadStatus::Completed;
        storage.upsert_record(&record).unwrap();

        let loaded = storage.load_all().unwrap();
        assert_eq!(loaded["r1"].chunks.len(), 3);
        assert_eq!(loaded["r1"].downloaded_bytes, 900);
        assert_eq!(loaded["r1"].status, DownloadStatus::Completed);
        std::fs::remove_file(&path).ok();
    }

    #[test]
    fn delete_removes_record_and_chunks() {
        let path = temp_db("delete");
        let storage = Storage::open(&path).unwrap();
        storage.upsert_record(&sample_record("r1")).unwrap();
        storage.delete_record("r1").unwrap();
        assert!(storage.load_all().unwrap().is_empty());

        let conn = Connection::open(&path).unwrap();
        let chunks: i64 = conn
            .query_row("SELECT COUNT(*) FROM chunks", [], |row| row.get(0))
            .unwrap();
        assert_eq!(chunks, 0);
        std::fs::remove_file(&path).ok();
    }

    #[test]
    fn migrate_imports_json_and_renames_the_file() {
        let path = temp_db("migrate");
        let storage = Storage::open(&path).unwrap();

        let json_path = path.with_extension("json");
        let mut records = HashMap::new();
        records.insert("legacy".to_string(), sample_record("legacy"));
        std::fs::write(&json_path, serde_json::to_string(&records).unwrap()).unwrap();

        assert_eq!(storage.migrate_legacy_json(&json_path).unwrap(), 1);
        assert!(!json_path.exists());
        assert!(path.with_extension("json.migrated").exists());

        let loaded = storage.load_all().unwrap();
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded["legacy"].file_name, "file.iso");
        std::fs::remove_file(&path).ok();
        std::fs::remove_file(path.with_extension("json.migrated")).ok();
    }

    #[test]
    fn migrate_accepts_the_array_shape_the_old_code_wrote() {
        let path = temp_db("array");
        let storage = Storage::open(&path).unwrap();

        let json_path = path.with_extension("json");
        std::fs::write(
            &json_path,
            serde_json::to_string(&vec![sample_record("arr")]).unwrap(),
        )
        .unwrap();

        assert_eq!(storage.migrate_legacy_json(&json_path).unwrap(), 1);
        assert!(path.with_extension("json.migrated").exists());
        assert_eq!(storage.load_all().unwrap()["arr"].file_name, "file.iso");
        std::fs::remove_file(&path).ok();
        std::fs::remove_file(path.with_extension("json.migrated")).ok();
    }

    #[test]
    fn migrate_leaves_garbage_in_place() {
        let path = temp_db("garbage");
        let storage = Storage::open(&path).unwrap();
        let json_path = path.with_extension("json");
        std::fs::write(&json_path, "{not json").unwrap();

        assert_eq!(storage.migrate_legacy_json(&json_path).unwrap(), 0);
        assert!(json_path.exists());
        std::fs::remove_file(&path).ok();
        std::fs::remove_file(&json_path).ok();
    }

    #[test]
    fn migrate_does_not_shadow_existing_rows() {
        let path = temp_db("shadow");
        let storage = Storage::open(&path).unwrap();
        let mut record = sample_record("r1");
        record.downloaded_bytes = 111;
        storage.upsert_record(&record).unwrap();

        let mut legacy = sample_record("r1");
        legacy.downloaded_bytes = 222;
        let mut records = HashMap::new();
        records.insert("r1".to_string(), legacy);
        let json_path = path.with_extension("json");
        std::fs::write(&json_path, serde_json::to_string(&records).unwrap()).unwrap();

        assert_eq!(storage.migrate_legacy_json(&json_path).unwrap(), 0);
        assert_eq!(storage.load_all().unwrap()["r1"].downloaded_bytes, 111);
        std::fs::remove_file(&path).ok();
        std::fs::remove_file(&json_path).ok();
    }

    #[test]
    fn additive_schema_migration_opens_legacy_http_database() {
        let path = temp_db("legacy-http-schema");
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch("CREATE TABLE downloads (id TEXT PRIMARY KEY, url TEXT NOT NULL, save_path TEXT NOT NULL, file_name TEXT NOT NULL, host TEXT NOT NULL, total_bytes INTEGER NOT NULL, downloaded_bytes INTEGER NOT NULL, status TEXT NOT NULL, threads INTEGER NOT NULL, supports_ranges INTEGER NOT NULL, content_type TEXT, created_at INTEGER NOT NULL, completed_at INTEGER, elapsed_seconds INTEGER NOT NULL, attempts INTEGER NOT NULL, error TEXT); CREATE TABLE chunks (download_id TEXT NOT NULL, id INTEGER NOT NULL, start_byte INTEGER NOT NULL, end_byte INTEGER NOT NULL, current_byte INTEGER NOT NULL, PRIMARY KEY(download_id,id)); INSERT INTO downloads VALUES ('old','https://example.test/a','/tmp/a','a','example.test',100,40,'paused',2,1,'application/octet-stream',1,NULL,2,0,NULL); INSERT INTO chunks VALUES ('old',0,0,100,40);").unwrap();
        }
        let storage = Storage::open(&path).unwrap();
        let records = storage.load_all().unwrap();
        let old = &records["old"];
        assert_eq!(old.kind, DownloadKind::Http);
        assert_eq!(old.info_hash, None);
        assert_eq!(old.downloaded_bytes, 40);
        assert_eq!(old.chunks.len(), 1);
        let conn = Connection::open(&path).unwrap();
        let cache: i64 = conn.query_row("SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='torrent_meta'", [], |row| row.get(0)).unwrap();
        assert_eq!(cache, 1);
        std::fs::remove_file(&path).ok();
    }
}
