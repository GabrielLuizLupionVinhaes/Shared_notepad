//! Criação do endpoint iroh (QUIC + TLS 1.3, autenticado por chave Ed25519).

use anyhow::Result;
use iroh::{
    address_lookup::{DnsAddressLookup, PkarrResolver},
    endpoint::{presets, PortmapperConfig},
    Endpoint, EndpointAddr, RelayMode, SecretKey, TransportAddr,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NetworkMode {
    /// Uso normal: relays públicos do iroh como reserva + descoberta por DNS.
    Internet,
    /// Testes: só 127.0.0.1 (porta dada; 0 = qualquer), sem relay e sem
    /// descoberta.
    LocalOnly(u16),
}

/// `publish`: a central publica a URL do seu relay no DNS do n0 (só a URL do
/// relay, nunca IPs) para os membros a encontrarem. Membros não publicam nada.
pub async fn bind(secret: SecretKey, mode: NetworkMode, publish: bool) -> Result<Endpoint> {
    let builder = match mode {
        NetworkMode::Internet => {
            let b = Endpoint::builder(presets::N0);
            if publish {
                b
            } else {
                b.clear_address_lookup()
                    .address_lookup(PkarrResolver::n0_dns())
                    .address_lookup(DnsAddressLookup::n0_dns())
            }
        }
        NetworkMode::LocalOnly(port) => {
            // Só a central usa a porta fixa; membros pegam qualquer uma.
            let port = if publish { port } else { 0 };
            Endpoint::builder(presets::Minimal)
                .relay_mode(RelayMode::Disabled)
                .clear_ip_transports()
                .bind_addr(std::net::SocketAddr::from(([127, 0, 0, 1], port)))?
        }
    };
    let endpoint = builder
        .secret_key(secret)
        // Nada de UPnP/NAT-PMP/PCP: nenhuma porta é aberta no roteador.
        .portmapper_config(PortmapperConfig::Disabled)
        .bind()
        .await?;
    Ok(endpoint)
}

/// Endereço para outros aparelhos discarem até nós.
pub fn dial_addr(endpoint: &Endpoint, mode: NetworkMode) -> EndpointAddr {
    match mode {
        NetworkMode::Internet => endpoint.addr(),
        NetworkMode::LocalOnly(_) => EndpointAddr::from_parts(
            endpoint.id(),
            endpoint.bound_sockets().into_iter().map(TransportAddr::Ip),
        ),
    }
}
