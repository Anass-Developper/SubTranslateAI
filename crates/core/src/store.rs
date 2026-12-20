//! Base SQLite locale : traductions mémorisées, répliques enregistrées, préférences.

use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use sha2::{Digest, Sha256};
use std::path::Path;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_LINES: i64 = 300_000;

pub struct Store(Mutex<Connection>);

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Phrase {
    pub id: i64,
    pub saved_at: i64,
    pub source_lang: String,
    pub source: String,
    pub target_lang: String,
    pub target: String,
    pub title: String,
    pub url: String,
    pub time_ms: i64,
}

pub fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs() as i64)
}

/// La clé tient compte du modèle et du contexte : une même réplique peut se traduire
/// autrement selon la scène (« Garde-les » / « Gardez-les »).
pub fn key(model: &str, target: &str, text: &str, context: &[String]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    for part in [model, target, text].into_iter().chain(context.iter().map(String::as_str)) {
        hasher.update((part.len() as u64).to_le_bytes());
        hasher.update(part.as_bytes());
    }
    hasher.finalize().into()
}

impl Store {
    pub fn open(path: &Path) -> Result<Self> {
        let db = Connection::open(path)?;
        db.execute_batch(
            "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;
             CREATE TABLE IF NOT EXISTS lines (key BLOB PRIMARY KEY, output TEXT NOT NULL, used_at INTEGER NOT NULL) WITHOUT ROWID;
             CREATE TABLE IF NOT EXISTS phrases (
               id INTEGER PRIMARY KEY, saved_at INTEGER NOT NULL, source_lang TEXT NOT NULL, source TEXT NOT NULL,
               target_lang TEXT NOT NULL, target TEXT NOT NULL, title TEXT NOT NULL, url TEXT NOT NULL, time_ms INTEGER NOT NULL,
               UNIQUE (source, target_lang, url));
             CREATE TABLE IF NOT EXISTS meta (name TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;",
        )?;
        db.execute(
            "DELETE FROM lines WHERE key IN (SELECT key FROM lines ORDER BY used_at DESC LIMIT -1 OFFSET ?1)",
            [MAX_LINES],
        )?;
        Ok(Self(Mutex::new(db)))
    }

    pub fn line(&self, key: &[u8; 32]) -> Option<String> {
        let db = self.0.lock().unwrap();
        let mut query = db.prepare_cached("SELECT output FROM lines WHERE key = ?1").ok()?;
        query.query_row([&key[..]], |r| r.get(0)).optional().ok()?
    }
    pub fn remember(&self, key: &[u8; 32], output: &str) -> Result<()> {
        let db = self.0.lock().unwrap();
        db.prepare_cached("INSERT OR REPLACE INTO lines VALUES (?1, ?2, ?3)")?.execute(params![&key[..], output, now()])?;
        Ok(())
    }
    pub fn line_count(&self) -> i64 {
        self.0.lock().unwrap().query_row("SELECT count(*) FROM lines", [], |r| r.get(0)).unwrap_or(0)
    }
    pub fn forget_lines(&self) -> Result<usize> {
        Ok(self.0.lock().unwrap().execute("DELETE FROM lines", [])?)
    }

    pub fn save_phrase(&self, p: &Phrase) -> Result<()> {
        self.0.lock().unwrap().execute(
            "INSERT INTO phrases (saved_at, source_lang, source, target_lang, target, title, url, time_ms) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)
             ON CONFLICT (source, target_lang, url) DO UPDATE SET saved_at = excluded.saved_at, target = excluded.target, time_ms = excluded.time_ms",
            params![now(), p.source_lang, p.source, p.target_lang, p.target, p.title, p.url, p.time_ms],
        )?;
        Ok(())
    }
    pub fn phrases(&self) -> Result<Vec<Phrase>> {
        let db = self.0.lock().unwrap();
        let mut query = db.prepare(
            "SELECT id, saved_at, source_lang, source, target_lang, target, title, url, time_ms FROM phrases ORDER BY saved_at DESC, id DESC",
        )?;
        let rows = query.query_map([], |r| {
            Ok(Phrase {
                id: r.get(0)?,
                saved_at: r.get(1)?,
                source_lang: r.get(2)?,
                source: r.get(3)?,
                target_lang: r.get(4)?,
                target: r.get(5)?,
                title: r.get(6)?,
                url: r.get(7)?,
                time_ms: r.get(8)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }
    pub fn delete_phrase(&self, id: i64) -> Result<()> {
        self.0.lock().unwrap().execute("DELETE FROM phrases WHERE id = ?1", [id])?;
        Ok(())
    }

    pub fn load<T: DeserializeOwned>(&self, name: &str) -> Option<T> {
        let db = self.0.lock().unwrap();
        let text: String = db.query_row("SELECT value FROM meta WHERE name = ?1", [name], |r| r.get(0)).optional().ok()??;
        serde_json::from_str(&text).ok()
    }
    pub fn persist<T: Serialize>(&self, name: &str, value: &T) -> Result<()> {
        let text = serde_json::to_string(value)?;
        self.0.lock().unwrap().execute("INSERT OR REPLACE INTO meta VALUES (?1, ?2)", params![name, text])?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn context_and_model_are_part_of_the_key() {
        let a = key("m", "fr", "Keep them.", &[]);
        assert_ne!(a, key("m", "fr", "Keep them.", &["Sir?".into()]));
        assert_ne!(a, key("m2", "fr", "Keep them.", &[]));
        assert_ne!(key("m", "fr", "ab", &["c".into()]), key("m", "fr", "a", &["bc".into()]));
    }

    #[test]
    fn saving_the_same_phrase_twice_updates_it() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("t.db")).unwrap();
        let mut p = Phrase { source: "Hi".into(), target_lang: "fr".into(), target: "Salut".into(), url: "u".into(), ..Default::default() };
        store.save_phrase(&p).unwrap();
        p.target = "Bonjour".into();
        store.save_phrase(&p).unwrap();
        let all = store.phrases().unwrap();
        assert_eq!((all.len(), all[0].target.as_str()), (1, "Bonjour"));
        store.delete_phrase(all[0].id).unwrap();
        assert!(store.phrases().unwrap().is_empty());
    }

    #[test]
    fn lines_survive_reopening() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("t.db");
        let k = key("m", "fr", "Hi", &[]);
        Store::open(&path).unwrap().remember(&k, "Salut").unwrap();
        let store = Store::open(&path).unwrap();
        assert_eq!(store.line(&k).as_deref(), Some("Salut"));
        assert_eq!(store.forget_lines().unwrap(), 1);
    }
}
