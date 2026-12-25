//! API locale utilisée par l'extension. N'écoute que sur 127.0.0.1.

use crate::say;
use crate::asr::{Pace, Segment, Segmenter};
use crate::store::Phrase;
use crate::translate::{Cue, Line, MAX_CUES, MAX_TEXT, Priority, Request as Translate};
use crate::{App, EXTENSION_IDS, VERSION, lang};
use anyhow::{Context, Result};
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{DefaultBodyLimit, Query, Request, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::json;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::mpsc;

type Shared = State<Arc<App>>;

pub async fn bind(port: u16) -> Result<tokio::net::TcpListener> {
    tokio::net::TcpListener::bind(("127.0.0.1", port))
        .await
        .with_context(|| say!("Le port {port} est déjà utilisé par un autre programme.", "Port {port} is already used by another program."))
}

pub async fn run(app: Arc<App>, listener: tokio::net::TcpListener) -> Result<()> {
    axum::serve(listener, router(app)).await?;
    Ok(())
}

pub fn router(app: Arc<App>) -> Router {
    Router::new()
        .route("/health", get(health))
        .route("/v2/languages", get(|| async { Json(lang::LANGUAGES) }))
        .route("/v2/translate", post(translate))
        .route("/v2/listen", get(listen))
        .route("/v2/phrases", post(save_phrase))
        .layer(DefaultBodyLimit::max(512 * 1024))
        .layer(middleware::from_fn_with_state(app.clone(), guard))
        .with_state(app)
}

/// Aucune page web ne peut parler au moteur : seule l'extension officielle est acceptée.
async fn guard(State(app): Shared, request: Request, next: Next) -> Response {
    let origin = match allowed(request.headers()) {
        Ok(origin) => origin,
        Err(reason) => return (StatusCode::FORBIDDEN, Json(json!({ "error": reason }))).into_response(),
    };
    let preflight = request.method() == Method::OPTIONS;
    let mut response = if preflight { StatusCode::NO_CONTENT.into_response() } else { next.run(request).await };
    if let Some(origin) = origin {
        app.extension_contact();
        let headers = response.headers_mut();
        headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
        headers.insert(header::VARY, HeaderValue::from_static("origin"));
        if preflight {
            headers.insert(header::ACCESS_CONTROL_ALLOW_METHODS, HeaderValue::from_static("GET, POST"));
            headers.insert(header::ACCESS_CONTROL_ALLOW_HEADERS, HeaderValue::from_static("content-type"));
            headers.insert("access-control-allow-private-network", HeaderValue::from_static("true"));
        }
    }
    response
}

fn allowed(headers: &HeaderMap) -> std::result::Result<Option<HeaderValue>, &'static str> {
    let text = |name| headers.get(name).and_then(|v: &HeaderValue| v.to_str().ok());
    // Un nom de domaine qui pointerait vers 127.0.0.1 (DNS rebinding) est refusé ici.
    let host = text(header::HOST).unwrap_or_default();
    let name = host.rsplit_once(':').map_or(host, |(name, _)| name);
    if !matches!(name, "127.0.0.1" | "localhost") {
        return Err("hôte refusé");
    }
    if let Some(origin) = headers.get(header::ORIGIN) {
        let id = origin.to_str().ok().and_then(|o| o.strip_prefix("chrome-extension://"));
        return match id {
            Some(id) if EXTENSION_IDS.lines().any(|known| known.trim() == id) => Ok(Some(origin.clone())),
            _ => Err("origine refusée"),
        };
    }
    // Sans origine : programme local, ou extension. Un site, lui, est toujours signalé ici.
    match text(header::HeaderName::from_static("sec-fetch-site")) {
        None | Some("none") => Ok(None),
        Some(_) => Err("origine refusée"),
    }
}

fn bad(reason: &str) -> Response {
    (StatusCode::BAD_REQUEST, Json(json!({ "error": reason }))).into_response()
}

async fn health(State(app): Shared) -> Response {
    let (prefs, dir) = (app.prefs(), app.models_dir());
    let installed = |id: &str| crate::models::get(id).is_some_and(|m| m.installed(&dir));
    Json(json!({
        "app": "subtranslate",
        "version": VERSION,
        "translator": app.translator.state(),
        "canTranslate": installed(&prefs.translate_model),
        "canListen": installed(&prefs.listen_model),
    }))
    .into_response()
}

fn check_targets(targets: &[String]) -> std::result::Result<(), &'static str> {
    if targets.is_empty() || targets.len() > 2 || targets.iter().any(|t| lang::get(t).is_none()) {
        return Err("une ou deux langues connues attendues");
    }
    Ok(())
}

async fn translate(State(app): Shared, Json(request): Json<Translate>) -> Response {
    if let Err(reason) = check_targets(&request.targets) {
        return bad(reason);
    }
    let fits = |c: &Cue| {
        c.text.len() <= MAX_TEXT
            && c.id.len() <= 200
            && c.context.len() <= 8
            && c.context.iter().all(|l| l.len() <= MAX_TEXT)
    };
    if request.cues.is_empty() || request.cues.len() > MAX_CUES || !request.cues.iter().all(fits) {
        return bad("requête trop grande ou vide");
    }
    match app.translate(request).await {
        Ok(lines) => Json(json!({ "lines": lines })).into_response(),
        Err(error) => {
            (StatusCode::SERVICE_UNAVAILABLE, Json(json!({ "error": format!("{error:#}") }))).into_response()
        }
    }
}

async fn save_phrase(State(app): Shared, Json(phrase): Json<Phrase>) -> Response {
    let sizes = [&phrase.source, &phrase.target, &phrase.title, &phrase.url];
    if phrase.source.is_empty() || sizes.iter().any(|s| s.len() > 4_000) {
        return bad("réplique invalide");
    }
    match app.store.save_phrase(&phrase) {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(error) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": error.to_string() }))).into_response(),
    }
}

#[derive(Deserialize)]
struct Listen {
    /// Langues séparées par des virgules.
    targets: String,
    #[serde(default)]
    romanize: bool,
}

/// Reçoit l'audio de l'onglet (PCM 16 bits, 16 kHz, mono) et renvoie des sous-titres.
async fn listen(State(app): Shared, Query(query): Query<Listen>, upgrade: WebSocketUpgrade) -> Response {
    let targets: Vec<String> = query.targets.split(',').map(str::to_owned).collect();
    if let Err(reason) = check_targets(&targets) {
        return bad(reason);
    }
    upgrade.max_message_size(256 * 1024).on_upgrade(move |socket| session(app, socket, targets, query.romanize))
}

enum Job {
    /// Transcription provisoire de la phrase en cours.
    Partial(Segment),
    Final(Segment),
}

async fn session(app: Arc<App>, mut socket: WebSocket, targets: Vec<String>, romanize: bool) {
    let (jobs, mut queue) = mpsc::channel::<Job>(16);
    let (events, mut outgoing) = mpsc::channel::<serde_json::Value>(16);

    let worker = tokio::spawn(async move {
        if let Err(error) = app.ensure_listener().await {
            events.send(json!({ "type": "error", "message": format!("{error:#}") })).await.ok();
            return;
        }
        events.send(json!({ "type": "ready" })).await.ok();
        let mut context: Vec<String> = Vec::new();
        while let Some(job) = queue.recv().await {
            let (segment, last) = match job {
                // Une version plus récente attend déjà : ce provisoire ne servirait à rien.
                Job::Partial(_) if !queue.is_empty() => continue,
                Job::Partial(s) => (s, false),
                Job::Final(s) => (s, true),
            };
            let heard = match app.hear(&segment.samples).await {
                Ok(Some(heard)) => heard,
                Ok(None) => continue,
                Err(error) => {
                    events.send(json!({ "type": "error", "message": format!("{error:#}") })).await.ok();
                    continue;
                }
            };
            let mut event = json!({
                "type": if last { "final" } else { "partial" },
                "startMs": segment.start_ms,
                "endMs": segment.end_ms,
                "text": heard.text,
                "source": heard.lang,
            });
            if last {
                let request = Translate {
                    cues: vec![Cue { id: String::new(), text: heard.text.clone(), context: context.clone() }],
                    source: heard.lang.map(str::to_owned),
                    targets: targets.clone(),
                    priority: Priority::Now,
                    romanize,
                };
                let line = app.translate(request).await.ok().and_then(|mut l| l.pop()).unwrap_or_else(Line::default);
                event["lines"] = json!(line.lines);
                event["readings"] = json!(line.readings);
                context.push(heard.text);
                if context.len() > 2 {
                    context.remove(0);
                }
            }
            if events.send(event).await.is_err() {
                return;
            }
        }
    });

    let mut segmenter = Segmenter::new(Pace::LIVE);
    let mut last_partial = Instant::now();
    loop {
        tokio::select! {
            message = socket.recv() => match message {
                Some(Ok(Message::Binary(bytes))) => {
                    let samples: Vec<i16> = bytes.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect();
                    for segment in segmenter.push(&samples) {
                        last_partial = Instant::now();
                        // File pleine : on préfère perdre une réplique qu'accumuler du retard.
                        jobs.try_send(Job::Final(segment)).ok();
                    }
                    if last_partial.elapsed() > Duration::from_millis(900)
                        && let Some(s) = segmenter.ongoing()
                        && s.end_ms - s.start_ms > 900
                    {
                        last_partial = Instant::now();
                        jobs.try_send(Job::Partial(s)).ok();
                    }
                }
                Some(Ok(Message::Close(_)) | Err(_)) | None => break,
                Some(Ok(_)) => {}
            },
            event = outgoing.recv() => match event {
                Some(event) => if socket.send(Message::Text(event.to_string().into())).await.is_err() { break },
                None => break,
            },
        }
    }
    worker.abort();
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Config;

    async fn start() -> (String, tempfile::TempDir) {
        let dir = tempfile::tempdir().unwrap();
        let app = App::open(Config { data_dir: dir.path().into(), engine: dir.path().join("absent.exe") }).unwrap();
        let listener = bind(0).await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(run(app, listener));
        (base, dir)
    }
    fn extension() -> String {
        format!("chrome-extension://{}", EXTENSION_IDS.lines().next().unwrap().trim())
    }

    #[tokio::test]
    async fn web_pages_are_refused() {
        let (base, _dir) = start().await;
        let http = reqwest::Client::new();
        let status = async |name: &'static str, value: &str| {
            http.get(format!("{base}/health")).header(name, value).send().await.unwrap().status().as_u16()
        };
        assert_eq!(status("origin", "https://evil.example").await, 403);
        assert_eq!(status("origin", "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa").await, 403);
        assert_eq!(status("origin", "null").await, 403);
        assert_eq!(status("sec-fetch-site", "cross-site").await, 403);
        assert_eq!(status("host", "rebind.example:47841").await, 403);
        assert_eq!(status("origin", &extension()).await, 200);
        assert_eq!(status("sec-fetch-site", "none").await, 200);
    }

    #[tokio::test]
    async fn bad_requests_are_explained() {
        let (base, _dir) = start().await;
        let http = reqwest::Client::new();
        let send = async |body: serde_json::Value| {
            http.post(format!("{base}/v2/translate")).header("origin", extension()).json(&body).send().await.unwrap()
        };
        assert_eq!(send(json!({ "cues": [], "targets": ["fr"] })).await.status(), 400);
        assert_eq!(send(json!({ "cues": [{ "id": "1", "text": "Hi" }], "targets": ["klingon"] })).await.status(), 400);
        // Sans modèle installé, chaque réplique dit pourquoi elle n'est pas traduite.
        let missing = send(json!({ "cues": [{ "id": "1", "text": "Hi" }], "targets": ["fr"] })).await;
        let body: serde_json::Value = missing.json().await.unwrap();
        assert!(body["lines"][0]["error"].as_str().unwrap().contains("SubTranslateAI."), "{body}");
        // Une réplique déjà dans la langue demandée n'a pas besoin du moteur.
        let same = send(json!({ "cues": [{ "id": "1", "text": "你好" }], "targets": ["zh"], "romanize": true })).await;
        let body: serde_json::Value = same.json().await.unwrap();
        assert_eq!(body["lines"][0]["readings"]["zh"][0], json!(["你", "nǐ"]));
    }
}
