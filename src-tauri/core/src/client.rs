//! Membro (celular): conecta na central, mantém a cópia local em dia e
//! envia as edições pela caixa de saída (só some dela com confirmação).

use std::{
    collections::HashSet,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, MutexGuard,
    },
    time::Duration,
};

use anyhow::{anyhow, bail, Result};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use iroh::{Endpoint, EndpointAddr};
use tokio::sync::{mpsc::unbounded_channel, mpsc::UnboundedSender, Notify};

use crate::{
    docs::DocStore,
    events::{ConnState, Event, EventSink, Role, Status},
    frame::{read_msg, write_msg},
    hub::IDLE_TIMEOUT,
    now_ms,
    protocol::{ClientMsg, DeviceInfo, GroupInfo, HubMsg, PersonInfo, ALPN_SYNC, PROTO_VERSION},
    store::{OutboxEntry, Store},
};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);
const WELCOME_TIMEOUT: Duration = Duration::from_secs(15);
const PING_EVERY: Duration = Duration::from_secs(10);
const BACKOFF_SECS: [u64; 5] = [1, 2, 5, 10, 30];

pub(crate) const K_LAST_SYNC: &str = "last_sync_at";
pub(crate) const K_HUB_EPOCH: &str = "hub_epoch";
pub(crate) const K_MEMBERS: &str = "members";

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

/// Atualização Yjs vazia (nenhuma estrutura, nenhuma exclusão).
fn is_empty_update(u: &[u8]) -> bool {
    u == [0, 0]
}

fn to_msg(id: i64, entry: OutboxEntry) -> ClientMsg {
    match entry {
        OutboxEntry::Update { doc, update } => ClientMsg::Update { id, doc, update },
        OutboxEntry::Delete { docs } => ClientMsg::DeleteDocs { id, docs },
    }
}

struct State {
    conn: ConnState,
    tx: Option<UnboundedSender<ClientMsg>>,
    last_error: Option<String>,
    last_sync_at: Option<i64>,
}

/// Estado de uma conexão (zera a cada reconexão).
#[derive(Default)]
struct Session {
    /// Docs com `SyncStep1` enviado e resposta ainda não recebida.
    pending_sync: HashSet<String>,
}

pub(crate) struct Client {
    store: Arc<Store>,
    docs: Arc<DocStore>,
    sink: Arc<dyn EventSink>,
    endpoint: Endpoint,
    hub_addr: EndpointAddr,
    app_version: String,
    state: Mutex<State>,
    nudge: Notify,
    stop: AtomicBool,
    stop_notify: Notify,
    revoked: AtomicBool,
}

impl Client {
    pub(crate) fn start(
        store: Arc<Store>,
        docs: Arc<DocStore>,
        sink: Arc<dyn EventSink>,
        endpoint: Endpoint,
        hub_addr: EndpointAddr,
        app_version: String,
    ) -> Arc<Client> {
        let last_sync_at = store
            .kv_get(K_LAST_SYNC)
            .ok()
            .flatten()
            .and_then(|b| <[u8; 8]>::try_from(b.as_slice()).ok())
            .map(i64::from_le_bytes);
        let client = Arc::new(Client {
            store,
            docs,
            sink,
            endpoint,
            hub_addr,
            app_version,
            state: Mutex::new(State {
                conn: ConnState::Connecting,
                tx: None,
                last_error: None,
                last_sync_at,
            }),
            nudge: Notify::new(),
            stop: AtomicBool::new(false),
            stop_notify: Notify::new(),
            revoked: AtomicBool::new(false),
        });
        tokio::spawn(client.clone().run());
        client
    }

    pub(crate) async fn shutdown(&self) {
        self.stop.store(true, Ordering::SeqCst);
        self.stop_notify.notify_waiters();
        self.nudge.notify_waiters();
        self.endpoint.close().await;
    }

    pub(crate) fn is_revoked(&self) -> bool {
        self.revoked.load(Ordering::SeqCst)
    }

    /// Tenta reconectar já (ex.: app voltou para a tela).
    pub(crate) fn nudge(&self) {
        self.nudge.notify_one();
    }

    pub(crate) fn status(&self) -> Status {
        let st = lock(&self.state);
        Status {
            role: Role::Member,
            connection: st.conn,
            last_sync_at: st.last_sync_at,
            online_devices: vec![],
            pending: self.store.outbox_len().unwrap_or(0),
            last_error: st.last_error.clone(),
        }
    }

    fn emit_status(&self) {
        self.sink.emit(Event::Status(self.status()));
    }

    fn set_conn(&self, conn: ConnState, error: Option<String>) {
        {
            let mut st = lock(&self.state);
            st.conn = conn;
            if error.is_some() || conn == ConnState::Connected {
                st.last_error = error;
            }
        }
        self.emit_status();
    }

    fn mark_synced(&self) {
        let now = now_ms();
        lock(&self.state).last_sync_at = Some(now);
    }

    fn persist_last_sync(&self) {
        if let Some(ts) = lock(&self.state).last_sync_at {
            let _ = self.store.kv_set(K_LAST_SYNC, &ts.to_le_bytes());
        }
    }

    /// Guarda na caixa de saída e envia se estiver conectado.
    pub(crate) fn enqueue(&self, entry: OutboxEntry) -> Result<()> {
        let id = self.store.outbox_push(&entry)?;
        let tx = lock(&self.state).tx.clone();
        if let Some(tx) = tx {
            let _ = tx.send(to_msg(id, entry));
        }
        Ok(())
    }

    /// Presença: só vale enquanto conectado; não é guardada.
    pub(crate) fn send_awareness(&self, doc: &str, data: Vec<u8>) {
        let tx = lock(&self.state).tx.clone();
        if let Some(tx) = tx {
            let _ = tx.send(ClientMsg::Awareness { doc: doc.to_string(), data });
        }
    }

    pub(crate) fn set_my_name(&self, name: &str) -> Result<()> {
        let tx = lock(&self.state).tx.clone();
        match tx {
            Some(tx) => {
                let _ = tx.send(ClientMsg::SetMyName { name: name.to_string() });
                Ok(())
            }
            None => bail!("Conecte-se ao computador para mudar o nome."),
        }
    }

    async fn run(self: Arc<Self>) {
        let mut attempt = 0usize;
        loop {
            if self.stop.load(Ordering::SeqCst) || self.is_revoked() {
                break;
            }
            self.set_conn(ConnState::Connecting, None);
            let (was_connected, result) = self.clone().session().await;
            self.persist_last_sync();
            if self.stop.load(Ordering::SeqCst) || self.is_revoked() {
                break;
            }
            let error = result.err().map(|e| friendly(&e));
            if let Some(e) = &error {
                tracing::info!("conexão com a central: {e}");
            }
            self.set_conn(ConnState::Offline, error);
            if was_connected {
                attempt = 0;
            }
            let wait = Duration::from_secs(BACKOFF_SECS[attempt.min(BACKOFF_SECS.len() - 1)]);
            attempt += 1;
            tokio::select! {
                _ = tokio::time::sleep(wait) => {}
                _ = self.nudge.notified() => { attempt = 0; }
                _ = self.stop_notify.notified() => break,
            }
        }
        {
            let mut st = lock(&self.state);
            st.conn = ConnState::Offline;
            st.tx = None;
        }
        self.emit_status();
    }

    /// Uma conexão do começo ao fim. Devolve se chegou a conectar.
    async fn session(self: Arc<Self>) -> (bool, Result<()>) {
        let conn = match tokio::time::timeout(
            CONNECT_TIMEOUT,
            self.endpoint.connect(self.hub_addr.clone(), ALPN_SYNC),
        )
        .await
        {
            Err(_) => return (false, Err(anyhow!("tempo esgotado ao conectar"))),
            Ok(Err(e)) => return (false, Err(anyhow!("não conectou: {e}"))),
            Ok(Ok(c)) => c,
        };
        let opened = async {
            let (mut send, mut recv) = conn.open_bi().await?;
            write_msg(
                &mut send,
                &ClientMsg::Hello { proto: PROTO_VERSION, app_version: self.app_version.clone() },
            )
            .await?;
            let first: HubMsg = tokio::time::timeout(WELCOME_TIMEOUT, read_msg(&mut recv))
                .await
                .map_err(|_| anyhow!("a central não respondeu"))?
                .map_err(|_| anyhow!("a central recusou a conexão"))?;
            Ok::<_, anyhow::Error>((send, recv, first))
        }
        .await;
        let (mut send, mut recv, first) = match opened {
            Ok(v) => v,
            Err(e) => {
                conn.close(0u32.into(), b"erro");
                return (false, Err(e));
            }
        };
        match first {
            HubMsg::Revoked => {
                self.handle_revoked();
                conn.close(0u32.into(), b"ok");
                return (true, Ok(()));
            }
            HubMsg::Welcome { group, you, epoch } => {
                if let Err(e) = self.on_welcome(group, you, epoch) {
                    conn.close(0u32.into(), b"erro");
                    return (false, Err(e));
                }
            }
            _ => {
                conn.close(0u32.into(), b"erro");
                return (false, Err(anyhow!("resposta inesperada da central")));
            }
        }

        let (tx, mut rx) = unbounded_channel::<ClientMsg>();
        let writer = tokio::spawn(async move {
            while let Some(msg) = rx.recv().await {
                if write_msg(&mut send, &msg).await.is_err() {
                    break;
                }
            }
            let _ = send.finish();
        });
        lock(&self.state).tx = Some(tx.clone());
        self.set_conn(ConnState::Connected, None);

        // Edições que ficaram pendentes (inclusive de conexões anteriores).
        match self.store.outbox_all() {
            Ok(items) => {
                for (id, entry) in items {
                    let _ = tx.send(to_msg(id, entry));
                }
            }
            Err(e) => tracing::warn!("caixa de saída: {e:#}"),
        }

        let ping_tx = tx.clone();
        let pinger = tokio::spawn(async move {
            loop {
                tokio::time::sleep(PING_EVERY).await;
                if ping_tx.send(ClientMsg::Ping).is_err() {
                    break;
                }
            }
        });

        let mut session = Session::default();
        let result: Result<()> = loop {
            match tokio::time::timeout(IDLE_TIMEOUT, read_msg::<_, HubMsg>(&mut recv)).await {
                Err(_) => break Err(anyhow!("a central parou de responder")),
                Ok(Err(e)) => break Err(e),
                Ok(Ok(msg)) => {
                    if let Err(e) = self.handle(msg, &tx, &mut session) {
                        break Err(e);
                    }
                    if self.is_revoked() {
                        break Ok(());
                    }
                }
            }
        };

        lock(&self.state).tx = None;
        pinger.abort();
        drop(tx);
        let _ = tokio::time::timeout(Duration::from_secs(1), writer).await;
        conn.close(0u32.into(), b"tchau");
        (true, result)
    }

    fn on_welcome(&self, group: GroupInfo, you: DeviceInfo, epoch: String) -> Result<()> {
        let stored: Option<GroupInfo> = self.store.kv_get_json(crate::node::K_GROUP)?;
        if let Some(g) = &stored {
            if g.hub_id != group.hub_id {
                bail!("a central respondeu com outra identidade");
            }
        }
        self.store.kv_set_json(crate::node::K_GROUP, &group)?;
        self.store.kv_set_json(crate::node::K_ME, &you)?;
        let old_epoch = self.store.kv_get(K_HUB_EPOCH)?;
        if old_epoch.as_deref() != Some(epoch.as_bytes()) {
            // Central recriada: esquece as versões e sincroniza tudo de novo.
            self.store.clear_doc_versions()?;
            self.store.kv_set(K_HUB_EPOCH, epoch.as_bytes())?;
        }
        Ok(())
    }

    fn handle(
        &self,
        msg: HubMsg,
        tx: &UnboundedSender<ClientMsg>,
        session: &mut Session,
    ) -> Result<()> {
        match msg {
            HubMsg::Welcome { .. } | HubMsg::Pong => {}
            HubMsg::Members { people } => self.on_members(people)?,
            HubMsg::Manifest { docs, full } => {
                if full {
                    let listed: HashSet<&str> = docs.iter().map(|e| e.doc.as_str()).collect();
                    let pending = self.store.outbox_docs()?;
                    let mut removed = Vec::new();
                    let mut local = self.docs.list("nb:")?;
                    local.extend(self.docs.list("note:")?);
                    for d in local {
                        if !listed.contains(d.as_str()) && !pending.contains(&d) {
                            self.docs.delete(&d)?;
                            removed.push(d);
                        }
                    }
                    if !removed.is_empty() {
                        self.sink.emit(Event::DocsChanged { added: vec![], removed });
                    }
                }
                for entry in docs {
                    let local = self.store.doc_version(&entry.doc)?;
                    if local != Some(entry.version) || !self.docs.exists(&entry.doc)? {
                        session.pending_sync.insert(entry.doc.clone());
                        let sv = self.docs.state_vector(&entry.doc)?;
                        let _ = tx.send(ClientMsg::SyncStep1 { doc: entry.doc, sv });
                    }
                }
                if session.pending_sync.is_empty() {
                    self.mark_synced();
                }
                self.emit_status();
            }
            HubMsg::SyncStep2 { doc, update, version } => {
                self.receive(&doc, &update)?;
                self.store.set_doc_version(&doc, version)?;
                session.pending_sync.remove(&doc);
                if session.pending_sync.is_empty() {
                    self.mark_synced();
                    self.emit_status();
                }
            }
            HubMsg::SyncStep1 { doc, sv } => {
                let diff = self.docs.diff(&doc, &sv)?;
                if !is_empty_update(&diff) {
                    let _ = tx.send(ClientMsg::SyncStep2 { doc, update: diff });
                }
            }
            HubMsg::Update { doc, update, version } => {
                self.receive(&doc, &update)?;
                if !session.pending_sync.contains(&doc) {
                    self.store.set_doc_version(&doc, version)?;
                }
                if session.pending_sync.is_empty() {
                    self.mark_synced();
                }
            }
            HubMsg::Ack { id, doc, version } => {
                self.store.outbox_remove(id)?;
                if let Some(doc) = doc {
                    if !session.pending_sync.contains(&doc) {
                        self.store.set_doc_version(&doc, version)?;
                    }
                }
                self.emit_status();
            }
            HubMsg::Nack { id, reason } => {
                tracing::warn!("central recusou a edição {id}: {reason}");
                self.store.outbox_remove(id)?;
                self.emit_status();
            }
            HubMsg::Awareness { doc, data } => {
                self.sink.emit(Event::Awareness { doc, data: B64.encode(data) });
            }
            HubMsg::DocsRemoved { docs } => {
                for d in &docs {
                    self.docs.delete(d)?;
                }
                self.sink.emit(Event::DocsChanged { added: vec![], removed: docs });
            }
            HubMsg::Revoked => self.handle_revoked(),
        }
        Ok(())
    }

    fn receive(&self, doc: &str, update: &[u8]) -> Result<()> {
        if !crate::ids::is_synced(doc) {
            bail!("a central enviou um documento inválido");
        }
        let is_new = !self.docs.exists(doc)?;
        if let Err(e) = self.docs.apply(doc, update) {
            tracing::warn!("atualização de {doc} ignorada: {e:#}");
            return Ok(());
        }
        self.sink.emit(Event::DocUpdate { doc: doc.to_string(), update: B64.encode(update) });
        if is_new {
            self.sink.emit(Event::DocsChanged { added: vec![doc.to_string()], removed: vec![] });
        }
        Ok(())
    }

    fn on_members(&self, people: Vec<PersonInfo>) -> Result<()> {
        self.store.kv_set_json(K_MEMBERS, &people)?;
        // Atualiza meu nome se mudou.
        if let Some(mut me) = self.store.kv_get_json::<DeviceInfo>(crate::node::K_ME)? {
            if let Some(p) = people.iter().find(|p| p.id == me.person_id) {
                if p.name != me.person_name {
                    me.person_name = p.name.clone();
                    self.store.kv_set_json(crate::node::K_ME, &me)?;
                }
            }
        }
        self.sink.emit(Event::Members { people });
        Ok(())
    }

    fn handle_revoked(&self) {
        self.revoked.store(true, Ordering::SeqCst);
        if let Err(e) = self.store.wipe_group() {
            tracing::warn!("apagando dados do grupo: {e:#}");
        }
        self.docs.clear_cache();
        lock(&self.state).tx = None;
        self.sink.emit(Event::Revoked);
    }
}

/// Mensagem curta para a interface.
fn friendly(e: &anyhow::Error) -> String {
    let s = format!("{e:#}");
    if s.contains("tempo esgotado") {
        "O computador não respondeu.".into()
    } else if s.contains("recusou") {
        "O computador recusou a conexão.".into()
    } else {
        "Sem conexão com o computador.".into()
    }
}
