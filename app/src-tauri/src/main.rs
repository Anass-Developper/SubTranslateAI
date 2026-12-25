#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use subtranslate_core::{App, Config, PORT, Prefs, Status, engine, files, lang, phrases, romanize, say, server, store::Phrase, translate};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_opener::OpenerExt;

type Core<'a> = State<'a, Arc<App>>;
type Outcome<T> = Result<T, String>;

fn explain(error: anyhow::Error) -> String {
    format!("{error:#}")
}

#[tauri::command]
async fn status(core: Core<'_>) -> Outcome<Status> {
    Ok(core.status().await)
}
#[tauri::command]
fn prefs(core: Core<'_>) -> Prefs {
    core.prefs()
}
#[tauri::command]
async fn set_prefs(app: AppHandle, core: Core<'_>, prefs: Prefs) -> Outcome<()> {
    core.set_prefs(prefs).await.map_err(explain)?;
    if let Some(tray) = app.tray_by_id(TRAY) {
        tray.set_menu(tray_menu(&app).ok()).ok();
    }
    Ok(())
}
#[tauri::command]
fn languages() -> &'static [lang::Language] {
    lang::LANGUAGES
}
#[tauri::command]
async fn translate_text(core: Core<'_>, text: String, targets: Vec<String>) -> Outcome<translate::Line> {
    let text = text.chars().take(400).collect();
    let cue = translate::Cue { id: String::new(), text, context: vec![] };
    let request = translate::Request { cues: vec![cue], source: None, targets, priority: Default::default(), romanize: true };
    let line = core.translate(request).await.map_err(explain)?.pop().ok_or_else(|| say!("réponse vide", "empty answer"))?;
    match line.error {
        Some(error) => Err(error),
        None => Ok(line),
    }
}
#[tauri::command]
fn install_model(core: Core<'_>, id: String) -> Outcome<()> {
    core.start_install(&id).map_err(explain)
}
#[tauri::command]
fn pause_install(core: Core<'_>, id: String) {
    core.cancel_install(&id);
}
#[tauri::command]
async fn remove_model(core: Core<'_>, id: String) -> Outcome<()> {
    core.remove_model(&id).await.map_err(explain)
}

#[derive(Clone, Serialize)]
struct FileProgress {
    id: u32,
    #[serde(flatten)]
    progress: files::Progress,
}

#[tauri::command]
async fn process_file(app: AppHandle, core: Core<'_>, id: u32, path: PathBuf, targets: Vec<String>, keep_source: bool) -> Outcome<files::Output> {
    core.process_file(&path, &targets, keep_source, |progress| {
        app.emit("file-progress", FileProgress { id, progress }).ok();
    })
    .await
    .map_err(explain)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PhraseView {
    #[serde(flatten)]
    phrase: Phrase,
    reading: Vec<romanize::Ruby>,
    /// La vidéo peut être rouverte.
    linked: bool,
}

#[tauri::command]
fn list_phrases(core: Core<'_>) -> Outcome<Vec<PhraseView>> {
    let all = core.store.phrases().map_err(explain)?;
    Ok(all
        .into_iter()
        .map(|phrase| {
            let reading = if phrase.source_lang == "zh" {
                romanize::pinyin(&phrase.source)
            } else if phrase.target_lang == "zh" {
                romanize::pinyin(&phrase.target)
            } else {
                vec![]
            };
            let linked = phrases::link(&phrase).is_some();
            PhraseView { phrase, reading, linked }
        })
        .collect())
}
#[tauri::command]
fn open_phrase(app: AppHandle, core: Core<'_>, id: i64) -> Outcome<()> {
    let all = core.store.phrases().map_err(explain)?;
    let link = all.iter().find(|p| p.id == id).and_then(phrases::link);
    let link = link.ok_or_else(|| say!("L'adresse de cette vidéo n'a pas été gardée.", "This video's address was not kept."))?;
    app.opener().open_url(link, None::<&str>).map_err(|e| e.to_string())
}
#[tauri::command]
fn delete_phrase(core: Core<'_>, id: i64) -> Outcome<()> {
    core.store.delete_phrase(id).map_err(explain)
}
#[tauri::command]
fn export_phrases(core: Core<'_>, path: PathBuf) -> Outcome<usize> {
    let all = core.store.phrases().map_err(explain)?;
    std::fs::write(path, phrases::anki(&all)).map_err(|e| e.to_string())?;
    Ok(all.len())
}
#[tauri::command]
fn forget_lines(core: Core<'_>) -> Outcome<usize> {
    core.store.forget_lines().map_err(explain)
}

#[tauri::command]
fn reveal(app: AppHandle, path: PathBuf) -> Outcome<()> {
    app.opener().reveal_item_in_dir(path).map_err(|e| e.to_string())
}
#[tauri::command]
fn open_models_dir(app: AppHandle, core: Core<'_>) -> Outcome<()> {
    let dir = core.models_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    app.opener().open_path(dir.to_string_lossy(), None::<&str>).map_err(|e| e.to_string())
}
/// Ouvre le dossier de l'extension livrée avec l'application et renvoie son chemin.
#[tauri::command]
fn extension_dir(app: AppHandle, open: bool) -> Outcome<PathBuf> {
    let dir = resource(&app, "extension", "../../extension/dist");
    if !dir.join("manifest.json").is_file() {
        return Err(say!("L'extension n'est pas incluse dans cette version.", "The extension is not included in this version."));
    }
    if open {
        app.opener().reveal_item_in_dir(dir.join("manifest.json")).map_err(|e| e.to_string())?;
    }
    Ok(dir)
}

#[tauri::command]
fn autostart(app: AppHandle) -> bool {
    app.autolaunch().is_enabled().unwrap_or(false)
}
#[tauri::command]
fn set_autostart(app: AppHandle, enabled: bool) -> Outcome<()> {
    let manager = app.autolaunch();
    if enabled { manager.enable() } else { manager.disable() }.map_err(|e| e.to_string())
}

/// Fichier livré avec l'application, ou son équivalent dans le dépôt en développement.
fn resource(app: &AppHandle, name: &str, development: &str) -> PathBuf {
    let bundled = app.path().resource_dir().map(|d| d.join(name)).unwrap_or_default();
    if bundled.exists() {
        // Chrome n'accepte pas les chemins « \\?\C:\… » que renvoie Windows.
        return PathBuf::from(bundled.to_string_lossy().trim_start_matches(r"\\?\"));
    }
    Path::new(env!("CARGO_MANIFEST_DIR")).join(development)
}

fn show(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        window.unminimize().ok();
        window.show().ok();
        window.set_focus().ok();
        return;
    }
    let built = WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
        .title("SubTranslateAI")
        .inner_size(1060.0, 720.0)
        .min_inner_size(760.0, 560.0)
        .center()
        .build();
    if let Err(error) = built {
        eprintln!("fenêtre : {error}");
    }
}

const TRAY: &str = "main";
fn tray_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let open = MenuItem::with_id(app, "open", say!("Ouvrir SubTranslateAI", "Open SubTranslateAI"), true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", say!("Quitter", "Quit"), true, None::<&str>)?;
    Menu::with_items(app, &[&open, &quit])
}

fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let handle = app.handle().clone();
    let data_dir = match std::env::var_os("SUBTRANSLATE_DATA") {
        Some(dir) => dir.into(),
        None => app.path().app_local_data_dir()?,
    };
    let server = match std::env::var_os("SUBTRANSLATE_ENGINE") {
        Some(path) => path.into(),
        None => resource(&handle, "engine", "engine").join(engine::EXECUTABLE),
    };
    let core = App::open(Config { data_dir, engine: server })?;
    app.manage(core.clone());

    tauri::async_runtime::spawn(async move {
        core.warm_up();
        let result = match server::bind(PORT).await {
            Ok(listener) => server::run(core.clone(), listener).await,
            Err(error) => Err(error),
        };
        core.set_server_error(result.err().map(explain));
    });

    TrayIconBuilder::with_id(TRAY)
        .icon(tauri::image::Image::from_bytes(include_bytes!("../icons/32x32.png"))?)
        .tooltip("SubTranslateAI")
        .menu(&tray_menu(&handle)?)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show(tray.app_handle());
            }
        })
        .build(app)?;

    // Lancée avec l'ordinateur, l'application reste discrète dans la zone de notification.
    if !std::env::args().any(|a| a == "--background") {
        show(&handle);
    }
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show(app)))
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec!["--background"])))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(setup)
        .on_window_event(|window, event| {
            // Fermer la fenêtre ne coupe pas les sous-titres : le moteur reste dans la zone de notification.
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                window.hide().ok();
            }
        })
        .invoke_handler(tauri::generate_handler![
            status, prefs, set_prefs, languages, translate_text, install_model, pause_install, remove_model, process_file,
            list_phrases, open_phrase, delete_phrase, export_phrases, forget_lines, reveal, open_models_dir, extension_dir, autostart,
            set_autostart
        ])
        .build(tauri::generate_context!())
        .expect("démarrage de SubTranslateAI")
        .run(|app, event| match event {
            RunEvent::Exit => {
                if let Some(core) = app.try_state::<Arc<App>>() {
                    tauri::async_runtime::block_on(core.shutdown());
                }
            }
            // Un clic sur l'icône du Dock rouvre la fenêtre fermée.
            #[cfg(target_os = "macos")]
            RunEvent::Reopen { .. } => show(app),
            _ => {}
        });
}
