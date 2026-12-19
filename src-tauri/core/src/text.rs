//! Texto puro a partir do XML do editor, busca sem acento e trechos.

/// Elementos que terminam uma linha quando fecham.
const BLOCK_TAGS: &[&str] = &[
    "paragraph",
    "heading",
    "listItem",
    "taskItem",
    "blockquote",
    "codeBlock",
    "horizontalRule",
    "hardBreak",
    "bulletList",
    "orderedList",
    "taskList",
];

/// Converte o XML do fragmento (como o yrs devolve) em texto simples.
pub fn xml_to_text(xml: &str) -> String {
    let mut out = String::with_capacity(xml.len());
    let mut chars = xml.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '<' {
            let mut tag = String::new();
            for t in chars.by_ref() {
                if t == '>' {
                    break;
                }
                tag.push(t);
            }
            let closing = tag.starts_with('/');
            let self_closing = tag.ends_with('/');
            let name: String = tag
                .trim_start_matches('/')
                .chars()
                .take_while(|ch| ch.is_ascii_alphanumeric())
                .collect();
            if (closing || self_closing) && BLOCK_TAGS.contains(&name.as_str()) && !out.ends_with('\n') && !out.is_empty() {
                out.push('\n');
            }
        } else {
            out.push(c);
        }
    }
    let decoded = out
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&amp;", "&");
    let mut cleaned = String::with_capacity(decoded.len());
    let mut blank = 0;
    for line in decoded.lines() {
        let line = line.trim_end();
        if line.is_empty() {
            blank += 1;
            if blank > 1 {
                continue;
            }
        } else {
            blank = 0;
        }
        cleaned.push_str(line);
        cleaned.push('\n');
    }
    cleaned.trim().to_string()
}

fn fold_char(c: char) -> char {
    let lower = c.to_lowercase().next().unwrap_or(c);
    match lower {
        'á' | 'à' | 'â' | 'ã' | 'ä' | 'å' => 'a',
        'é' | 'è' | 'ê' | 'ë' => 'e',
        'í' | 'ì' | 'î' | 'ï' => 'i',
        'ó' | 'ò' | 'ô' | 'õ' | 'ö' => 'o',
        'ú' | 'ù' | 'û' | 'ü' => 'u',
        'ç' => 'c',
        'ñ' => 'n',
        other => other,
    }
}

/// Minúsculas e sem acento, mantendo 1 caractere por caractere (os índices
/// continuam batendo com o texto original).
pub fn fold(s: &str) -> String {
    s.chars().map(fold_char).collect()
}

/// Trecho em volta da primeira ocorrência de `query` (sem acento/caixa).
pub fn snippet(text: &str, query: &str, radius: usize) -> Option<String> {
    let q: Vec<char> = fold(query.trim()).chars().collect();
    if q.is_empty() {
        return None;
    }
    let original: Vec<char> = text.chars().collect();
    let folded: Vec<char> = original.iter().map(|c| fold_char(*c)).collect();
    let pos = folded.windows(q.len()).position(|w| w == q.as_slice())?;
    let start = pos.saturating_sub(radius);
    let end = (pos + q.len() + radius).min(original.len());
    let mut s: String = original[start..end]
        .iter()
        .map(|c| if *c == '\n' { ' ' } else { *c })
        .collect();
    if start > 0 {
        s = format!("…{}", s.trim_start());
    }
    if end < original.len() {
        s = format!("{}…", s.trim_end());
    }
    Some(s)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_tags_and_breaks_blocks() {
        let xml = "<paragraph>Comprar</paragraph><taskList><taskItem checked=\"false\"><paragraph>leite &amp; pão</paragraph></taskItem></taskList>";
        assert_eq!(xml_to_text(xml), "Comprar\nleite & pão");
    }

    #[test]
    fn folds_accents() {
        assert_eq!(fold("Pão de AÇÚCAR"), "pao de acucar");
    }

    #[test]
    fn snippet_finds_without_accents() {
        let s = snippet("Lista: comprar pão francês amanhã cedo", "frances", 6).unwrap();
        assert!(s.contains("francês"), "{s}");
        assert!(s.starts_with('…'));
        assert!(snippet("nada aqui", "xyz", 5).is_none());
    }
}
