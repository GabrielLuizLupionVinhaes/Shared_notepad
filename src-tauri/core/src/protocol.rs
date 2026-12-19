//! Mensagens trocadas entre membro e central (codificadas com postcard).

use serde::{Deserialize, Serialize};

/// Versão do protocolo. Mudanças incompatíveis sobem este número.
pub const PROTO_VERSION: u32 = 1;

pub const ALPN_SYNC: &[u8] = b"nossobloco/sync/1";
pub const ALPN_PAIR: &[u8] = b"nossobloco/pair/1";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupInfo {
    pub id: String,
    pub name: String,
    /// Chave pública (id iroh) da central.
    pub hub_id: String,
}

/// Quem sou eu no grupo.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceInfo {
    pub id: String,
    pub name: String,
    pub person_id: String,
    pub person_name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceSummary {
    pub id: String,
    pub name: String,
    pub online: bool,
    pub last_seen: i64,
    pub is_hub: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonInfo {
    pub id: String,
    pub name: String,
    pub devices: Vec<DeviceSummary>,
}

/// Membro → central.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum ClientMsg {
    Hello { proto: u32, app_version: String },
    /// "Este é o meu vetor de estado; me mande o que falta."
    SyncStep1 { doc: String, sv: Vec<u8> },
    /// Resposta a um `SyncStep1` da central.
    SyncStep2 { doc: String, update: Vec<u8> },
    /// Edição local (sai da caixa de saída; a central responde `Ack`/`Nack`).
    Update { id: i64, doc: String, update: Vec<u8> },
    /// Presença ("quem está editando"). Não é guardada.
    Awareness { doc: String, data: Vec<u8> },
    /// Apagar documentos de vez (nota da lixeira, bloco inteiro).
    DeleteDocs { id: i64, docs: Vec<String> },
    SetMyName { name: String },
    Ping,
}

/// Entrada do manifesto: documento acessível e a versão dele na central.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ManifestEntry {
    pub doc: String,
    pub version: u64,
}

/// Central → membro.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum HubMsg {
    Welcome {
        group: GroupInfo,
        you: DeviceInfo,
        /// Muda se o banco da central for recriado: o membro refaz tudo.
        epoch: String,
    },
    Members { people: Vec<PersonInfo> },
    /// `full = true`: lista completa (o que não estiver nela deve sumir do membro).
    Manifest { docs: Vec<ManifestEntry>, full: bool },
    SyncStep1 { doc: String, sv: Vec<u8> },
    SyncStep2 { doc: String, update: Vec<u8>, version: u64 },
    Update { doc: String, update: Vec<u8>, version: u64 },
    Ack { id: i64, doc: Option<String>, version: u64 },
    Nack { id: i64, reason: String },
    Awareness { doc: String, data: Vec<u8> },
    DocsRemoved { docs: Vec<String> },
    /// Este aparelho foi removido do grupo.
    Revoked,
    Pong,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PairRequest {
    pub proto: u32,
    pub token: Vec<u8>,
    pub device_name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum PairResponse {
    Ok { group: GroupInfo, you: DeviceInfo },
    Err { reason: String },
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_postcard() {
        let msgs = vec![
            ClientMsg::Hello { proto: PROTO_VERSION, app_version: "1.0.0".into() },
            ClientMsg::Update { id: 7, doc: "nb:a".into(), update: vec![1, 2, 3] },
            ClientMsg::Ping,
        ];
        for m in msgs {
            let bytes = postcard::to_stdvec(&m).unwrap();
            assert_eq!(postcard::from_bytes::<ClientMsg>(&bytes).unwrap(), m);
        }
        let h = HubMsg::Manifest {
            docs: vec![ManifestEntry { doc: "nb:a".into(), version: 3 }],
            full: true,
        };
        let bytes = postcard::to_stdvec(&h).unwrap();
        assert_eq!(postcard::from_bytes::<HubMsg>(&bytes).unwrap(), h);
    }
}
