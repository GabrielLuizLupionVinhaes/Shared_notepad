//! App Tauri: liga o núcleo (`nosso-bloco-core`) à interface.

mod commands;
#[cfg(desktop)]
mod tray;

use std::sync::Arc;

use nosso_bloco_core::{Event, EventSink, NetworkMode, Node, NodeConfig};
use tauri::{AppHandle, Emitter, Manager, RunEvent};

use crate::commands::AppState;

/// Envia os eventos do núcleo para a interface.
struct TauriSink(AppHandle);

impl EventSink for TauriSink {
    fn emit(&self, event: Event) {
        let _ = self.0.emit(event.name(), &event);
    }
}

#[cfg(desktop)]
pub(crate) fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "info,iroh=warn,noq=warn".into()),
        )
        .try_init();

    #[allow(unused_mut)]
    let mut builder = tauri::Builder::default();

    #[cfg(desktop)]
    {
        builder = builder
            // Uma central por computador: abrir de novo só mostra a janela.
            .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
                show_main(app);
            }))
            .plugin(tauri_plugin_autostart::init(
                tauri_plugin_autostart::MacosLauncher::LaunchAgent,
                Some(vec!["--minimized"]),
            ));
    }

    #[cfg(mobile)]
    {
        builder = builder
            .plugin(tauri_plugin_barcode_scanner::init())
            .plugin(tauri_plugin_biometric::init());
    }

    let app = builder
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            let sink = Arc::new(TauriSink(app.handle().clone()));
            let node = tauri::async_runtime::block_on(Node::start(
                NodeConfig {
                    data_dir,
                    network: NetworkMode::Internet,
                    app_version: app.package_info().version.to_string(),
                },
                sink,
            ))?;
            app.manage(AppState { node });

            #[cfg(desktop)]
            {
                tray::setup(app)?;
                // Iniciado junto com o Windows: fica só na bandeja.
                if std::env::args().any(|a| a == "--minimized") {
                    if let Some(w) = app.get_webview_window("main") {
                        let _ = w.hide();
                    }
                }
            }
            Ok(())
        })
        .on_window_event(|_window, _event| {
            // No PC, fechar a janela não desliga a central: vai para a bandeja.
            #[cfg(desktop)]
            if let tauri::WindowEvent::CloseRequested { api, .. } = _event {
                let _ = _window.hide();
                api.prevent_close();
                // O bloqueio do app (se ligado) tranca quando a janela vai para a bandeja.
                let _ = _window.emit("nb://hidden", serde_json::json!({ "type": "hidden" }));
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::platform,
            commands::app_info,
            commands::status,
            commands::members,
            commands::create_group,
            commands::join_group,
            commands::leave_group,
            commands::doc_load,
            commands::doc_apply,
            commands::doc_list,
            commands::doc_delete,
            commands::awareness_send,
            commands::search,
            commands::nudge,
            commands::invite_create,
            commands::device_revoke,
            commands::device_rename,
            commands::person_rename,
            commands::set_my_name,
        ])
        .build(tauri::generate_context!())
        .expect("não foi possível iniciar o Nosso Bloco");

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            if let Some(state) = handle.try_state::<AppState>() {
                let node = state.node.clone();
                // Fecha as conexões direito antes de sair.
                tauri::async_runtime::block_on(node.shutdown());
            }
        }
    });
}
