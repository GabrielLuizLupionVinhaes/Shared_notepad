//! Banco local (SQLite). Um arquivo por aparelho, na pasta privada do app.

use std::{
    collections::HashSet,
    path::Path,
    sync::{Mutex, MutexGuard},
    time::Duration,
};

use anyhow::{Context, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{de::DeserializeOwned, Deserialize, Serialize};

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS kv (
    k TEXT PRIMARY KEY,
    v BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS doc_updates (
    seq  INTEGER PRIMARY KEY AUTOINCREMENT,
    doc  TEXT NOT NULL,
    data BLOB NOT NULL
);
CREATE INDEX IF NOT EXISTS doc_updates_doc ON doc_updates(doc);
CREATE TABLE IF NOT EXISTS doc_meta (
    doc     TEXT PRIMARY KEY,
    version INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS outbox (
    id    INTEGER PRIMARY KEY AUTOINCREMENT,
    entry BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS people (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS devices (
    id        TEXT PRIMARY KEY,
    person_id TEXT NOT NULL,
    name      TEXT NOT NULL,
    added_at  INTEGER NOT NULL,
    last_seen INTEGER NOT NULL DEFAULT 0,
    revoked   INTEGER NOT NULL DEFAULT 0,
    is_hub    INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS invites (
    token           BLOB PRIMARY KEY,
    person_id       TEXT,
    new_person_name TEXT,
    expires_at      INTEGER NOT NULL,
    used            INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS notebooks (
    id         TEXT PRIMARY KEY,
    owner      TEXT NOT NULL,
    shared_all INTEGER NOT NULL DEFAULT 1,
    people     TEXT NOT NULL DEFAULT '[]'
);
"#;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PersonRow {
    pub id: String,
    pub name: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceRow {
    pub id: String,
    pub person_id: String,
    pub name: String,
    pub added_at: i64,
    pub last_seen: i64,
    pub revoked: bool,
    pub is_hub: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InviteRow {
    pub person_id: Option<String>,
    pub new_person_name: Option<String>,
    pub expires_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NotebookRow {
    pub id: String,
    /// Pessoa dona (quem criou). Sempre tem acesso.
    pub owner: String,
    /// Compartilhado com todo o grupo.
    pub shared_all: bool,
    /// Se não for com todos: pessoas com acesso (além do dono).
    pub people: Vec<String>,
}

/// Item pendente de envio para a central (só no membro).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum OutboxEntry {
    Update { doc: String, update: Vec<u8> },
    Delete { docs: Vec<String> },
}

pub struct Store {
    conn: Mutex<Connection>,
}

impl Store {
    pub fn open(path: &Path) -> Result<Self> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)
                .with_context(|| format!("criando pasta {}", dir.display()))?;
        }
        let conn = Connection::open(path)
            .with_context(|| format!("abrindo banco {}", path.display()))?;
        Self::init(conn)
    }

    pub fn open_memory() -> Result<Self> {
        Self::init(Connection::open_in_memory()?)
    }

    fn init(conn: Connection) -> Result<Self> {
        conn.busy_timeout(Duration::from_secs(5))?;
        // journal_mode devolve uma linha; por isso query_row.
        let _mode: String = conn.query_row("PRAGMA journal_mode=WAL", [], |r| r.get(0))?;
        conn.execute_batch("PRAGMA synchronous=NORMAL;")?;
        conn.execute_batch(SCHEMA)?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    fn conn(&self) -> MutexGuard<'_, Connection> {
        // Um pânico em outra thread não deve travar o app para sempre.
        self.conn.lock().unwrap_or_else(|p| p.into_inner())
    }

    // ---------------------------------------------------------------- kv

    pub fn kv_get(&self, k: &str) -> Result<Option<Vec<u8>>> {
        Ok(self
            .conn()
            .query_row("SELECT v FROM kv WHERE k = ?1", params![k], |r| r.get(0))
            .optional()?)
    }

    pub fn kv_set(&self, k: &str, v: &[u8]) -> Result<()> {
        self.conn().execute(
            "INSERT INTO kv (k, v) VALUES (?1, ?2) ON CONFLICT(k) DO UPDATE SET v = excluded.v",
            params![k, v],
        )?;
        Ok(())
    }

    pub fn kv_del(&self, k: &str) -> Result<()> {
        self.conn().execute("DELETE FROM kv WHERE k = ?1", params![k])?;
        Ok(())
    }

    pub fn kv_get_json<T: DeserializeOwned>(&self, k: &str) -> Result<Option<T>> {
        match self.kv_get(k)? {
            Some(bytes) => Ok(Some(serde_json::from_slice(&bytes)?)),
            None => Ok(None),
        }
    }

    pub fn kv_set_json<T: Serialize>(&self, k: &str, v: &T) -> Result<()> {
        self.kv_set(k, &serde_json::to_vec(v)?)
    }

    // ---------------------------------------------------------- documentos

    pub fn doc_updates(&self, doc: &str) -> Result<Vec<Vec<u8>>> {
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT data FROM doc_updates WHERE doc = ?1 ORDER BY seq")?;
        let rows = stmt
            .query_map(params![doc], |r| r.get::<_, Vec<u8>>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    /// Acrescenta uma atualização e devolve quantas linhas o doc tem agora.
    pub fn doc_append(&self, doc: &str, data: &[u8]) -> Result<usize> {
        let conn = self.conn();
        conn.execute(
            "INSERT INTO doc_updates (doc, data) VALUES (?1, ?2)",
            params![doc, data],
        )?;
        let n: i64 = conn.query_row(
            "SELECT COUNT(*) FROM doc_updates WHERE doc = ?1",
            params![doc],
            |r| r.get(0),
        )?;
        Ok(n as usize)
    }

    /// Troca todas as linhas do doc por um único estado (compactação).
    pub fn doc_replace(&self, doc: &str, data: &[u8]) -> Result<()> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        tx.execute("DELETE FROM doc_updates WHERE doc = ?1", params![doc])?;
        tx.execute(
            "INSERT INTO doc_updates (doc, data) VALUES (?1, ?2)",
            params![doc, data],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn doc_exists(&self, doc: &str) -> Result<bool> {
        let found: Option<i64> = self
            .conn()
            .query_row(
                "SELECT 1 FROM doc_updates WHERE doc = ?1 LIMIT 1",
                params![doc],
                |r| r.get(0),
            )
            .optional()?;
        Ok(found.is_some())
    }

    pub fn doc_delete(&self, doc: &str) -> Result<()> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        tx.execute("DELETE FROM doc_updates WHERE doc = ?1", params![doc])?;
        tx.execute("DELETE FROM doc_meta WHERE doc = ?1", params![doc])?;
        tx.commit()?;
        Ok(())
    }

    /// Ids de documentos com o prefixo dado (ex.: `"nb:"`).
    pub fn doc_ids(&self, prefix: &str) -> Result<Vec<String>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT DISTINCT doc FROM doc_updates WHERE substr(doc, 1, length(?1)) = ?1 ORDER BY doc",
        )?;
        let rows = stmt
            .query_map(params![prefix], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    // ------------------------------------------------------------- versões

    pub fn doc_version(&self, doc: &str) -> Result<Option<u64>> {
        let v: Option<i64> = self
            .conn()
            .query_row(
                "SELECT version FROM doc_meta WHERE doc = ?1",
                params![doc],
                |r| r.get(0),
            )
            .optional()?;
        Ok(v.map(|v| v as u64))
    }

    pub fn set_doc_version(&self, doc: &str, version: u64) -> Result<()> {
        self.conn().execute(
            "INSERT INTO doc_meta (doc, version) VALUES (?1, ?2)
             ON CONFLICT(doc) DO UPDATE SET version = excluded.version",
            params![doc, version as i64],
        )?;
        Ok(())
    }

    /// Central: nova versão para o doc. Usa um contador global para que uma
    /// versão nunca se repita, nem entre documentos diferentes.
    pub fn bump_doc_version(&self, doc: &str) -> Result<u64> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let current: Option<Vec<u8>> = tx
            .query_row("SELECT v FROM kv WHERE k = 'version_seq'", [], |r| r.get(0))
            .optional()?;
        let current = current
            .and_then(|b| <[u8; 8]>::try_from(b.as_slice()).ok())
            .map(u64::from_le_bytes)
            .unwrap_or(0);
        let next = current + 1;
        tx.execute(
            "INSERT INTO kv (k, v) VALUES ('version_seq', ?1)
             ON CONFLICT(k) DO UPDATE SET v = excluded.v",
            params![next.to_le_bytes().to_vec()],
        )?;
        tx.execute(
            "INSERT INTO doc_meta (doc, version) VALUES (?1, ?2)
             ON CONFLICT(doc) DO UPDATE SET version = excluded.version",
            params![doc, next as i64],
        )?;
        tx.commit()?;
        Ok(next)
    }

    pub fn clear_doc_versions(&self) -> Result<()> {
        self.conn().execute("DELETE FROM doc_meta", [])?;
        Ok(())
    }

    // ------------------------------------------------------ caixa de saída

    pub fn outbox_push(&self, entry: &OutboxEntry) -> Result<i64> {
        let bytes = postcard::to_stdvec(entry)?;
        let conn = self.conn();
        conn.execute("INSERT INTO outbox (entry) VALUES (?1)", params![bytes])?;
        Ok(conn.last_insert_rowid())
    }

    pub fn outbox_all(&self) -> Result<Vec<(i64, OutboxEntry)>> {
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT id, entry FROM outbox ORDER BY id")?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Vec<u8>>(1)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut out = Vec::with_capacity(rows.len());
        for (id, bytes) in rows {
            match postcard::from_bytes::<OutboxEntry>(&bytes) {
                Ok(e) => out.push((id, e)),
                Err(err) => tracing::warn!("item da caixa de saída ilegível ({id}): {err}"),
            }
        }
        Ok(out)
    }

    pub fn outbox_remove(&self, id: i64) -> Result<()> {
        self.conn()
            .execute("DELETE FROM outbox WHERE id = ?1", params![id])?;
        Ok(())
    }

    /// Documentos com edição local ainda não confirmada pela central.
    pub fn outbox_docs(&self) -> Result<HashSet<String>> {
        Ok(self
            .outbox_all()?
            .into_iter()
            .filter_map(|(_, e)| match e {
                OutboxEntry::Update { doc, .. } => Some(doc),
                OutboxEntry::Delete { .. } => None,
            })
            .collect())
    }

    pub fn outbox_len(&self) -> Result<usize> {
        let n: i64 = self
            .conn()
            .query_row("SELECT COUNT(*) FROM outbox", [], |r| r.get(0))?;
        Ok(n as usize)
    }

    // ---------------------------------------------- pessoas e aparelhos

    pub fn person_insert(&self, p: &PersonRow) -> Result<()> {
        self.conn().execute(
            "INSERT INTO people (id, name, created_at) VALUES (?1, ?2, ?3)",
            params![p.id, p.name, p.created_at],
        )?;
        Ok(())
    }

    pub fn person_rename(&self, id: &str, name: &str) -> Result<()> {
        self.conn().execute(
            "UPDATE people SET name = ?2 WHERE id = ?1",
            params![id, name],
        )?;
        Ok(())
    }

    pub fn people(&self) -> Result<Vec<PersonRow>> {
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT id, name, created_at FROM people ORDER BY created_at")?;
        let rows = stmt
            .query_map([], |r| {
                Ok(PersonRow {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    created_at: r.get(2)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    pub fn person(&self, id: &str) -> Result<Option<PersonRow>> {
        Ok(self
            .conn()
            .query_row(
                "SELECT id, name, created_at FROM people WHERE id = ?1",
                params![id],
                |r| {
                    Ok(PersonRow {
                        id: r.get(0)?,
                        name: r.get(1)?,
                        created_at: r.get(2)?,
                    })
                },
            )
            .optional()?)
    }

    pub fn device_upsert(&self, d: &DeviceRow) -> Result<()> {
        self.conn().execute(
            "INSERT INTO devices (id, person_id, name, added_at, last_seen, revoked, is_hub)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(id) DO UPDATE SET person_id = excluded.person_id, name = excluded.name,
                 added_at = excluded.added_at, last_seen = excluded.last_seen,
                 revoked = excluded.revoked, is_hub = excluded.is_hub",
            params![d.id, d.person_id, d.name, d.added_at, d.last_seen, d.revoked, d.is_hub],
        )?;
        Ok(())
    }

    fn device_from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<DeviceRow> {
        Ok(DeviceRow {
            id: r.get(0)?,
            person_id: r.get(1)?,
            name: r.get(2)?,
            added_at: r.get(3)?,
            last_seen: r.get(4)?,
            revoked: r.get(5)?,
            is_hub: r.get(6)?,
        })
    }

    pub fn device(&self, id: &str) -> Result<Option<DeviceRow>> {
        Ok(self
            .conn()
            .query_row(
                "SELECT id, person_id, name, added_at, last_seen, revoked, is_hub FROM devices WHERE id = ?1",
                params![id],
                Self::device_from_row,
            )
            .optional()?)
    }

    pub fn devices(&self) -> Result<Vec<DeviceRow>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT id, person_id, name, added_at, last_seen, revoked, is_hub FROM devices ORDER BY added_at",
        )?;
        let rows = stmt
            .query_map([], Self::device_from_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    pub fn device_set_revoked(&self, id: &str, revoked: bool) -> Result<()> {
        self.conn().execute(
            "UPDATE devices SET revoked = ?2 WHERE id = ?1",
            params![id, revoked],
        )?;
        Ok(())
    }

    pub fn device_touch(&self, id: &str, ts: i64) -> Result<()> {
        self.conn().execute(
            "UPDATE devices SET last_seen = ?2 WHERE id = ?1",
            params![id, ts],
        )?;
        Ok(())
    }

    pub fn device_rename(&self, id: &str, name: &str) -> Result<()> {
        self.conn().execute(
            "UPDATE devices SET name = ?2 WHERE id = ?1",
            params![id, name],
        )?;
        Ok(())
    }

    // ------------------------------------------------------------ convites

    pub fn invite_insert(
        &self,
        token: &[u8],
        person_id: Option<&str>,
        new_person_name: Option<&str>,
        expires_at: i64,
    ) -> Result<()> {
        self.conn().execute(
            "INSERT INTO invites (token, person_id, new_person_name, expires_at) VALUES (?1, ?2, ?3, ?4)",
            params![token, person_id, new_person_name, expires_at],
        )?;
        Ok(())
    }

    /// Consome o convite se ele existir, não tiver sido usado e não tiver expirado.
    pub fn invite_take(&self, token: &[u8], now: i64) -> Result<Option<InviteRow>> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let row = tx
            .query_row(
                "SELECT person_id, new_person_name, expires_at FROM invites
                 WHERE token = ?1 AND used = 0 AND expires_at > ?2",
                params![token, now],
                |r| {
                    Ok(InviteRow {
                        person_id: r.get(0)?,
                        new_person_name: r.get(1)?,
                        expires_at: r.get(2)?,
                    })
                },
            )
            .optional()?;
        if row.is_some() {
            tx.execute("UPDATE invites SET used = 1 WHERE token = ?1", params![token])?;
        }
        tx.commit()?;
        Ok(row)
    }

    pub fn invites_purge(&self, now: i64) -> Result<()> {
        self.conn().execute(
            "DELETE FROM invites WHERE used = 1 OR expires_at <= ?1",
            params![now],
        )?;
        Ok(())
    }

    // -------------------------------------------------- blocos (acesso)

    fn notebook_from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<NotebookRow> {
        let people: String = r.get(3)?;
        Ok(NotebookRow {
            id: r.get(0)?,
            owner: r.get(1)?,
            shared_all: r.get(2)?,
            people: serde_json::from_str(&people).unwrap_or_default(),
        })
    }

    pub fn notebook(&self, id: &str) -> Result<Option<NotebookRow>> {
        Ok(self
            .conn()
            .query_row(
                "SELECT id, owner, shared_all, people FROM notebooks WHERE id = ?1",
                params![id],
                Self::notebook_from_row,
            )
            .optional()?)
    }

    pub fn notebooks(&self) -> Result<Vec<NotebookRow>> {
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT id, owner, shared_all, people FROM notebooks")?;
        let rows = stmt
            .query_map([], Self::notebook_from_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    pub fn notebook_upsert(&self, nb: &NotebookRow) -> Result<()> {
        self.conn().execute(
            "INSERT INTO notebooks (id, owner, shared_all, people) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(id) DO UPDATE SET owner = excluded.owner,
                 shared_all = excluded.shared_all, people = excluded.people",
            params![nb.id, nb.owner, nb.shared_all, serde_json::to_string(&nb.people)?],
        )?;
        Ok(())
    }

    pub fn notebook_delete(&self, id: &str) -> Result<()> {
        self.conn()
            .execute("DELETE FROM notebooks WHERE id = ?1", params![id])?;
        Ok(())
    }

    // ------------------------------------------------------------- limpeza

    /// Apaga tudo do grupo (documentos compartilhados, pessoas, convites,
    /// caixa de saída). Blocos particulares (`lnb:`/`lnote:`) ficam.
    pub fn wipe_group(&self) -> Result<()> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        tx.execute(
            "DELETE FROM doc_updates WHERE substr(doc, 1, 3) = 'nb:' OR substr(doc, 1, 5) = 'note:'",
            [],
        )?;
        tx.execute("DELETE FROM doc_meta", [])?;
        tx.execute("DELETE FROM outbox", [])?;
        tx.execute("DELETE FROM people", [])?;
        tx.execute("DELETE FROM devices", [])?;
        tx.execute("DELETE FROM invites", [])?;
        tx.execute("DELETE FROM notebooks", [])?;
        tx.execute(
            "DELETE FROM kv WHERE k NOT IN ('settings')",
            [],
        )?;
        tx.commit()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kv_roundtrip() {
        let s = Store::open_memory().unwrap();
        assert_eq!(s.kv_get("a").unwrap(), None);
        s.kv_set("a", b"1").unwrap();
        s.kv_set("a", b"2").unwrap();
        assert_eq!(s.kv_get("a").unwrap(), Some(b"2".to_vec()));
        s.kv_set_json("j", &vec![1, 2, 3]).unwrap();
        assert_eq!(s.kv_get_json::<Vec<i32>>("j").unwrap(), Some(vec![1, 2, 3]));
    }

    #[test]
    fn versions_never_repeat() {
        let s = Store::open_memory().unwrap();
        let a1 = s.bump_doc_version("nb:a").unwrap();
        let b1 = s.bump_doc_version("nb:b").unwrap();
        let a2 = s.bump_doc_version("nb:a").unwrap();
        assert!(a1 < b1 && b1 < a2);
        assert_eq!(s.doc_version("nb:a").unwrap(), Some(a2));
        s.doc_delete("nb:a").unwrap();
        assert_eq!(s.doc_version("nb:a").unwrap(), None);
        assert!(s.bump_doc_version("nb:a").unwrap() > a2);
    }

    #[test]
    fn invite_single_use_and_expiry() {
        let s = Store::open_memory().unwrap();
        s.invite_insert(b"tok", None, Some("Ana"), 1_000).unwrap();
        assert_eq!(s.invite_take(b"tok", 2_000).unwrap(), None, "expirado");
        s.invite_insert(b"tok2", Some("p1"), None, 5_000).unwrap();
        let row = s.invite_take(b"tok2", 1_000).unwrap().unwrap();
        assert_eq!(row.person_id.as_deref(), Some("p1"));
        assert_eq!(s.invite_take(b"tok2", 1_000).unwrap(), None, "reutilizado");
    }

    #[test]
    fn outbox_order_and_docs() {
        let s = Store::open_memory().unwrap();
        let a = s
            .outbox_push(&OutboxEntry::Update { doc: "nb:a".into(), update: vec![1] })
            .unwrap();
        let b = s
            .outbox_push(&OutboxEntry::Delete { docs: vec!["note:a:b".into()] })
            .unwrap();
        assert!(a < b);
        let all = s.outbox_all().unwrap();
        assert_eq!(all.len(), 2);
        assert!(s.outbox_docs().unwrap().contains("nb:a"));
        s.outbox_remove(a).unwrap();
        assert_eq!(s.outbox_len().unwrap(), 1);
    }

    #[test]
    fn wipe_keeps_private_docs() {
        let s = Store::open_memory().unwrap();
        s.doc_append("nb:a", b"x").unwrap();
        s.doc_append("note:a:b", b"x").unwrap();
        s.doc_append("lnb:p", b"x").unwrap();
        s.kv_set("settings", b"{}").unwrap();
        s.kv_set("role", b"member").unwrap();
        s.wipe_group().unwrap();
        assert_eq!(s.doc_ids("").unwrap(), vec!["lnb:p".to_string()]);
        assert!(s.kv_get("settings").unwrap().is_some());
        assert!(s.kv_get("role").unwrap().is_none());
    }

    #[test]
    fn doc_ids_by_prefix() {
        let s = Store::open_memory().unwrap();
        for d in ["nb:a", "nb:b", "note:a:1", "note:a:2", "note:b:1"] {
            s.doc_append(d, b"x").unwrap();
        }
        assert_eq!(s.doc_ids("note:a:").unwrap(), vec!["note:a:1", "note:a:2"]);
        assert_eq!(s.doc_ids("nb:").unwrap().len(), 2);
    }
}
