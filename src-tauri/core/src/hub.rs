//! A central (PC): aceita aparelhos pareados, guarda a cópia principal e
//! repassa as mudanças para quem tem acesso.

use std::{
    collections::HashMap,
    fmt,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex, MutexGuard, Weak,
    },
    time::Duration,
};

use anyhow::{anyhow, bail, Context, Result};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use iroh::{
    endpoint::Connection,
    protocol::{AcceptError, ProtocolHandler, Router},
    Endpoint, Watcher,
};
use tokio::sync::mpsc::{unbounded_channel, UnboundedSender};

use crate::{
    acl,
    docs::DocStore,
    events::{ConnState, Event, EventSink, Role, Status},
    frame::{read_msg, write_msg},
    ids,
    invite::{Invite, TOKEN_LEN},
    net::{self, NetworkMode},
    new_id, now_ms,
    protocol::{
        ClientMsg, DeviceInfo, DeviceSummary, GroupInfo, HubMsg, ManifestEntry, PairRequest,
        PairResponse, PersonInfo, ALPN_PAIR, ALPN_SYNC, PROTO_VERSION,
    },
    store::{DeviceRow, NotebookRow, PersonRow, Store},
};

const HELLO_TIMEOUT: Duration = Duration::from_secs(15);
/// Sem nenhum quadro do aparelho por este tempo → conexão considerada morta.
pub(crate) const IDLE_TIMEOUT: Duration = Duration::from_secs(25);
const INVITE_TTL_MS: i64 = 15 * 60 * 1000;
const MAX_PAIR_FAILURES: u32 = 5;
const PAIR_FAILURE_WINDOW_MS: i64 = 10 * 60 * 1000;

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

pub(crate) fn clean_name(s: &str, fallback: &str) -> String {
    let t: String = s.trim().chars().filter(|c| !c.is_control()).take(40).collect();
    if t.trim().is_empty() {
        fallback.to_string()
    } else {
        t.trim().to_string()
    }
}

struct Peer {
    session: u64,
    person_id: String,
    tx: UnboundedSender<HubMsg>,
    conn: Connection,
}

pub(crate) enum InviteFor {
    Existing(String),
    New(String),
}

pub(crate) struct Hub {
    store: Arc<Store>,
    docs: Arc<DocStore>,
    sink: Arc<dyn EventSink>,
    endpoint: Endpoint,
    mode: NetworkMode,
    router: Mutex<Option<Router>>,
    group: GroupInfo,
    me: Mutex<DeviceInfo>,
    epoch: String,
    peers: Mutex<HashMap<String, Peer>>,
    /// Aplicar + versionar + repassar acontece em ordem, um de cada vez.
    apply_lock: Mutex<()>,
    pair_failures: Mutex<HashMap<String, (u32, i64)>>,
    sessions: AtomicU64,
}

struct SyncProtocol(Arc<Hub>);
struct PairProtocol(Arc<Hub>);

impl fmt::Debug for SyncProtocol {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("SyncProtocol")
    }
}
impl fmt::Debug for PairProtocol {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("PairProtocol")
    }
}

fn to_accept_error(e: anyhow::Error) -> AcceptError {
    AcceptError::from_boxed(e.into())
}

impl ProtocolHandler for SyncProtocol {
    async fn accept(&self, connection: Connection) -> Result<(), AcceptError> {
        self.0.clone().handle_sync(connection).await.map_err(to_accept_error)
    }
}

impl ProtocolHandler for PairProtocol {
    async fn accept(&self, connection: Connection) -> Result<(), AcceptError> {
        self.0.clone().handle_pair(connection).await.map_err(to_accept_error)
    }
}

impl Hub {
    pub(crate) async fn start(
        store: Arc<Store>,
        docs: Arc<DocStore>,
        sink: Arc<dyn EventSink>,
        secret: iroh::SecretKey,
        mode: NetworkMode,
        group: GroupInfo,
        me: DeviceInfo,
        epoch: String,
    ) -> Result<Arc<Hub>> {
        let endpoint = net::bind(secret, mode, true).await?;
        let hub = Arc::new(Hub {
            store,
            docs,
            sink,
            endpoint: endpoint.clone(),
            mode,
            router: Mutex::new(None),
            group,
            me: Mutex::new(me),
            epoch,
            peers: Mutex::new(HashMap::new()),
            apply_lock: Mutex::new(()),
            pair_failures: Mutex::new(HashMap::new()),
            sessions: AtomicU64::new(1),
        });
        let router = Router::builder(endpoint.clone())
            .accept(ALPN_SYNC, SyncProtocol(hub.clone()))
            .accept(ALPN_PAIR, PairProtocol(hub.clone()))
            .spawn();
        *lock(&hub.router) = Some(router);

        // Avisa a interface quando a central ganha/perde internet (relay).
        let weak: Weak<Hub> = Arc::downgrade(&hub);
        let ep = endpoint.clone();
        tokio::spawn(async move {
            let mut watcher = ep.home_relay_status();
            loop {
                let changed = ep.closed().run_until(watcher.updated()).await;
                match (changed, weak.upgrade()) {
                    (Some(Ok(_)), Some(hub)) => hub.emit_status(),
                    _ => break,
                }
            }
        });
        Ok(hub)
    }

    pub(crate) async fn shutdown(&self) {
        let router = lock(&self.router).take();
        let peers: Vec<Peer> = lock(&self.peers).drain().map(|(_, p)| p).collect();
        for p in peers {
            p.conn.close(0u32.into(), b"central fechando");
        }
        if let Some(router) = router {
            let _ = router.shutdown().await;
        }
        self.endpoint.close().await;
    }

    fn hub_person(&self) -> String {
        lock(&self.me).person_id.clone()
    }

    pub(crate) fn me(&self) -> DeviceInfo {
        lock(&self.me).clone()
    }

    pub(crate) fn group(&self) -> GroupInfo {
        self.group.clone()
    }

    // ------------------------------------------------------------ estado

    fn online(&self) -> bool {
        match self.mode {
            NetworkMode::LocalOnly(_) => true,
            NetworkMode::Internet => self
                .endpoint
                .home_relay_status()
                .get()
                .iter()
                .any(|s| s.is_connected()),
        }
    }

    pub(crate) fn status(&self) -> Status {
        let online_devices: Vec<String> = lock(&self.peers).keys().cloned().collect();
        Status {
            role: Role::Hub,
            connection: if self.online() {
                ConnState::Connected
            } else {
                ConnState::Offline
            },
            last_sync_at: None,
            online_devices,
            pending: 0,
            last_error: None,
        }
    }

    fn emit_status(&self) {
        self.sink.emit(Event::Status(self.status()));
    }

    pub(crate) fn people(&self) -> Result<Vec<PersonInfo>> {
        let online: Vec<String> = lock(&self.peers).keys().cloned().collect();
        let hub_id = lock(&self.me).id.clone();
        let devices = self.store.devices()?;
        let people = self
            .store
            .people()?
            .into_iter()
            .map(|p| PersonInfo {
                devices: devices
                    .iter()
                    .filter(|d| d.person_id == p.id && !d.revoked)
                    .map(|d| DeviceSummary {
                        id: d.id.clone(),
                        name: d.name.clone(),
                        online: d.id == hub_id || online.contains(&d.id),
                        last_seen: d.last_seen,
                        is_hub: d.is_hub,
                    })
                    .collect(),
                id: p.id,
                name: p.name,
            })
            .collect();
        Ok(people)
    }

    fn broadcast_members(&self) {
        let people = match self.people() {
            Ok(p) => p,
            Err(e) => {
                tracing::warn!("lista de pessoas: {e:#}");
                return;
            }
        };
        for p in lock(&self.peers).values() {
            let _ = p.tx.send(HubMsg::Members { people: people.clone() });
        }
        self.sink.emit(Event::Members { people });
    }

    // ------------------------------------------------------------ acesso

    fn docs_of_notebook(&self, nb: &str) -> Result<Vec<String>> {
        let mut out = vec![ids::notebook_doc(nb)];
        out.extend(self.docs.list(&ids::notes_prefix(nb))?);
        Ok(out)
    }

    fn can_access_doc(&self, person: &str, doc: &str) -> Result<bool> {
        let Some(nb) = ids::notebook_of(doc) else {
            return Ok(false);
        };
        Ok(match self.store.notebook(nb)? {
            Some(row) => acl::can_access(&row, person),
            None => false,
        })
    }

    fn manifest_for(&self, person: &str) -> Result<Vec<ManifestEntry>> {
        let mut out = Vec::new();
        for nb in self.store.notebooks()? {
            if !acl::can_access(&nb, person) {
                continue;
            }
            for doc in self.docs_of_notebook(&nb.id)? {
                if let Some(version) = self.store.doc_version(&doc)? {
                    out.push(ManifestEntry { doc, version });
                }
            }
        }
        Ok(out)
    }

    /// Documentos visíveis para a pessoa da central (para a interface do PC).
    pub(crate) fn visible_docs(&self, prefix: &str) -> Result<Vec<String>> {
        let me = self.hub_person();
        let mut out = Vec::new();
        for doc in self.docs.list(prefix)? {
            if !ids::is_synced(&doc) || self.can_access_doc(&me, &doc)? {
                out.push(doc);
            }
        }
        Ok(out)
    }

    // --------------------------------------------------------- aplicação

    /// Aplica uma atualização vinda de `origin` (aparelho) ou da própria
    /// central (`None`), dá uma nova versão e repassa a quem tem acesso.
    fn apply_and_broadcast(
        &self,
        origin: Option<&str>,
        person: &str,
        doc: &str,
        update: &[u8],
    ) -> Result<u64> {
        let _g = lock(&self.apply_lock);
        let nb_id = ids::notebook_of(doc)
            .ok_or_else(|| anyhow!("documento inválido"))?
            .to_string();
        let is_nb_doc = ids::is_notebook(doc);
        let before = self.store.notebook(&nb_id)?;
        match &before {
            None if !is_nb_doc => bail!("bloco não existe"),
            Some(row) if !acl::can_access(row, person) => bail!("sem acesso a este bloco"),
            _ => {}
        }
        let was_new = !self.docs.exists(doc)?;
        self.docs.apply(doc, update)?;
        let version = self.store.bump_doc_version(doc)?;

        let mut after = before.clone();
        if is_nb_doc {
            let mut row = before.clone().unwrap_or_else(|| NotebookRow {
                id: nb_id.clone(),
                owner: person.to_string(),
                shared_all: false,
                people: vec![],
            });
            let shared = self.docs.shared_with(doc)?;
            acl::apply_shared_with(&mut row, &shared);
            if Some(&row) != before.as_ref() {
                self.store.notebook_upsert(&row)?;
            }
            after = Some(row);
        }
        let after = after.ok_or_else(|| anyhow!("bloco não existe"))?;

        let hub_person = self.hub_person();
        let peers: Vec<(String, String, UnboundedSender<HubMsg>)> = lock(&self.peers)
            .iter()
            .map(|(id, p)| (id.clone(), p.person_id.clone(), p.tx.clone()))
            .collect();

        // Quem ganhou ou perdeu acesso com esta mudança?
        let access_changed = before.as_ref() != Some(&after);
        let nb_docs = if access_changed {
            self.docs_of_notebook(&nb_id)?
        } else {
            Vec::new()
        };
        for (device, peer_person, tx) in &peers {
            let had = before
                .as_ref()
                .map(|b| acl::can_access(b, peer_person))
                .unwrap_or(false);
            let has = acl::can_access(&after, peer_person);
            if had && !has {
                let _ = tx.send(HubMsg::DocsRemoved { docs: nb_docs.clone() });
                continue;
            }
            if Some(device.as_str()) == origin || !has {
                continue;
            }
            if !had && before.is_some() {
                // Acabou de ganhar acesso: pede sincronização de tudo do bloco.
                let entries = nb_docs
                    .iter()
                    .filter_map(|d| {
                        self.store
                            .doc_version(d)
                            .ok()
                            .flatten()
                            .map(|version| ManifestEntry { doc: d.clone(), version })
                    })
                    .collect();
                let _ = tx.send(HubMsg::Manifest { docs: entries, full: false });
                continue;
            }
            let _ = tx.send(HubMsg::Update {
                doc: doc.to_string(),
                update: update.to_vec(),
                version,
            });
        }

        // Interface do próprio PC.
        let hub_had = before
            .as_ref()
            .map(|b| acl::can_access(b, &hub_person))
            .unwrap_or(false);
        let hub_has = acl::can_access(&after, &hub_person);
        if origin.is_some() && hub_has {
            self.sink.emit(Event::DocUpdate {
                doc: doc.to_string(),
                update: B64.encode(update),
            });
            if was_new || !hub_had {
                let added = if !hub_had && before.is_some() {
                    nb_docs.clone()
                } else {
                    vec![doc.to_string()]
                };
                self.sink.emit(Event::DocsChanged { added, removed: vec![] });
            }
        } else if hub_had && !hub_has {
            self.sink.emit(Event::DocsChanged { added: vec![], removed: nb_docs });
        }
        Ok(version)
    }

    pub(crate) fn apply_local(&self, doc: &str, update: &[u8]) -> Result<()> {
        let me = self.hub_person();
        self.apply_and_broadcast(None, &me, doc, update).map(|_| ())
    }

    fn forward_awareness(&self, origin: Option<&str>, doc: &str, data: &[u8]) -> Result<()> {
        let Some(nb) = ids::notebook_of(doc) else {
            return Ok(());
        };
        let Some(row) = self.store.notebook(nb)? else {
            return Ok(());
        };
        for (device, p) in lock(&self.peers).iter() {
            if Some(device.as_str()) != origin && acl::can_access(&row, &p.person_id) {
                let _ = p.tx.send(HubMsg::Awareness { doc: doc.to_string(), data: data.to_vec() });
            }
        }
        if origin.is_some() && acl::can_access(&row, &self.hub_person()) {
            self.sink.emit(Event::Awareness { doc: doc.to_string(), data: B64.encode(data) });
        }
        Ok(())
    }

    pub(crate) fn send_awareness(&self, doc: &str, data: &[u8]) -> Result<()> {
        self.forward_awareness(None, doc, data)
    }

    /// Apaga documentos de vez. Bloco inteiro: só o dono ou a pessoa da central.
    fn delete_from(&self, person: &str, docs: &[String]) -> Result<()> {
        let _g = lock(&self.apply_lock);
        let hub_person = self.hub_person();
        for doc in docs {
            let Some(nb) = ids::notebook_of(doc) else { continue };
            let Some(row) = self.store.notebook(nb)? else { continue };
            if !acl::can_access(&row, person) {
                continue;
            }
            let removed: Vec<String> = if ids::is_notebook(doc) {
                if person != row.owner && person != hub_person {
                    continue;
                }
                let all = self.docs_of_notebook(nb)?;
                for d in &all {
                    self.docs.delete(d)?;
                }
                self.store.notebook_delete(nb)?;
                all
            } else {
                self.docs.delete(doc)?;
                vec![doc.clone()]
            };
            for p in lock(&self.peers).values() {
                if acl::can_access(&row, &p.person_id) {
                    let _ = p.tx.send(HubMsg::DocsRemoved { docs: removed.clone() });
                }
            }
            if acl::can_access(&row, &hub_person) {
                self.sink.emit(Event::DocsChanged { added: vec![], removed });
            }
        }
        Ok(())
    }

    pub(crate) fn delete_local(&self, docs: &[String]) -> Result<()> {
        let me = self.hub_person();
        self.delete_from(&me, docs)
    }

    // ----------------------------------------------- pessoas e aparelhos

    pub(crate) async fn create_invite(&self, who: InviteFor) -> Result<(String, i64, String)> {
        let now = now_ms();
        let (person_id, new_name, person_name) = match who {
            InviteFor::Existing(id) => {
                let p = self
                    .store
                    .person(&id)?
                    .ok_or_else(|| anyhow!("Pessoa não encontrada."))?;
                (Some(id), None, p.name)
            }
            InviteFor::New(name) => {
                let n = clean_name(&name, "Nova pessoa");
                (None, Some(n.clone()), n)
            }
        };
        let token = uuid::Uuid::new_v4().into_bytes().to_vec();
        debug_assert_eq!(token.len(), TOKEN_LEN);
        self.store.invites_purge(now)?;
        let expires_at = now + INVITE_TTL_MS;
        self.store
            .invite_insert(&token, person_id.as_deref(), new_name.as_deref(), expires_at)?;
        if self.mode == NetworkMode::Internet {
            // Espera um pouco para o endereço já incluir o relay.
            let _ = tokio::time::timeout(Duration::from_secs(4), self.endpoint.online()).await;
        }
        let addr = net::dial_addr(&self.endpoint, self.mode);
        let code = Invite::new(addr, token, self.group.name.clone()).encode()?;
        Ok((code, expires_at, person_name))
    }

    pub(crate) fn revoke_device(&self, device_id: &str) -> Result<()> {
        let d = self
            .store
            .device(device_id)?
            .ok_or_else(|| anyhow!("Aparelho não encontrado."))?;
        if d.is_hub {
            bail!("A central não pode ser removida.");
        }
        self.store.device_set_revoked(device_id, true)?;
        if let Some(peer) = lock(&self.peers).remove(device_id) {
            let _ = peer.tx.send(HubMsg::Revoked);
            let conn = peer.conn;
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_secs(1)).await;
                conn.close(2u32.into(), b"removido");
            });
        }
        self.broadcast_members();
        self.emit_status();
        Ok(())
    }

    pub(crate) fn rename_device(&self, device_id: &str, name: &str) -> Result<()> {
        self.store
            .device_rename(device_id, &clean_name(name, "Aparelho"))?;
        if lock(&self.me).id == device_id {
            lock(&self.me).name = clean_name(name, "Computador");
            self.store.kv_set_json(crate::node::K_ME, &self.me())?;
        }
        self.broadcast_members();
        Ok(())
    }

    pub(crate) fn rename_person(&self, person_id: &str, name: &str) -> Result<()> {
        let name = clean_name(name, "Pessoa");
        self.store.person_rename(person_id, &name)?;
        if lock(&self.me).person_id == person_id {
            lock(&self.me).person_name = name;
            self.store.kv_set_json(crate::node::K_ME, &self.me())?;
        }
        self.broadcast_members();
        Ok(())
    }

    // ----------------------------------------------------------- conexões

    fn pair(&self, remote: &str, req: PairRequest) -> Result<PairResponse> {
        let now = now_ms();
        {
            let mut fails = lock(&self.pair_failures);
            fails.retain(|_, (_, at)| now - *at < PAIR_FAILURE_WINDOW_MS);
            if let Some((n, _)) = fails.get(remote) {
                if *n >= MAX_PAIR_FAILURES {
                    return Ok(PairResponse::Err {
                        reason: "Muitas tentativas. Espere alguns minutos e gere um novo convite.".into(),
                    });
                }
            }
        }
        let fail = |reason: &str| {
            let mut fails = lock(&self.pair_failures);
            let e = fails.entry(remote.to_string()).or_insert((0, now));
            e.0 += 1;
            e.1 = now;
            PairResponse::Err { reason: reason.to_string() }
        };
        if req.proto != PROTO_VERSION {
            return Ok(PairResponse::Err {
                reason: "A versão do app é diferente da do computador. Atualize os dois.".into(),
            });
        }
        if req.token.len() != TOKEN_LEN {
            return Ok(fail("Convite inválido."));
        }
        let Some(invite) = self.store.invite_take(&req.token, now)? else {
            return Ok(fail(
                "Convite inválido, já usado ou expirado. Gere um novo no computador.",
            ));
        };
        let person_id = match invite.person_id {
            Some(p) => p,
            None => {
                let id = new_id();
                self.store.person_insert(&PersonRow {
                    id: id.clone(),
                    name: invite.new_person_name.unwrap_or_else(|| "Pessoa".into()),
                    created_at: now,
                })?;
                id
            }
        };
        let name = clean_name(&req.device_name, "Celular");
        self.store.device_upsert(&DeviceRow {
            id: remote.to_string(),
            person_id: person_id.clone(),
            name: name.clone(),
            added_at: now,
            last_seen: now,
            revoked: false,
            is_hub: false,
        })?;
        let person = self
            .store
            .person(&person_id)?
            .ok_or_else(|| anyhow!("pessoa sumiu"))?;
        let you = DeviceInfo {
            id: remote.to_string(),
            name,
            person_id,
            person_name: person.name,
        };
        self.sink.emit(Event::DeviceJoined { device: you.clone() });
        self.broadcast_members();
        Ok(PairResponse::Ok { group: self.group.clone(), you })
    }

    async fn handle_pair(self: Arc<Self>, conn: Connection) -> Result<()> {
        let remote = conn.remote_id().to_string();
        let (mut send, mut recv) = conn.accept_bi().await?;
        let req: PairRequest = tokio::time::timeout(HELLO_TIMEOUT, read_msg(&mut recv))
            .await
            .context("tempo esgotado no pareamento")??;
        let resp = self.pair(&remote, req)?;
        write_msg(&mut send, &resp).await?;
        send.finish()?;
        // Espera o outro lado ler e fechar.
        let _ = tokio::time::timeout(Duration::from_secs(5), conn.closed()).await;
        Ok(())
    }

    async fn handle_sync(self: Arc<Self>, conn: Connection) -> Result<()> {
        let device_id = conn.remote_id().to_string();
        let (mut send, mut recv) = conn.accept_bi().await?;
        let hello: ClientMsg = tokio::time::timeout(HELLO_TIMEOUT, read_msg(&mut recv))
            .await
            .context("tempo esgotado esperando Hello")??;
        let ClientMsg::Hello { proto, .. } = hello else {
            bail!("esperava Hello");
        };
        let device = match self.store.device(&device_id)? {
            None => {
                // Chave desconhecida: nem conversa.
                conn.close(1u32.into(), b"nao pareado");
                return Ok(());
            }
            Some(d) if d.revoked => {
                let _ = write_msg(&mut send, &HubMsg::Revoked).await;
                let _ = send.finish();
                let _ = tokio::time::timeout(Duration::from_secs(3), conn.closed()).await;
                return Ok(());
            }
            Some(d) => d,
        };
        if proto != PROTO_VERSION {
            conn.close(3u32.into(), b"versao diferente");
            return Ok(());
        }
        let person = self
            .store
            .person(&device.person_id)?
            .ok_or_else(|| anyhow!("pessoa do aparelho sumiu"))?;

        let (tx, mut rx) = unbounded_channel::<HubMsg>();
        let writer = tokio::spawn(async move {
            while let Some(msg) = rx.recv().await {
                if write_msg(&mut send, &msg).await.is_err() {
                    break;
                }
            }
            let _ = send.finish();
        });

        let session = self.sessions.fetch_add(1, Ordering::Relaxed);
        let you = DeviceInfo {
            id: device.id.clone(),
            name: device.name.clone(),
            person_id: person.id.clone(),
            person_name: person.name.clone(),
        };
        let _ = tx.send(HubMsg::Welcome {
            group: self.group.clone(),
            you,
            epoch: self.epoch.clone(),
        });
        let old = lock(&self.peers).insert(
            device_id.clone(),
            Peer {
                session,
                person_id: person.id.clone(),
                tx: tx.clone(),
                conn: conn.clone(),
            },
        );
        if let Some(old) = old {
            old.conn.close(4u32.into(), b"substituida");
        }
        self.store.device_touch(&device_id, now_ms())?;
        // A lista completa é montada sob o mesmo cadeado das atualizações,
        // para nenhuma versão escapar entre o manifesto e as mensagens ao vivo.
        {
            let _g = lock(&self.apply_lock);
            let docs = self.manifest_for(&person.id)?;
            let _ = tx.send(HubMsg::Manifest { docs, full: true });
        }
        self.broadcast_members();
        self.emit_status();

        let result = self
            .read_loop(&device_id, &person.id, &tx, &mut recv)
            .await;

        {
            let mut peers = lock(&self.peers);
            if peers.get(&device_id).map(|p| p.session) == Some(session) {
                peers.remove(&device_id);
            }
        }
        let _ = self.store.device_touch(&device_id, now_ms());
        drop(tx);
        // Dá um instante para as últimas mensagens saírem.
        let _ = tokio::time::timeout(Duration::from_secs(2), writer).await;
        self.broadcast_members();
        self.emit_status();
        result
    }

    async fn read_loop(
        &self,
        device_id: &str,
        person: &str,
        tx: &UnboundedSender<HubMsg>,
        recv: &mut iroh::endpoint::RecvStream,
    ) -> Result<()> {
        loop {
            let msg: ClientMsg = match tokio::time::timeout(IDLE_TIMEOUT, read_msg(recv)).await {
                Err(_) => bail!("aparelho parou de responder"),
                Ok(Err(e)) => return Err(e),
                Ok(Ok(m)) => m,
            };
            if !lock(&self.peers).contains_key(device_id) {
                // Removido (revogado) ou substituído por outra conexão.
                return Ok(());
            }
            self.handle_client_msg(device_id, person, tx, msg)?;
        }
    }

    fn handle_client_msg(
        &self,
        device_id: &str,
        person: &str,
        tx: &UnboundedSender<HubMsg>,
        msg: ClientMsg,
    ) -> Result<()> {
        match msg {
            ClientMsg::Ping => {
                let _ = tx.send(HubMsg::Pong);
            }
            ClientMsg::Hello { .. } => {}
            ClientMsg::SyncStep1 { doc, sv } => {
                if !self.can_access_doc(person, &doc)? {
                    let _ = tx.send(HubMsg::DocsRemoved { docs: vec![doc] });
                    return Ok(());
                }
                let _g = lock(&self.apply_lock);
                let update = self.docs.diff(&doc, &sv)?;
                let version = self.store.doc_version(&doc)?.unwrap_or(0);
                let _ = tx.send(HubMsg::SyncStep2 { doc: doc.clone(), update, version });
                let sv = self.docs.state_vector(&doc)?;
                let _ = tx.send(HubMsg::SyncStep1 { doc, sv });
            }
            ClientMsg::SyncStep2 { doc, update } => {
                if let Err(e) = self.apply_and_broadcast(Some(device_id), person, &doc, &update) {
                    tracing::warn!("sync de {device_id} em {doc} recusado: {e:#}");
                }
            }
            ClientMsg::Update { id, doc, update } => {
                match self.apply_and_broadcast(Some(device_id), person, &doc, &update) {
                    Ok(version) => {
                        let _ = tx.send(HubMsg::Ack { id, doc: Some(doc), version });
                    }
                    Err(e) => {
                        let _ = tx.send(HubMsg::Nack { id, reason: format!("{e:#}") });
                    }
                }
            }
            ClientMsg::Awareness { doc, data } => {
                if self.can_access_doc(person, &doc)? {
                    self.forward_awareness(Some(device_id), &doc, &data)?;
                }
            }
            ClientMsg::DeleteDocs { id, docs } => {
                self.delete_from(person, &docs)?;
                let _ = tx.send(HubMsg::Ack { id, doc: None, version: 0 });
            }
            ClientMsg::SetMyName { name } => {
                self.rename_person(person, &name)?;
            }
        }
        Ok(())
    }
}
