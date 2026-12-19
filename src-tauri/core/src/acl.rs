//! Quem pode ver/editar cada bloco (decidido pela central).

use crate::{docs::SharedWith, store::NotebookRow};

/// A pessoa pode acessar o bloco?
pub fn can_access(nb: &NotebookRow, person_id: &str) -> bool {
    nb.owner == person_id || nb.shared_all || nb.people.iter().any(|p| p == person_id)
}

/// Aplica o `sharedWith` escrito no bloco à linha de acesso.
/// `Unset` (bloco sem metadados ainda) deixa só o dono.
pub fn apply_shared_with(nb: &mut NotebookRow, shared: &SharedWith) {
    match shared {
        SharedWith::All => {
            nb.shared_all = true;
            nb.people.clear();
        }
        SharedWith::People(people) => {
            nb.shared_all = false;
            let mut list: Vec<String> = people
                .iter()
                .filter(|p| **p != nb.owner)
                .cloned()
                .collect();
            list.sort();
            list.dedup();
            nb.people = list;
        }
        SharedWith::Unset => {
            nb.shared_all = false;
            nb.people.clear();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn nb() -> NotebookRow {
        NotebookRow {
            id: "a".into(),
            owner: "gabriel".into(),
            shared_all: false,
            people: vec![],
        }
    }

    #[test]
    fn owner_always_has_access() {
        let mut n = nb();
        apply_shared_with(&mut n, &SharedWith::People(vec![]));
        assert!(can_access(&n, "gabriel"));
        assert!(!can_access(&n, "ana"));
    }

    #[test]
    fn shared_all_and_people() {
        let mut n = nb();
        apply_shared_with(&mut n, &SharedWith::All);
        assert!(can_access(&n, "qualquer"));
        apply_shared_with(
            &mut n,
            &SharedWith::People(vec!["ana".into(), "ana".into(), "gabriel".into()]),
        );
        assert_eq!(n.people, vec!["ana".to_string()]);
        assert!(can_access(&n, "ana"));
        assert!(!can_access(&n, "mae"));
    }
}
