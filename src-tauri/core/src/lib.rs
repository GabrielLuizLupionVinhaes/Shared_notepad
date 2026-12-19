//! Núcleo do Nosso Bloco.
//!
//! - [`store`]: banco SQLite local (documentos, caixa de saída, pessoas, convites).
//! - [`docs`]: documentos CRDT (yrs) persistidos no banco.
//! - [`protocol`] / [`frame`]: mensagens trocadas entre aparelhos.
//! - [`invite`]: códigos de convite (QR / texto).
//! - [`node`]: o aparelho em si — central (hub) ou membro (cliente).

pub mod acl;
mod client;
pub mod docs;
pub mod events;
pub mod frame;
mod hub;
pub mod ids;
pub mod invite;
pub mod net;
pub mod node;
pub mod protocol;
pub mod store;
pub mod text;

pub use events::{ConnState, Event, EventSink, Role, Status};
pub use node::{AppInfo, InviteInfo, InvitePerson, NetworkMode, Node, NodeConfig, SearchHit};
pub use protocol::{DeviceInfo, DeviceSummary, GroupInfo, PersonInfo};

/// Milissegundos desde a época Unix.
pub fn now_ms() -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Identificador aleatório curto (UUID v4 sem hífens).
pub fn new_id() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}
