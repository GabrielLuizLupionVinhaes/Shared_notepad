//! Testes de ponta a ponta: central + membros reais (iroh em 127.0.0.1, sem
//! relay e sem internet).

use std::{path::Path, sync::Arc, time::Duration};

use nosso_bloco_core::{
    docs::{DocStore, SharedWith},
    events::ChannelSink,
    frame::{read_msg, write_msg},
    invite::Invite,
    net,
    protocol::{ClientMsg, HubMsg, ALPN_SYNC, PROTO_VERSION},
    store::Store,
    ConnState, Event, InvitePerson, NetworkMode, Node, NodeConfig, Role,
};
use tokio::sync::mpsc::{unbounded_channel, UnboundedReceiver};
use yrs::{
    updates::decoder::Decode, Doc, GetString, Map, ReadTxn, Text, Transact, Update,
    XmlElementPrelim, XmlFragment, XmlTextPrelim,
};

fn free_port() -> u16 {
    std::net::UdpSocket::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

async fn start(dir: &Path, port: u16) -> (Arc<Node>, UnboundedReceiver<Event>) {
    let (tx, rx) = unbounded_channel();
    let node = Node::start(
        NodeConfig {
            data_dir: dir.to_path_buf(),
            network: NetworkMode::LocalOnly(port),
            app_version: "teste".into(),
        },
        Arc::new(ChannelSink(tx)),
    )
    .await
    .unwrap();
    (node, rx)
}

async fn eventually(what: &str, secs: u64, mut f: impl FnMut() -> bool) {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(secs);
    while tokio::time::Instant::now() < deadline {
        if f() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("não aconteceu a tempo: {what}");
}

fn replica(node: &Node, doc: &str) -> Doc {
    let d = Doc::new();
    let state = node.load_doc(doc).unwrap();
    d.transact_mut()
        .apply_update(Update::decode_v1(&state).unwrap())
        .unwrap();
    d
}

fn read_text(node: &Node, doc: &str) -> String {
    let d = replica(node, doc);
    let t = d.get_or_insert_text("t");
    let txn = d.transact();
    t.get_string(&txn)
}

/// Edita uma cópia do doc e entrega só a diferença ao aparelho.
fn edit(node: &Node, doc: &str, f: impl FnOnce(&Doc)) {
    let d = replica(node, doc);
    let before = d.transact().state_vector();
    f(&d);
    let update = d.transact().encode_state_as_update_v1(&before);
    node.apply_local(doc, &update).unwrap();
}

fn append(node: &Node, doc: &str, s: &str) {
    edit(node, doc, |d| {
        let t = d.get_or_insert_text("t");
        let mut txn = d.transact_mut();
        let len = t.len(&txn);
        t.insert(&mut txn, len, s);
    });
}

fn delete_prefix(node: &Node, doc: &str, n: u32) {
    edit(node, doc, |d| {
        let t = d.get_or_insert_text("t");
        let mut txn = d.transact_mut();
        t.remove_range(&mut txn, 0, n);
    });
}

fn set_shared(node: &Node, nb: &str, shared: Option<Vec<String>>) {
    edit(node, &format!("nb:{nb}"), |d| {
        let meta = d.get_or_insert_map("meta");
        let mut txn = d.transact_mut();
        meta.insert(&mut txn, "name", nb);
        match shared {
            None => {
                meta.insert(&mut txn, "sharedWith", "all");
            }
            Some(people) => {
                meta.insert(&mut txn, "sharedWith", people);
            }
        }
    });
}

fn has_doc(node: &Node, doc: &str) -> bool {
    let prefix = if doc.starts_with("nb:") { "nb:" } else { "note:" };
    node.list_docs(prefix).unwrap().iter().any(|d| d == doc)
}

struct Group {
    _hub_dir: tempfile::TempDir,
    hub_dir_path: std::path::PathBuf,
    port: u16,
    hub: Arc<Node>,
    hub_events: UnboundedReceiver<Event>,
}

async fn new_group() -> Group {
    let hub_dir = tempfile::tempdir().unwrap();
    let port = free_port();
    let (hub, hub_events) = start(hub_dir.path(), port).await;
    let info = hub.create_group("Casa", "Gabriel", "PC").await.unwrap();
    assert_eq!(info.role, Role::Hub);
    Group {
        hub_dir_path: hub_dir.path().to_path_buf(),
        _hub_dir: hub_dir,
        port,
        hub,
        hub_events,
    }
}

async fn join(g: &Group, who: &str, dir: &Path) -> (Arc<Node>, UnboundedReceiver<Event>) {
    let inv = g
        .hub
        .create_invite(InvitePerson::New(who.into()))
        .await
        .unwrap();
    let (node, events) = start(dir, 0).await;
    let info = node.join_group(&inv.code, &format!("Celular {who}")).await.unwrap();
    assert_eq!(info.role, Role::Member);
    eventually("membro conecta", 10, || node.status().connection == ConnState::Connected).await;
    (node, events)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn edit_propagates_to_other_devices() {
    let mut g = new_group().await;
    set_shared(&g.hub, "casa", None);

    let a_dir = tempfile::tempdir().unwrap();
    let b_dir = tempfile::tempdir().unwrap();
    let (a, _ae) = join(&g, "Ana", a_dir.path()).await;
    let (b, _be) = join(&g, "Bia", b_dir.path()).await;

    eventually("A recebe o bloco", 10, || has_doc(&a, "nb:casa")).await;
    eventually("B recebe o bloco", 10, || has_doc(&b, "nb:casa")).await;

    append(&a, "note:casa:n1", "oi");
    eventually("central recebe", 10, || read_text(&g.hub, "note:casa:n1") == "oi").await;
    eventually("B recebe", 10, || read_text(&b, "note:casa:n1") == "oi").await;

    append(&b, "note:casa:n1", " tudo bem");
    eventually("A recebe resposta", 10, || read_text(&a, "note:casa:n1") == "oi tudo bem").await;

    // A interface do PC foi avisada da edição vinda do celular.
    let mut saw_update = false;
    while let Ok(ev) = g.hub_events.try_recv() {
        if matches!(&ev, Event::DocUpdate { doc, .. } if doc == "note:casa:n1") {
            saw_update = true;
        }
    }
    assert!(saw_update, "PC deveria receber DocUpdate");

    // Apagar a nota de vez some em todo lugar.
    a.delete_docs(vec!["note:casa:n1".into()]).unwrap();
    eventually("some na central", 10, || !has_doc(&g.hub, "note:casa:n1")).await;
    eventually("some em B", 10, || !has_doc(&b, "note:casa:n1")).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn pairing_rejects_bad_or_reused_codes() {
    let g = new_group().await;
    let inv = g
        .hub
        .create_invite(InvitePerson::New("Ana".into()))
        .await
        .unwrap();

    // Código adulterado (token trocado).
    let mut forged = Invite::decode(&inv.code).unwrap();
    forged.token = vec![0u8; 16];
    let c_dir = tempfile::tempdir().unwrap();
    let (c, _ce) = start(c_dir.path(), 0).await;
    let err = c
        .join_group(&forged.encode().unwrap(), "Intruso")
        .await
        .unwrap_err();
    assert!(format!("{err}").contains("Convite inválido"), "{err}");
    assert_eq!(c.role(), Role::None);

    // Texto que nem é código.
    assert!(c.join_group("bom dia", "x").await.is_err());

    // Uso legítimo...
    let a_dir = tempfile::tempdir().unwrap();
    let (a, _ae) = start(a_dir.path(), 0).await;
    a.join_group(&inv.code, "Celular").await.unwrap();

    // ...e o mesmo código não serve de novo.
    let d_dir = tempfile::tempdir().unwrap();
    let (d, _de) = start(d_dir.path(), 0).await;
    let err = d.join_group(&inv.code, "Outro").await.unwrap_err();
    assert!(format!("{err}").contains("Convite inválido"), "{err}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn unpaired_device_is_refused() {
    let g = new_group().await;
    set_shared(&g.hub, "casa", None);
    let inv = g
        .hub
        .create_invite(InvitePerson::New("x".into()))
        .await
        .unwrap();
    let hub_addr = Invite::decode(&inv.code).unwrap().hub;

    let stranger = net::bind(iroh::SecretKey::generate(), NetworkMode::LocalOnly(0), false)
        .await
        .unwrap();
    let conn = stranger.connect(hub_addr, ALPN_SYNC).await.unwrap();
    let (mut send, mut recv) = conn.open_bi().await.unwrap();
    write_msg(
        &mut send,
        &ClientMsg::Hello { proto: PROTO_VERSION, app_version: "x".into() },
    )
    .await
    .unwrap();
    let res = tokio::time::timeout(Duration::from_secs(5), read_msg::<_, HubMsg>(&mut recv)).await;
    match res {
        Ok(Ok(msg)) => panic!("central não deveria responder a estranho: {msg:?}"),
        Ok(Err(_)) => {} // conexão fechada: ótimo
        Err(_) => panic!("central deveria fechar a conexão"),
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_edits_converge() {
    let g = new_group().await;
    set_shared(&g.hub, "casa", None);
    let a_dir = tempfile::tempdir().unwrap();
    let b_dir = tempfile::tempdir().unwrap();
    let (a, _ae) = join(&g, "Ana", a_dir.path()).await;
    let (b, _be) = join(&g, "Bia", b_dir.path()).await;
    eventually("blocos chegam", 10, || has_doc(&a, "nb:casa") && has_doc(&b, "nb:casa")).await;

    append(&a, "note:casa:n1", "AAA");
    append(&b, "note:casa:n1", "BBB");
    append(&g.hub, "note:casa:n1", "CCC");

    eventually("todos iguais", 15, || {
        let h = read_text(&g.hub, "note:casa:n1");
        h.len() == 9 && read_text(&a, "note:casa:n1") == h && read_text(&b, "note:casa:n1") == h
    })
    .await;
    let h = read_text(&g.hub, "note:casa:n1");
    for part in ["AAA", "BBB", "CCC"] {
        assert!(h.contains(part), "{h}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn reconnect_receives_deletions() {
    let g = new_group().await;
    set_shared(&g.hub, "casa", None);
    let a_dir = tempfile::tempdir().unwrap();
    let b_dir = tempfile::tempdir().unwrap();
    let (a, _ae) = join(&g, "Ana", a_dir.path()).await;
    let (b, _be) = join(&g, "Bia", b_dir.path()).await;
    eventually("bloco chega", 10, || has_doc(&b, "nb:casa")).await;

    append(&a, "note:casa:n1", "abcdef");
    eventually("B tem abcdef", 10, || read_text(&b, "note:casa:n1") == "abcdef").await;

    // B sai do ar; A apaga "abc" (só exclusão: o vetor de estado não muda).
    b.shutdown().await;
    drop(b);
    delete_prefix(&a, "note:casa:n1", 3);
    eventually("central tem def", 10, || read_text(&g.hub, "note:casa:n1") == "def").await;

    // B volta e recebe a exclusão.
    let (b2, _b2e) = start(b_dir.path(), 0).await;
    assert_eq!(read_text(&b2, "note:casa:n1"), "abcdef", "offline mostra o último sincronizado");
    eventually("B recebe exclusão", 15, || read_text(&b2, "note:casa:n1") == "def").await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn offline_edit_waits_in_outbox_until_hub_returns() {
    let g = new_group().await;
    set_shared(&g.hub, "casa", None);
    let a_dir = tempfile::tempdir().unwrap();
    let (a, _ae) = join(&g, "Ana", a_dir.path()).await;
    eventually("bloco chega", 10, || has_doc(&a, "nb:casa")).await;

    let Group { hub, hub_dir_path, port, _hub_dir, .. } = g;
    hub.shutdown().await;
    drop(hub);
    eventually("A percebe a queda", 40, || a.status().connection != ConnState::Connected).await;

    append(&a, "note:casa:n1", "feito sem conexão");
    assert!(a.status().pending >= 1, "edição deve ficar na caixa de saída");

    let (hub2, _he) = start(&hub_dir_path, port).await;
    a.nudge();
    eventually("central recebe a edição guardada", 40, || {
        read_text(&hub2, "note:casa:n1") == "feito sem conexão"
    })
    .await;
    eventually("caixa de saída esvazia", 10, || a.status().pending == 0).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn access_follows_notebook_sharing() {
    let g = new_group().await;
    set_shared(&g.hub, "pub", None);
    set_shared(&g.hub, "priv", Some(vec![]));
    append(&g.hub, "note:priv:n1", "segredo");

    let a_dir = tempfile::tempdir().unwrap();
    let (a, _ae) = join(&g, "Ana", a_dir.path()).await;
    eventually("bloco público chega", 10, || has_doc(&a, "nb:pub")).await;
    assert!(!has_doc(&a, "nb:priv"), "bloco particular não pode chegar");
    assert!(!has_doc(&a, "note:priv:n1"));

    let ana = g
        .hub
        .members()
        .unwrap()
        .into_iter()
        .find(|p| p.name == "Ana")
        .unwrap();

    // Passa a compartilhar com a Ana.
    set_shared(&g.hub, "priv", Some(vec![ana.id.clone()]));
    eventually("Ana ganha acesso", 10, || {
        has_doc(&a, "nb:priv") && read_text(&a, "note:priv:n1") == "segredo"
    })
    .await;

    // Ana pode editar o que foi compartilhado com ela.
    append(&a, "note:priv:n1", "!");
    eventually("central recebe", 10, || read_text(&g.hub, "note:priv:n1") == "segredo!").await;

    // Deixa de compartilhar: some do celular dela.
    set_shared(&g.hub, "priv", Some(vec![]));
    eventually("Ana perde acesso", 10, || {
        !has_doc(&a, "nb:priv") && !has_doc(&a, "note:priv:n1")
    })
    .await;
    assert!(has_doc(&a, "nb:pub"), "o resto continua");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn revoked_device_is_wiped() {
    let g = new_group().await;
    set_shared(&g.hub, "casa", None);
    append(&g.hub, "note:casa:n1", "lista");

    // Revogado enquanto conectado.
    let a_dir = tempfile::tempdir().unwrap();
    let (a, mut a_ev) = join(&g, "Ana", a_dir.path()).await;
    eventually("A sincroniza", 10, || read_text(&a, "note:casa:n1") == "lista").await;
    let a_id = a.app_info().unwrap().device_id;
    g.hub.revoke_device(&a_id).unwrap();
    eventually("A é removido", 10, || a.role() == Role::None).await;
    assert!(a.list_docs("nb:").unwrap().is_empty());
    assert!(a.list_docs("note:").unwrap().is_empty());
    let mut got = false;
    while let Ok(ev) = a_ev.try_recv() {
        got |= matches!(ev, Event::Revoked);
    }
    assert!(got, "interface deve receber Revoked");

    // Revogado enquanto desligado (celular perdido): ao voltar, apaga tudo.
    let b_dir = tempfile::tempdir().unwrap();
    let (b, _be) = join(&g, "Bia", b_dir.path()).await;
    eventually("B sincroniza", 10, || read_text(&b, "note:casa:n1") == "lista").await;
    let b_id = b.app_info().unwrap().device_id;
    b.shutdown().await;
    drop(b);
    g.hub.revoke_device(&b_id).unwrap();
    let (b2, _b2e) = start(b_dir.path(), 0).await;
    eventually("B é removido ao reconectar", 15, || b2.role() == Role::None).await;
    assert!(b2.list_docs("note:").unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn restart_keeps_everything_and_offline_reads_work() {
    let g = new_group().await;
    set_shared(&g.hub, "casa", None);
    let a_dir = tempfile::tempdir().unwrap();
    let (a, _ae) = join(&g, "Ana", a_dir.path()).await;
    append(&a, "note:casa:n1", "persistente");
    eventually("central recebe", 10, || read_text(&g.hub, "note:casa:n1") == "persistente").await;

    let Group { hub, hub_dir_path, port, _hub_dir, .. } = g;
    hub.shutdown().await;
    drop(hub);
    a.shutdown().await;
    drop(a);

    // Celular abre sem central: lê o que tinha.
    let (a2, _a2e) = start(a_dir.path(), 0).await;
    assert_eq!(a2.role(), Role::Member);
    assert_eq!(read_text(&a2, "note:casa:n1"), "persistente");

    // Central volta com tudo.
    let (hub2, _he) = start(&hub_dir_path, port).await;
    assert_eq!(hub2.role(), Role::Hub);
    assert_eq!(read_text(&hub2, "note:casa:n1"), "persistente");
    a2.nudge();
    eventually("A reconecta", 40, || a2.status().connection == ConnState::Connected).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn search_finds_note_text_without_accents() {
    let g = new_group().await;
    set_shared(&g.hub, "casa", None);
    edit(&g.hub, "note:casa:n1", |d| {
        let frag = d.get_or_insert_xml_fragment("default");
        let mut txn = d.transact_mut();
        let p = frag.push_back(&mut txn, XmlElementPrelim::empty("paragraph"));
        p.push_back(&mut txn, XmlTextPrelim::new("Comprar pão e café"));
    });
    let hits = g.hub.search("PAO").unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].doc, "note:casa:n1");
    assert!(hits[0].snippet.contains("pão"));
    assert!(g.hub.search("abacaxi").unwrap().is_empty());
}

#[test]
fn reads_updates_written_by_yjs_javascript() {
    let ds = DocStore::new(Arc::new(Store::open_memory().unwrap()));
    ds.apply("note:a:b", include_bytes!("fixtures/yjs_note.bin")).unwrap();
    assert_eq!(ds.note_text("note:a:b").unwrap(), "Olá do Yjs\ncomprar café");

    ds.apply("nb:a", include_bytes!("fixtures/yjs_notebook.bin")).unwrap();
    assert_eq!(
        ds.shared_with("nb:a").unwrap(),
        SharedWith::People(vec!["p1".into(), "p2".into()])
    );
    // E o estado devolvido continua legível pelo yrs (e portanto pelo Yjs).
    let d = Doc::new();
    d.transact_mut()
        .apply_update(Update::decode_v1(&ds.state("nb:a").unwrap()).unwrap())
        .unwrap();
    let notes = d.get_or_insert_map("notes");
    assert!(notes.get(&d.transact(), "n1").is_some());
}
