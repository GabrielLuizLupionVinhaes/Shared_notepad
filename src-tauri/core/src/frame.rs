//! Quadros: `u32` (little-endian) com o tamanho + mensagem postcard.

use anyhow::{bail, Result};
use serde::{de::DeserializeOwned, Serialize};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

/// Maior quadro aceito (16 MiB).
pub const MAX_FRAME: usize = 16 * 1024 * 1024;

pub async fn write_msg<W, T>(w: &mut W, msg: &T) -> Result<()>
where
    W: AsyncWrite + Unpin,
    T: Serialize,
{
    let body = postcard::to_stdvec(msg)?;
    if body.len() > MAX_FRAME {
        bail!("mensagem grande demais ({} bytes)", body.len());
    }
    let mut buf = Vec::with_capacity(4 + body.len());
    buf.extend_from_slice(&(body.len() as u32).to_le_bytes());
    buf.extend_from_slice(&body);
    AsyncWriteExt::write_all(w, &buf).await?;
    Ok(())
}

pub async fn read_msg<R, T>(r: &mut R) -> Result<T>
where
    R: AsyncRead + Unpin,
    T: DeserializeOwned,
{
    let mut len = [0u8; 4];
    AsyncReadExt::read_exact(r, &mut len).await?;
    let n = u32::from_le_bytes(len) as usize;
    if n > MAX_FRAME {
        bail!("quadro grande demais ({n} bytes)");
    }
    let mut body = vec![0u8; n];
    AsyncReadExt::read_exact(r, &mut body).await?;
    Ok(postcard::from_bytes(&body)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::ClientMsg;

    #[tokio::test]
    async fn roundtrip_over_pipe() {
        let (mut a, mut b) = tokio::io::duplex(1024);
        let msg = ClientMsg::Update { id: 1, doc: "nb:x".into(), update: vec![9; 100] };
        write_msg(&mut a, &msg).await.unwrap();
        write_msg(&mut a, &ClientMsg::Ping).await.unwrap();
        let got: ClientMsg = read_msg(&mut b).await.unwrap();
        assert_eq!(got, msg);
        let got: ClientMsg = read_msg(&mut b).await.unwrap();
        assert_eq!(got, ClientMsg::Ping);
    }

    #[tokio::test]
    async fn rejects_oversized_frame_header() {
        let (mut a, mut b) = tokio::io::duplex(64);
        AsyncWriteExt::write_all(&mut a, &((MAX_FRAME as u32) + 1).to_le_bytes())
            .await
            .unwrap();
        let res: Result<ClientMsg> = read_msg(&mut b).await;
        assert!(res.is_err());
    }
}
