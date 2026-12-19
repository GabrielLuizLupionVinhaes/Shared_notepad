//! Código de convite: `NB1-` + base64url(postcard(Invite)).
//!
//! Leva o endereço da central (chave pública + relay + alguns IPs locais) e um
//! token aleatório de uso único.

use anyhow::{anyhow, bail, Context, Result};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use iroh::{EndpointAddr, TransportAddr};
use serde::{Deserialize, Serialize};

pub const PREFIX: &str = "NB1-";
pub const TOKEN_LEN: usize = 16;
/// No máximo quantos IPs diretos vão no convite (QR menor).
const MAX_IPS: usize = 4;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Invite {
    pub hub: EndpointAddr,
    pub token: Vec<u8>,
    pub group: String,
}

impl Invite {
    pub fn new(hub: EndpointAddr, token: Vec<u8>, group: String) -> Self {
        Self {
            hub: trim_addr(hub),
            token,
            group,
        }
    }

    pub fn encode(&self) -> Result<String> {
        let bytes = postcard::to_stdvec(self)?;
        Ok(format!("{PREFIX}{}", URL_SAFE_NO_PAD.encode(bytes)))
    }

    pub fn decode(code: &str) -> Result<Self> {
        // Aceita espaços/quebras de linha vindos de copiar e colar.
        let cleaned: String = code.chars().filter(|c| !c.is_whitespace()).collect();
        let body = cleaned
            .strip_prefix(PREFIX)
            .ok_or_else(|| anyhow!("Este não parece um código do Nosso Bloco."))?;
        let bytes = URL_SAFE_NO_PAD
            .decode(body)
            .context("Código incompleto ou alterado.")?;
        let invite: Invite =
            postcard::from_bytes(&bytes).context("Código incompleto ou alterado.")?;
        if invite.token.len() != TOKEN_LEN {
            bail!("Código incompleto ou alterado.");
        }
        Ok(invite)
    }
}

/// Mantém o relay e poucos IPs (prefere IPv4 de rede local).
fn trim_addr(addr: EndpointAddr) -> EndpointAddr {
    let mut relays: Vec<TransportAddr> = Vec::new();
    let mut ips: Vec<std::net::SocketAddr> = Vec::new();
    for a in addr.addrs.iter() {
        match a {
            TransportAddr::Relay(_) => relays.push(a.clone()),
            TransportAddr::Ip(sa) => ips.push(*sa),
            _ => {}
        }
    }
    ips.sort_by_key(|sa| match sa.ip() {
        std::net::IpAddr::V4(v4) if v4.is_private() => 0,
        std::net::IpAddr::V4(v4) if v4.is_loopback() => 3,
        std::net::IpAddr::V4(_) => 1,
        std::net::IpAddr::V6(_) => 2,
    });
    ips.truncate(MAX_IPS);
    EndpointAddr::from_parts(
        addr.id,
        relays.into_iter().chain(ips.into_iter().map(TransportAddr::Ip)),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use iroh::SecretKey;

    fn sample() -> Invite {
        let id = SecretKey::generate().public();
        let addr = EndpointAddr::new(id)
            .with_ip_addr("192.168.0.10:4433".parse().unwrap())
            .with_ip_addr("10.0.0.2:4433".parse().unwrap());
        Invite::new(addr, vec![7u8; TOKEN_LEN], "Casa".into())
    }

    #[test]
    fn roundtrip() {
        let inv = sample();
        let code = inv.encode().unwrap();
        assert!(code.starts_with(PREFIX));
        assert_eq!(Invite::decode(&code).unwrap(), inv);
        // Copiar e colar com quebra de linha no meio.
        let mid = code.len() / 2;
        let broken = format!("{}\n {}", &code[..mid], &code[mid..]);
        assert_eq!(Invite::decode(&broken).unwrap(), inv);
    }

    #[test]
    fn rejects_tampered() {
        let code = sample().encode().unwrap();
        assert!(Invite::decode("oi").is_err());
        assert!(Invite::decode(&code[..code.len() - 10]).is_err());
        let mut chars: Vec<char> = code.chars().collect();
        let i = chars.len() - 3;
        chars[i] = if chars[i] == 'A' { 'B' } else { 'A' };
        let altered: String = chars.into_iter().collect();
        // Pode até decodificar, mas nunca para o mesmo convite.
        if let Ok(inv) = Invite::decode(&altered) {
            assert_ne!(inv, sample());
        }
    }

    #[test]
    fn keeps_at_most_four_ips() {
        let id = SecretKey::generate().public();
        let mut addr = EndpointAddr::new(id);
        for i in 0..10u8 {
            addr = addr.with_ip_addr(format!("192.168.1.{i}:1000").parse().unwrap());
        }
        let inv = Invite::new(addr, vec![1; TOKEN_LEN], "x".into());
        assert_eq!(inv.hub.ip_addrs().count(), 4);
    }
}
