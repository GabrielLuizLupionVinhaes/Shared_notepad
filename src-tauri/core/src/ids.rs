//! Identificadores de documento.
//!
//! - `nb:<nb>`             bloco compartilhado (sincroniza)
//! - `note:<nb>:<note>`    nota de bloco compartilhado (sincroniza)
//! - `lnb:<nb>`            bloco particular (nunca sai do aparelho)
//! - `lnote:<nb>:<note>`   nota de bloco particular

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DocKind<'a> {
    Notebook { nb: &'a str },
    Note { nb: &'a str, note: &'a str },
    LocalNotebook { nb: &'a str },
    LocalNote { nb: &'a str, note: &'a str },
}

/// Partes de id aceitas: 1..=64 caracteres `[A-Za-z0-9_-]`.
pub fn valid_part(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 64
        && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

pub fn parse(doc: &str) -> Option<DocKind<'_>> {
    let (prefix, rest) = doc.split_once(':')?;
    match prefix {
        "nb" if valid_part(rest) => Some(DocKind::Notebook { nb: rest }),
        "lnb" if valid_part(rest) => Some(DocKind::LocalNotebook { nb: rest }),
        "note" | "lnote" => {
            let (nb, note) = rest.split_once(':')?;
            if !valid_part(nb) || !valid_part(note) {
                return None;
            }
            if prefix == "note" {
                Some(DocKind::Note { nb, note })
            } else {
                Some(DocKind::LocalNote { nb, note })
            }
        }
        _ => None,
    }
}

/// Bloco ao qual um documento sincronizado pertence (`nb:X` e `note:X:*` → `X`).
pub fn notebook_of(doc: &str) -> Option<&str> {
    match parse(doc)? {
        DocKind::Notebook { nb } | DocKind::Note { nb, .. } => Some(nb),
        _ => None,
    }
}

/// Só blocos/notas compartilhados passam pela rede.
pub fn is_synced(doc: &str) -> bool {
    notebook_of(doc).is_some()
}

pub fn is_notebook(doc: &str) -> bool {
    matches!(parse(doc), Some(DocKind::Notebook { .. }))
}

pub fn notebook_doc(nb: &str) -> String {
    format!("nb:{nb}")
}

/// Prefixo das notas de um bloco compartilhado.
pub fn notes_prefix(nb: &str) -> String {
    format!("note:{nb}:")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_all_kinds() {
        assert_eq!(parse("nb:abc"), Some(DocKind::Notebook { nb: "abc" }));
        assert_eq!(
            parse("note:abc:n1"),
            Some(DocKind::Note { nb: "abc", note: "n1" })
        );
        assert_eq!(parse("lnb:x"), Some(DocKind::LocalNotebook { nb: "x" }));
        assert_eq!(
            parse("lnote:x:y"),
            Some(DocKind::LocalNote { nb: "x", note: "y" })
        );
    }

    #[test]
    fn rejects_garbage() {
        for bad in ["", "nb:", "nb:a b", "note:a", "note::x", "zz:a", "note:a:b:c", "nb:../x"] {
            assert_eq!(parse(bad), None, "{bad}");
        }
    }

    #[test]
    fn only_shared_docs_sync() {
        assert!(is_synced("nb:a"));
        assert!(is_synced("note:a:b"));
        assert!(!is_synced("lnb:a"));
        assert!(!is_synced("lnote:a:b"));
        assert_eq!(notebook_of("note:a:b"), Some("a"));
    }
}
