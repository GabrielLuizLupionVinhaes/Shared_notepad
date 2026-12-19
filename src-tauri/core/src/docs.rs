//! Documentos CRDT (yrs) com persistência no SQLite.
//!
//! Cada atualização recebida vira uma linha em `doc_updates`; quando um doc
//! passa de [`COMPACT_AFTER`] linhas, elas são trocadas pelo estado completo.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex, MutexGuard},
};

use anyhow::{Context, Result};
use yrs::{
    updates::{decoder::Decode, encoder::Encode},
    Any, Array, Doc, GetString, Map, Out, ReadTxn, StateVector, Transact, Update,
};

use crate::store::Store;

pub const COMPACT_AFTER: usize = 200;

/// Nome do fragmento usado pelo TipTap (extensão Collaboration).
pub const NOTE_FRAGMENT: &str = "default";

/// Com quem um bloco está compartilhado, como está escrito no próprio bloco
/// (`meta.sharedWith`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SharedWith {
    All,
    People(Vec<String>),
    /// Ainda não definido (ex.: bloco recém-criado sem metadados).
    Unset,
}

pub struct DocStore {
    store: Arc<Store>,
    cache: Mutex<HashMap<String, Doc>>,
    /// Serializa aplicar + gravar + compactar.
    write: Mutex<()>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

impl DocStore {
    pub fn new(store: Arc<Store>) -> Self {
        Self {
            store,
            cache: Mutex::new(HashMap::new()),
            write: Mutex::new(()),
        }
    }

    pub fn store(&self) -> &Arc<Store> {
        &self.store
    }

    fn doc(&self, id: &str) -> Result<Doc> {
        let mut cache = lock(&self.cache);
        if let Some(d) = cache.get(id) {
            return Ok(d.clone());
        }
        let doc = Doc::new();
        {
            let mut txn = doc.transact_mut();
            for raw in self.store.doc_updates(id)? {
                match Update::decode_v1(&raw) {
                    Ok(update) => {
                        if let Err(e) = txn.apply_update(update) {
                            tracing::warn!("doc {id}: atualização salva rejeitada: {e}");
                        }
                    }
                    Err(e) => tracing::warn!("doc {id}: atualização salva ilegível: {e}"),
                }
            }
        }
        cache.insert(id.to_string(), doc.clone());
        Ok(doc)
    }

    pub fn exists(&self, id: &str) -> Result<bool> {
        if lock(&self.cache).contains_key(id) {
            return self.store.doc_exists(id);
        }
        self.store.doc_exists(id)
    }

    /// Aplica uma atualização (formato v1 do Yjs) e grava.
    pub fn apply(&self, id: &str, update: &[u8]) -> Result<()> {
        let parsed = Update::decode_v1(update).context("atualização inválida")?;
        let _w = lock(&self.write);
        let doc = self.doc(id)?;
        {
            let mut txn = doc.transact_mut();
            txn.apply_update(parsed).context("atualização rejeitada")?;
        }
        let rows = self.store.doc_append(id, update)?;
        if rows > COMPACT_AFTER {
            let state = doc
                .transact()
                .encode_state_as_update_v1(&StateVector::default());
            self.store.doc_replace(id, &state)?;
        }
        Ok(())
    }

    /// Estado completo (inclui atualizações pendentes).
    pub fn state(&self, id: &str) -> Result<Vec<u8>> {
        let doc = self.doc(id)?;
        let txn = doc.transact();
        Ok(txn.encode_state_as_update_v1(&StateVector::default()))
    }

    pub fn state_vector(&self, id: &str) -> Result<Vec<u8>> {
        let doc = self.doc(id)?;
        let txn = doc.transact();
        Ok(txn.state_vector().encode_v1())
    }

    /// O que falta para quem tem o vetor de estado `sv` (inclui exclusões).
    pub fn diff(&self, id: &str, sv: &[u8]) -> Result<Vec<u8>> {
        let sv = StateVector::decode_v1(sv).context("vetor de estado inválido")?;
        let doc = self.doc(id)?;
        let txn = doc.transact();
        Ok(txn.encode_state_as_update_v1(&sv))
    }

    pub fn list(&self, prefix: &str) -> Result<Vec<String>> {
        self.store.doc_ids(prefix)
    }

    pub fn delete(&self, id: &str) -> Result<()> {
        let _w = lock(&self.write);
        lock(&self.cache).remove(id);
        self.store.doc_delete(id)
    }

    /// Esquece o cache (após apagar dados do grupo).
    pub fn clear_cache(&self) {
        lock(&self.cache).clear();
    }

    /// Texto puro de uma nota (para busca).
    pub fn note_text(&self, id: &str) -> Result<String> {
        let doc = self.doc(id)?;
        let fragment = doc.get_or_insert_xml_fragment(NOTE_FRAGMENT);
        let txn = doc.transact();
        Ok(crate::text::xml_to_text(&fragment.get_string(&txn)))
    }

    /// Lê `meta.sharedWith` de um bloco (`nb:X`).
    pub fn shared_with(&self, notebook_doc: &str) -> Result<SharedWith> {
        let doc = self.doc(notebook_doc)?;
        let meta = doc.get_or_insert_map("meta");
        let txn = doc.transact();
        let value = meta.get(&txn, "sharedWith");
        Ok(match value {
            Some(Out::Any(Any::String(s))) if &*s == "all" => SharedWith::All,
            Some(Out::Any(Any::Array(items))) => SharedWith::People(
                items
                    .iter()
                    .filter_map(|a| match a {
                        Any::String(s) => Some(s.to_string()),
                        _ => None,
                    })
                    .collect(),
            ),
            Some(Out::YArray(arr)) => SharedWith::People(
                arr.iter(&txn)
                    .filter_map(|v| match v {
                        Out::Any(Any::String(s)) => Some(s.to_string()),
                        _ => None,
                    })
                    .collect(),
            ),
            _ => SharedWith::Unset,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use yrs::{Text, XmlElementPrelim, XmlFragment, XmlTextPrelim};

    fn store() -> Arc<Store> {
        Arc::new(Store::open_memory().unwrap())
    }

    /// Simula um aparelho: um Doc yrs separado que gera atualizações.
    fn edit_text(doc: &Doc, s: &str) -> Vec<u8> {
        let text = doc.get_or_insert_text("t");
        let before = doc.transact().state_vector();
        {
            let mut txn = doc.transact_mut();
            let len = text.len(&txn);
            text.insert(&mut txn, len, s);
        }
        doc.transact().encode_state_as_update_v1(&before)
    }

    #[test]
    fn apply_and_read_back() {
        let ds = DocStore::new(store());
        let remote = Doc::new();
        ds.apply("nb:a", &edit_text(&remote, "olá")).unwrap();
        ds.apply("nb:a", &edit_text(&remote, " mundo")).unwrap();

        let copy = Doc::new();
        copy.transact_mut()
            .apply_update(Update::decode_v1(&ds.state("nb:a").unwrap()).unwrap())
            .unwrap();
        let t = copy.get_or_insert_text("t");
        assert_eq!(t.get_string(&copy.transact()), "olá mundo");
    }

    #[test]
    fn diff_by_state_vector() {
        let ds = DocStore::new(store());
        let remote = Doc::new();
        let first = edit_text(&remote, "abc");
        ds.apply("nb:a", &first).unwrap();

        // Um terceiro aparelho que já tem "abc" pede só o que falta.
        let third = Doc::new();
        third.transact_mut().apply_update(Update::decode_v1(&first).unwrap()).unwrap();
        ds.apply("nb:a", &edit_text(&remote, "def")).unwrap();
        let sv = third.transact().state_vector().encode_v1();
        let missing = ds.diff("nb:a", &sv).unwrap();
        third.transact_mut().apply_update(Update::decode_v1(&missing).unwrap()).unwrap();
        let t = third.get_or_insert_text("t");
        assert_eq!(t.get_string(&third.transact()), "abcdef");
    }

    #[test]
    fn diff_carries_deletions_even_with_same_state_vector() {
        let ds = DocStore::new(store());
        let remote = Doc::new();
        let ins = edit_text(&remote, "abcdef");
        ds.apply("nb:a", &ins).unwrap();
        let reader = Doc::new();
        reader.transact_mut().apply_update(Update::decode_v1(&ins).unwrap()).unwrap();

        // Exclusão não muda o vetor de estado...
        let before = remote.transact().state_vector();
        {
            let t = remote.get_or_insert_text("t");
            let mut txn = remote.transact_mut();
            t.remove_range(&mut txn, 0, 3);
        }
        let del = remote.transact().encode_state_as_update_v1(&before);
        ds.apply("nb:a", &del).unwrap();
        assert_eq!(
            reader.transact().state_vector().encode_v1(),
            ds.state_vector("nb:a").unwrap()
        );
        // ...mas o diff leva o conjunto de exclusões.
        let missing = ds.diff("nb:a", &reader.transact().state_vector().encode_v1()).unwrap();
        reader.transact_mut().apply_update(Update::decode_v1(&missing).unwrap()).unwrap();
        let t = reader.get_or_insert_text("t");
        assert_eq!(t.get_string(&reader.transact()), "def");
    }

    #[test]
    fn compaction_keeps_content_and_survives_restart() {
        let s = store();
        let remote = Doc::new();
        {
            let ds = DocStore::new(s.clone());
            for i in 0..(COMPACT_AFTER + 5) {
                ds.apply("note:a:b", &edit_text(&remote, &format!("{}", i % 10))).unwrap();
            }
            assert!(s.doc_updates("note:a:b").unwrap().len() < COMPACT_AFTER);
        }
        let ds = DocStore::new(s);
        let copy = Doc::new();
        copy.transact_mut()
            .apply_update(Update::decode_v1(&ds.state("note:a:b").unwrap()).unwrap())
            .unwrap();
        let t = copy.get_or_insert_text("t");
        assert_eq!(t.get_string(&copy.transact()).len(), COMPACT_AFTER + 5);
    }

    #[test]
    fn rejects_garbage_update() {
        let ds = DocStore::new(store());
        assert!(ds.apply("nb:a", &[0xff, 0xff, 0xff]).is_err());
        assert!(!ds.exists("nb:a").unwrap());
    }

    #[test]
    fn note_text_from_xml_fragment() {
        let ds = DocStore::new(store());
        let remote = Doc::new();
        let frag = remote.get_or_insert_xml_fragment(NOTE_FRAGMENT);
        {
            let mut txn = remote.transact_mut();
            let p = frag.push_back(&mut txn, XmlElementPrelim::empty("paragraph"));
            p.push_back(&mut txn, XmlTextPrelim::new("Comprar café"));
        }
        let up = remote.transact().encode_state_as_update_v1(&StateVector::default());
        ds.apply("note:a:b", &up).unwrap();
        assert_eq!(ds.note_text("note:a:b").unwrap(), "Comprar café");
    }

    #[test]
    fn reads_shared_with() {
        let ds = DocStore::new(store());
        let remote = Doc::new();
        let meta = remote.get_or_insert_map("meta");
        {
            let mut txn = remote.transact_mut();
            meta.insert(&mut txn, "sharedWith", vec!["p1".to_string(), "p2".to_string()]);
        }
        let up = remote.transact().encode_state_as_update_v1(&StateVector::default());
        ds.apply("nb:a", &up).unwrap();
        assert_eq!(
            ds.shared_with("nb:a").unwrap(),
            SharedWith::People(vec!["p1".into(), "p2".into()])
        );
        let before = remote.transact().state_vector();
        {
            let mut txn = remote.transact_mut();
            meta.insert(&mut txn, "sharedWith", "all");
        }
        let up = remote.transact().encode_state_as_update_v1(&before);
        ds.apply("nb:a", &up).unwrap();
        assert_eq!(ds.shared_with("nb:a").unwrap(), SharedWith::All);
    }
}
