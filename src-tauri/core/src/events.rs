//! Eventos que o núcleo manda para a interface.

use serde::Serialize;

use crate::protocol::{DeviceInfo, PersonInfo};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Role {
    /// Ainda não está em nenhum grupo.
    None,
    /// Este aparelho é a central (PC).
    Hub,
    /// Membro (celular ou outro PC).
    Member,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ConnState {
    /// Sem conexão com a central (membro) / sem internet (central).
    Offline,
    Connecting,
    /// Conectado à central (membro) / alcançável pela internet (central).
    Connected,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub role: Role,
    pub connection: ConnState,
    /// Momento (ms) da última sincronização completa com a central.
    pub last_sync_at: Option<i64>,
    /// Central: ids dos aparelhos conectados agora.
    pub online_devices: Vec<String>,
    /// Edições locais ainda não confirmadas pela central.
    pub pending: usize,
    /// Mensagem curta do último erro de conexão, se houver.
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Event {
    Status(Status),
    /// Atualização vinda de outro aparelho (base64 do update Yjs v1).
    #[serde(rename_all = "camelCase")]
    DocUpdate { doc: String, update: String },
    #[serde(rename_all = "camelCase")]
    Awareness { doc: String, data: String },
    /// Documentos que apareceram/sumiram neste aparelho.
    #[serde(rename_all = "camelCase")]
    DocsChanged { added: Vec<String>, removed: Vec<String> },
    #[serde(rename_all = "camelCase")]
    Members { people: Vec<PersonInfo> },
    /// Um convite foi usado (só na central).
    #[serde(rename_all = "camelCase")]
    DeviceJoined { device: DeviceInfo },
    /// Este aparelho foi removido do grupo; os dados do grupo foram apagados.
    Revoked,
}

impl Event {
    /// Nome do evento para a interface (`nb://...`).
    pub fn name(&self) -> &'static str {
        match self {
            Event::Status(_) => "nb://status",
            Event::DocUpdate { .. } => "nb://doc-update",
            Event::Awareness { .. } => "nb://awareness",
            Event::DocsChanged { .. } => "nb://docs-changed",
            Event::Members { .. } => "nb://members",
            Event::DeviceJoined { .. } => "nb://device-joined",
            Event::Revoked => "nb://revoked",
        }
    }
}

pub trait EventSink: Send + Sync + 'static {
    fn emit(&self, event: Event);
}

/// Descarta tudo (útil em testes).
pub struct NullSink;

impl EventSink for NullSink {
    fn emit(&self, _event: Event) {}
}

/// Encaminha para um canal (testes / integração).
pub struct ChannelSink(pub tokio::sync::mpsc::UnboundedSender<Event>);

impl EventSink for ChannelSink {
    fn emit(&self, event: Event) {
        let _ = self.0.send(event);
    }
}
