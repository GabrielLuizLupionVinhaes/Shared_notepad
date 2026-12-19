//! O aparelho: decide se é central, membro ou ainda sem grupo, e expõe as
//! operações usadas pela interface.

use std::{
    path::PathBuf,
    sync::{Arc, Mutex, MutexGuard},
    time::Duration,
};

use anyhow::{anyhow, bail, Context, Result};
use iroh::{EndpointAddr, SecretKey};
use serde::{Deserialize, Serialize};

use crate::{
    client::{Client, K_MEMBERS},
    docs::DocStore,
    events::{ConnState, Event, EventSink, Role, Status},
    frame::{read_msg, write_msg},
    hub::{clean_name, Hub, InviteFor},
    ids,
    invite::Invite,
    net, new_id, now_ms,
    protocol::{
        DeviceInfo, GroupInfo, PairRequest, PairResponse, PersonInfo, ALPN_PAIR, PROTO_VERSION,
    },
    store::{DeviceRow, OutboxEntry, PersonRow, Store},
    text,
};

pub use crate::net::NetworkMode;

pub(crate) const K_SECRET: &str = "secret";
pub(crate) const K_ROLE: &str = "role";
pub(crate) const K_GROUP: &str = "group";
pub(crate) const K_ME: &str = "me";
pub(crate) const K_HUB_ADDR: &str = "hub_addr";
pub(crate) const K_EPOCH: &str = "epoch";

const PAIR_CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
const PAIR_RESPONSE_TIMEOUT: Duration = Duration::from_secs(15);
const MAX_SEARCH_HITS: usize = 50;

pub struct NodeConfig {
    pub data_dir: PathBuf,
    pub network: NetworkMode,
    pub app_version: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub role: Role,
    pub group: Option<GroupInfo>,
    pub me: Option<DeviceInfo>,
    pub device_id: String,
    pub app_version: String,
}

/// Para quem é o convite.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", content = "value", rename_all = "camelCase")]
pub enum InvitePerson {
    /// Mais um aparelho de uma pessoa que já está no grupo (id da pessoa).
    Existing(String),
    /// Pessoa nova (nome).
    New(String),
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InviteInfo {
    pub code: String,
    pub expires_at: i64,
    pub person_name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub doc: String,
    pub snippet: String,
}

enum Runtime {
    None,
    Hub(Arc<Hub>),
    Client(Arc<Client>),
}

pub struct Node {
    cfg: NodeConfig,
    store: Arc<Store>,
    docs: Arc<DocStore>,
    sink: Arc<dyn EventSink>,
    runtime: Mutex<Runtime>,
    /// Evita criar/entrar em grupo duas vezes ao mesmo tempo.
    busy: tokio::sync::Mutex<()>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

impl Node {
    pub async fn start(cfg: NodeConfig, sink: Arc<dyn EventSink>) -> Result<Arc<Node>> {
        let store = Arc::new(Store::open(&cfg.data_dir.join("nosso-bloco.db"))?);
        let docs = Arc::new(DocStore::new(store.clone()));
        let node = Arc::new(Node {
            cfg,
            store,
            docs,
            sink,
            runtime: Mutex::new(Runtime::None),
            busy: tokio::sync::Mutex::new(()),
        });
        match node.stored_role()? {
            Role::Hub => node.start_hub().await?,
            Role::Member => node.start_client(None).await?,
            Role::None => {}
        }
        Ok(node)
    }

    pub async fn shutdown(&self) {
        let rt = std::mem::replace(&mut *lock(&self.runtime), Runtime::None);
        match rt {
            Runtime::Hub(h) => h.shutdown().await,
            Runtime::Client(c) => c.shutdown().await,
            Runtime::None => {}
        }
    }

    fn secret(&self) -> Result<SecretKey> {
        if let Some(bytes) = self.store.kv_get(K_SECRET)? {
            if let Ok(arr) = <[u8; 32]>::try_from(bytes.as_slice()) {
                return Ok(SecretKey::from_bytes(&arr));
            }
        }
        let key = SecretKey::generate();
        self.store.kv_set(K_SECRET, &key.to_bytes())?;
        Ok(key)
    }

    fn stored_role(&self) -> Result<Role> {
        Ok(match self.store.kv_get(K_ROLE)?.as_deref() {
            Some(b"hub") => Role::Hub,
            Some(b"member") => Role::Member,
            _ => Role::None,
        })
    }

    fn hub(&self) -> Option<Arc<Hub>> {
        match &*lock(&self.runtime) {
            Runtime::Hub(h) => Some(h.clone()),
            _ => None,
        }
    }

    fn client(&self) -> Option<Arc<Client>> {
        match &*lock(&self.runtime) {
            Runtime::Client(c) if !c.is_revoked() => Some(c.clone()),
            _ => None,
        }
    }

    async fn start_hub(&self) -> Result<()> {
        let group: GroupInfo = self
            .store
            .kv_get_json(K_GROUP)?
            .ok_or_else(|| anyhow!("grupo não encontrado"))?;
        let me: DeviceInfo = self
            .store
            .kv_get_json(K_ME)?
            .ok_or_else(|| anyhow!("aparelho não encontrado"))?;
        let epoch = match self.store.kv_get(K_EPOCH)? {
            Some(e) => String::from_utf8_lossy(&e).to_string(),
            None => {
                let e = new_id();
                self.store.kv_set(K_EPOCH, e.as_bytes())?;
                e
            }
        };
        let hub = Hub::start(
            self.store.clone(),
            self.docs.clone(),
            self.sink.clone(),
            self.secret()?,
            self.cfg.network,
            group,
            me,
            epoch,
        )
        .await?;
        *lock(&self.runtime) = Runtime::Hub(hub);
        self.emit_status();
        Ok(())
    }

    async fn start_client(&self, endpoint: Option<iroh::Endpoint>) -> Result<()> {
        let hub_addr: EndpointAddr = self
            .store
            .kv_get_json(K_HUB_ADDR)?
            .ok_or_else(|| anyhow!("endereço da central não encontrado"))?;
        let endpoint = match endpoint {
            Some(e) => e,
            None => net::bind(self.secret()?, self.cfg.network, false).await?,
        };
        let client = Client::start(
            self.store.clone(),
            self.docs.clone(),
            self.sink.clone(),
            endpoint,
            hub_addr,
            self.cfg.app_version.clone(),
        );
        *lock(&self.runtime) = Runtime::Client(client);
        Ok(())
    }

    // ------------------------------------------------------------ informação

    pub fn role(&self) -> Role {
        match &*lock(&self.runtime) {
            Runtime::Hub(_) => Role::Hub,
            Runtime::Client(c) if !c.is_revoked() => Role::Member,
            _ => Role::None,
        }
    }

    pub fn device_id(&self) -> Result<String> {
        Ok(self.secret()?.public().to_string())
    }

    pub fn app_info(&self) -> Result<AppInfo> {
        let role = self.role();
        let (group, me) = if role == Role::None {
            (None, None)
        } else {
            (self.store.kv_get_json(K_GROUP)?, self.store.kv_get_json(K_ME)?)
        };
        Ok(AppInfo {
            role,
            group,
            me,
            device_id: self.device_id()?,
            app_version: self.cfg.app_version.clone(),
        })
    }

    pub fn status(&self) -> Status {
        if let Some(h) = self.hub() {
            return h.status();
        }
        if let Some(c) = self.client() {
            return c.status();
        }
        Status {
            role: Role::None,
            connection: ConnState::Offline,
            last_sync_at: None,
            online_devices: vec![],
            pending: 0,
            last_error: None,
        }
    }

    fn emit_status(&self) {
        self.sink.emit(Event::Status(self.status()));
    }

    pub fn members(&self) -> Result<Vec<PersonInfo>> {
        if let Some(h) = self.hub() {
            return h.people();
        }
        Ok(self.store.kv_get_json(K_MEMBERS)?.unwrap_or_default())
    }

    // ------------------------------------------------------------ grupo

    /// Este aparelho vira a central de um grupo novo.
    pub async fn create_group(
        &self,
        group_name: &str,
        person_name: &str,
        device_name: &str,
    ) -> Result<AppInfo> {
        let _busy = self.busy.lock().await;
        if self.role() != Role::None {
            bail!("Este aparelho já está em um grupo.");
        }
        let now = now_ms();
        let secret = self.secret()?;
        let hub_id = secret.public().to_string();
        let person = PersonRow {
            id: new_id(),
            name: clean_name(person_name, "Eu"),
            created_at: now,
        };
        self.store.person_insert(&person)?;
        let device_name = clean_name(device_name, "Computador");
        self.store.device_upsert(&DeviceRow {
            id: hub_id.clone(),
            person_id: person.id.clone(),
            name: device_name.clone(),
            added_at: now,
            last_seen: now,
            revoked: false,
            is_hub: true,
        })?;
        let group = GroupInfo {
            id: new_id(),
            name: clean_name(group_name, "Nosso grupo"),
            hub_id: hub_id.clone(),
        };
        let me = DeviceInfo {
            id: hub_id,
            name: device_name,
            person_id: person.id,
            person_name: person.name,
        };
        self.store.kv_set_json(K_GROUP, &group)?;
        self.store.kv_set_json(K_ME, &me)?;
        self.store.kv_set(K_EPOCH, new_id().as_bytes())?;
        self.store.kv_set(K_ROLE, b"hub")?;
        if let Err(e) = self.start_hub().await {
            self.store.wipe_group()?;
            return Err(e.context("Não foi possível criar o grupo neste computador."));
        }
        self.app_info()
    }

    /// Entra no grupo usando o código de convite gerado na central.
    pub async fn join_group(&self, code: &str, device_name: &str) -> Result<AppInfo> {
        let _busy = self.busy.lock().await;
        if self.role() != Role::None {
            bail!("Este aparelho já está em um grupo.");
        }
        let invite = Invite::decode(code)?;
        let endpoint = net::bind(self.secret()?, self.cfg.network, false).await?;
        let attempt = async {
            let conn = tokio::time::timeout(
                PAIR_CONNECT_TIMEOUT,
                endpoint.connect(invite.hub.clone(), ALPN_PAIR),
            )
            .await
            .map_err(|_| {
                anyhow!("Não consegui falar com o computador. Ele está ligado, com o Nosso Bloco aberto e com internet?")
            })?
            .map_err(|e| anyhow!("Não consegui falar com o computador ({e})."))?;
            let (mut send, mut recv) = conn.open_bi().await?;
            write_msg(
                &mut send,
                &PairRequest {
                    proto: PROTO_VERSION,
                    token: invite.token.clone(),
                    device_name: clean_name(device_name, "Celular"),
                },
            )
            .await?;
            let resp: PairResponse = tokio::time::timeout(PAIR_RESPONSE_TIMEOUT, read_msg(&mut recv))
                .await
                .map_err(|_| anyhow!("O computador não respondeu ao convite."))??;
            conn.close(0u32.into(), b"ok");
            Ok::<_, anyhow::Error>(resp)
        }
        .await;
        let resp = match attempt {
            Ok(r) => r,
            Err(e) => {
                endpoint.close().await;
                return Err(e);
            }
        };
        match resp {
            PairResponse::Err { reason } => {
                endpoint.close().await;
                bail!(reason)
            }
            PairResponse::Ok { group, you } => {
                if group.hub_id != invite.hub.id.to_string() {
                    endpoint.close().await;
                    bail!("O convite não confere com o computador que respondeu.");
                }
                self.store.kv_set_json(K_GROUP, &group)?;
                self.store.kv_set_json(K_ME, &you)?;
                self.store.kv_set_json(K_HUB_ADDR, &invite.hub)?;
                self.store.kv_set(K_ROLE, b"member")?;
                self.start_client(Some(endpoint)).await?;
                self.app_info()
            }
        }
    }

    /// Sai do grupo (membro) ou desfaz o grupo (central). Apaga os dados do
    /// grupo deste aparelho; blocos particulares continuam.
    pub async fn leave_group(&self) -> Result<()> {
        let _busy = self.busy.lock().await;
        self.shutdown().await;
        self.store.wipe_group()?;
        self.docs.clear_cache();
        // Nova identidade para um eventual próximo grupo.
        let key = SecretKey::generate();
        self.store.kv_set(K_SECRET, &key.to_bytes())?;
        self.emit_status();
        Ok(())
    }

    // ------------------------------------------------------- documentos

    pub fn load_doc(&self, doc: &str) -> Result<Vec<u8>> {
        ids::parse(doc).context("id de documento inválido")?;
        self.docs.state(doc)
    }

    pub fn list_docs(&self, prefix: &str) -> Result<Vec<String>> {
        if let Some(h) = self.hub() {
            return h.visible_docs(prefix);
        }
        self.docs.list(prefix)
    }

    /// Edição feita neste aparelho.
    pub fn apply_local(&self, doc: &str, update: &[u8]) -> Result<()> {
        ids::parse(doc).context("id de documento inválido")?;
        if !ids::is_synced(doc) {
            return self.docs.apply(doc, update);
        }
        if let Some(h) = self.hub() {
            return h.apply_local(doc, update);
        }
        if let Some(c) = self.client() {
            self.docs.apply(doc, update)?;
            return c.enqueue(OutboxEntry::Update {
                doc: doc.to_string(),
                update: update.to_vec(),
            });
        }
        bail!("Este aparelho não está em um grupo.")
    }

    pub fn send_awareness(&self, doc: &str, data: Vec<u8>) -> Result<()> {
        if !ids::is_synced(doc) {
            return Ok(());
        }
        if let Some(h) = self.hub() {
            return h.send_awareness(doc, &data);
        }
        if let Some(c) = self.client() {
            c.send_awareness(doc, data);
        }
        Ok(())
    }

    /// Apaga de vez. Para um bloco (`nb:`/`lnb:`), leva junto as notas dele.
    pub fn delete_docs(&self, docs: Vec<String>) -> Result<()> {
        let mut local = Vec::new();
        let mut shared = Vec::new();
        for d in docs {
            match ids::parse(&d) {
                Some(ids::DocKind::LocalNotebook { nb }) => {
                    local.extend(self.docs.list(&format!("lnote:{nb}:"))?);
                    local.push(d.clone());
                }
                Some(ids::DocKind::LocalNote { .. }) => local.push(d.clone()),
                Some(_) => shared.push(d),
                None => bail!("id de documento inválido"),
            }
        }
        for d in &local {
            self.docs.delete(d)?;
        }
        if !local.is_empty() {
            self.sink.emit(Event::DocsChanged { added: vec![], removed: local });
        }
        if shared.is_empty() {
            return Ok(());
        }
        if let Some(h) = self.hub() {
            return h.delete_local(&shared);
        }
        if let Some(c) = self.client() {
            let mut removed = Vec::new();
            for d in &shared {
                if let Some(ids::DocKind::Notebook { nb }) = ids::parse(d) {
                    removed.extend(self.docs.list(&ids::notes_prefix(nb))?);
                }
                removed.push(d.clone());
            }
            for d in &removed {
                self.docs.delete(d)?;
            }
            c.enqueue(OutboxEntry::Delete { docs: shared })?;
            self.sink.emit(Event::DocsChanged { added: vec![], removed });
            return Ok(());
        }
        bail!("Este aparelho não está em um grupo.")
    }

    /// Busca no texto das notas (sem diferenciar acento e maiúsculas).
    pub fn search(&self, query: &str) -> Result<Vec<SearchHit>> {
        let q = query.trim();
        if q.is_empty() {
            return Ok(vec![]);
        }
        let mut docs = self.list_docs("note:")?;
        docs.extend(self.docs.list("lnote:")?);
        let mut hits = Vec::new();
        for doc in docs {
            let body = match self.docs.note_text(&doc) {
                Ok(t) => t,
                Err(_) => continue,
            };
            if let Some(snippet) = text::snippet(&body, q, 40) {
                hits.push(SearchHit { doc, snippet });
                if hits.len() >= MAX_SEARCH_HITS {
                    break;
                }
            }
        }
        Ok(hits)
    }

    pub fn nudge(&self) {
        if let Some(c) = self.client() {
            c.nudge();
        }
    }

    // ------------------------------------------- pessoas e aparelhos

    pub async fn create_invite(&self, person: InvitePerson) -> Result<InviteInfo> {
        let hub = self
            .hub()
            .ok_or_else(|| anyhow!("Só o computador central pode convidar."))?;
        let who = match person {
            InvitePerson::Existing(id) => InviteFor::Existing(id),
            InvitePerson::New(name) => InviteFor::New(name),
        };
        let (code, expires_at, person_name) = hub.create_invite(who).await?;
        Ok(InviteInfo { code, expires_at, person_name })
    }

    pub fn revoke_device(&self, device_id: &str) -> Result<()> {
        self.hub()
            .ok_or_else(|| anyhow!("Só o computador central pode remover aparelhos."))?
            .revoke_device(device_id)
    }

    pub fn rename_device(&self, device_id: &str, name: &str) -> Result<()> {
        self.hub()
            .ok_or_else(|| anyhow!("Só o computador central pode renomear aparelhos."))?
            .rename_device(device_id, name)
    }

    pub fn rename_person(&self, person_id: &str, name: &str) -> Result<()> {
        self.hub()
            .ok_or_else(|| anyhow!("Só o computador central pode renomear pessoas."))?
            .rename_person(person_id, name)
    }

    /// Muda o nome da pessoa deste aparelho.
    pub fn set_my_name(&self, name: &str) -> Result<()> {
        if let Some(h) = self.hub() {
            let me = h.me();
            return h.rename_person(&me.person_id, name);
        }
        if let Some(c) = self.client() {
            return c.set_my_name(name);
        }
        bail!("Este aparelho não está em um grupo.")
    }

    /// Para testes: endereço de discagem da central.
    #[doc(hidden)]
    pub fn debug_group(&self) -> Option<GroupInfo> {
        self.store.kv_get_json(K_GROUP).ok().flatten()
    }
}
