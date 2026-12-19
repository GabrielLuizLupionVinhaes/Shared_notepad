//! Comandos chamados pela interface (`invoke`). Binários trafegam em base64.

use std::sync::Arc;

use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use nosso_bloco_core::{
    AppInfo, InviteInfo, InvitePerson, Node, PersonInfo, SearchHit, Status,
};
use tauri::State;

pub struct AppState {
    pub node: Arc<Node>,
}

type CmdResult<T> = Result<T, String>;

fn err(e: anyhow::Error) -> String {
    // Só a mensagem de cima: as nossas já são escritas para o usuário.
    format!("{e}")
}

fn decode(s: &str) -> CmdResult<Vec<u8>> {
    B64.decode(s).map_err(|_| "dados inválidos".to_string())
}

#[tauri::command]
pub fn platform() -> &'static str {
    if cfg!(target_os = "android") {
        "android"
    } else if cfg!(target_os = "ios") {
        "ios"
    } else if cfg!(target_os = "windows") {
        "windows"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else {
        "linux"
    }
}

#[tauri::command]
pub async fn app_info(state: State<'_, AppState>) -> CmdResult<AppInfo> {
    state.node.app_info().map_err(err)
}

#[tauri::command]
pub async fn status(state: State<'_, AppState>) -> CmdResult<Status> {
    Ok(state.node.status())
}

#[tauri::command]
pub async fn members(state: State<'_, AppState>) -> CmdResult<Vec<PersonInfo>> {
    state.node.members().map_err(err)
}

#[tauri::command]
pub async fn create_group(
    state: State<'_, AppState>,
    group_name: String,
    person_name: String,
    device_name: String,
) -> CmdResult<AppInfo> {
    state
        .node
        .create_group(&group_name, &person_name, &device_name)
        .await
        .map_err(err)
}

#[tauri::command]
pub async fn join_group(
    state: State<'_, AppState>,
    code: String,
    device_name: String,
) -> CmdResult<AppInfo> {
    state.node.join_group(&code, &device_name).await.map_err(err)
}

#[tauri::command]
pub async fn leave_group(state: State<'_, AppState>) -> CmdResult<()> {
    state.node.leave_group().await.map_err(err)
}

#[tauri::command]
pub async fn doc_load(state: State<'_, AppState>, doc: String) -> CmdResult<String> {
    state.node.load_doc(&doc).map(|b| B64.encode(b)).map_err(err)
}

#[tauri::command]
pub async fn doc_apply(state: State<'_, AppState>, doc: String, update: String) -> CmdResult<()> {
    let update = decode(&update)?;
    state.node.apply_local(&doc, &update).map_err(err)
}

#[tauri::command]
pub async fn doc_list(state: State<'_, AppState>, prefix: String) -> CmdResult<Vec<String>> {
    state.node.list_docs(&prefix).map_err(err)
}

#[tauri::command]
pub async fn doc_delete(state: State<'_, AppState>, docs: Vec<String>) -> CmdResult<()> {
    state.node.delete_docs(docs).map_err(err)
}

#[tauri::command]
pub async fn awareness_send(state: State<'_, AppState>, doc: String, data: String) -> CmdResult<()> {
    let data = decode(&data)?;
    state.node.send_awareness(&doc, data).map_err(err)
}

#[tauri::command]
pub async fn search(state: State<'_, AppState>, query: String) -> CmdResult<Vec<SearchHit>> {
    state.node.search(&query).map_err(err)
}

#[tauri::command]
pub async fn nudge(state: State<'_, AppState>) -> CmdResult<()> {
    state.node.nudge();
    Ok(())
}

#[tauri::command]
pub async fn invite_create(
    state: State<'_, AppState>,
    person: InvitePerson,
) -> CmdResult<InviteInfo> {
    state.node.create_invite(person).await.map_err(err)
}

#[tauri::command]
pub async fn device_revoke(state: State<'_, AppState>, device_id: String) -> CmdResult<()> {
    state.node.revoke_device(&device_id).map_err(err)
}

#[tauri::command]
pub async fn device_rename(
    state: State<'_, AppState>,
    device_id: String,
    name: String,
) -> CmdResult<()> {
    state.node.rename_device(&device_id, &name).map_err(err)
}

#[tauri::command]
pub async fn person_rename(
    state: State<'_, AppState>,
    person_id: String,
    name: String,
) -> CmdResult<()> {
    state.node.rename_person(&person_id, &name).map_err(err)
}

#[tauri::command]
pub async fn set_my_name(state: State<'_, AppState>, name: String) -> CmdResult<()> {
    state.node.set_my_name(&name).map_err(err)
}
