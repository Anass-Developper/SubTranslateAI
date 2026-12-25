use crate::say;
use crate::engine::{self, Engine, State};
use crate::models::{self, Kind, Model};
use crate::store::Store;
use crate::translate::{Line, Scheduler};
use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicI64, AtomicU64, Ordering::Relaxed};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::OnceCell;

pub struct Config {
    pub data_dir: PathBuf,
    /// Chemin de `llama-server`.
    pub engine: PathBuf,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Prefs {
    pub translate_model: String,
    pub listen_model: String,
    /// Langues des fichiers traduits depuis l'application.
    pub targets: Vec<String>,
    pub models_dir: Option<PathBuf>,
    /// Minutes sans activité avant de libérer la carte graphique.
    pub idle_minutes: u32,
    pub locale: Option<String>,
    pub theme: Option<String>,
    /// Le démarrage avec Windows a déjà été proposé sur l'accueil.
    pub startup_asked: bool,
}

impl Default for Prefs {
    fn default() -> Self {
        Self {
            translate_model: "hy-mt3-1.8b".into(),
            listen_model: "qwen3-asr-0.6b".into(),
            targets: vec!["fr".into(), "zh".into()],
            models_dir: None,
            idle_minutes: 15,
            locale: None,
            theme: None,
            startup_asked: false,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct Install {
    pub done: u64,
    pub total: u64,
    pub error: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub version: &'static str,
    pub translator: State,
    pub listener: State,
    pub gpu: Option<(String, u32)>,
    pub models: Vec<ModelStatus>,
    pub models_dir: PathBuf,
    pub free_bytes: Option<u64>,
    /// Secondes depuis le dernier contact de l'extension.
    pub extension_seen: Option<i64>,
    pub server_error: Option<String>,
    pub translated: u64,
    pub reused: u64,
    pub remembered: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelStatus {
    pub id: &'static str,
    pub kind: Kind,
    pub name: &'static str,
    pub license: &'static str,
    pub vram_mb: u32,
    pub bytes: u64,
    pub installed: bool,
    pub selected: bool,
    pub install: Option<Install>,
}

type Installs = HashMap<&'static str, (Install, Option<tokio::task::AbortHandle>)>;

pub struct App {
    pub store: Store,
    pub translator: Engine,
    pub listener: Engine,
    pub(crate) scheduler: Scheduler,
    http: reqwest::Client,
    config: Config,
    prefs: Mutex<Prefs>,
    installs: Mutex<Installs>,
    gpu: OnceCell<Option<(String, u32)>>,
    extension_seen: AtomicI64,
    server_error: Mutex<Option<String>>,
    translated: AtomicU64,
    reused: AtomicU64,
}

impl App {
    pub fn open(config: Config) -> Result<Arc<Self>> {
        std::fs::create_dir_all(&config.data_dir)
            .with_context(|| say!("création de {}", "creating {}", config.data_dir.display()))?;
        let store = Store::open(&config.data_dir.join("subtranslate.db"))?;
        let prefs = store.load::<Prefs>("prefs").unwrap_or_default();
        say::set_locale(prefs.locale.as_deref());
        let http =
            reqwest::Client::builder().connect_timeout(Duration::from_secs(15)).user_agent("SubTranslateAI").build()?;
        // Le moteur est local : jamais de proxy, même si Windows en impose un.
        let local = reqwest::Client::builder().no_proxy().build()?;
        Ok(Arc::new(Self {
            store,
            translator: Engine::new(local.clone(), config.engine.clone()),
            listener: Engine::new(local, config.engine.clone()),
            scheduler: Scheduler::default(),
            http,
            config,
            prefs: Mutex::new(prefs),
            installs: Default::default(),
            gpu: OnceCell::new(),
            extension_seen: AtomicI64::new(0),
            server_error: Mutex::new(None),
            translated: AtomicU64::new(0),
            reused: AtomicU64::new(0),
        }))
    }

    pub fn prefs(&self) -> Prefs {
        self.prefs.lock().unwrap().clone()
    }

    pub async fn set_prefs(self: &Arc<Self>, next: Prefs) -> Result<()> {
        for (id, kind) in [(&next.translate_model, Kind::Translate), (&next.listen_model, Kind::Listen)] {
            if models::get(id).is_none_or(|m| m.kind != kind) {
                bail!("{}", say!("Modèle inconnu : {id}", "Unknown model: {id}"));
            }
        }
        let known = next.targets.iter().all(|t| crate::lang::get(t).is_some());
        if next.targets.is_empty() || next.targets.len() > 2 || !known {
            bail!("{}", say!("Choisis une ou deux langues.", "Choose one or two languages."));
        }
        let previous = self.prefs();
        self.store.persist("prefs", &next)?;
        *self.prefs.lock().unwrap() = next.clone();
        say::set_locale(next.locale.as_deref());
        let moved = previous.models_dir != next.models_dir || previous.idle_minutes != next.idle_minutes;
        if moved || previous.translate_model != next.translate_model {
            self.translator.stop().await;
            self.warm_up();
        }
        if moved || previous.listen_model != next.listen_model {
            self.listener.stop().await;
        }
        Ok(())
    }

    pub fn models_dir(&self) -> PathBuf {
        self.prefs().models_dir.unwrap_or_else(|| self.config.data_dir.join("models"))
    }
    pub(crate) fn translator_id(&self) -> &'static str {
        models::get(&self.prefs().translate_model).map_or("", |m| m.id)
    }
    fn idle(&self) -> Duration {
        Duration::from_secs(u64::from(self.prefs().idle_minutes.clamp(1, 240)) * 60)
    }

    pub async fn ensure_translator(&self) -> Result<()> {
        let model = models::get(&self.prefs().translate_model).with_context(|| say!("modèle inconnu", "unknown model"))?;
        self.translator.ensure(model, &self.models_dir(), self.idle()).await
    }
    pub async fn ensure_listener(&self) -> Result<()> {
        let model = models::get(&self.prefs().listen_model).with_context(|| say!("modèle inconnu", "unknown model"))?;
        self.listener.ensure(model, &self.models_dir(), self.idle()).await
    }

    /// Charge le modèle et prépare la carte graphique avant la première vidéo : le premier
    /// lot parallèle compile des programmes graphiques, ce qui prend plusieurs secondes.
    pub fn warm_up(self: &Arc<Self>) {
        const LINES: [&str; 8] = [
            "Hello.",
            "Where are you going?",
            "I told you not to come back here tonight.",
            "Yes.",
            "We have to leave before they find us.",
            "Really?",
            "He never said a word about it.",
            "Good luck.",
        ];
        let app = self.clone();
        tokio::spawn(async move {
            let installed =
                models::get(&app.prefs().translate_model).is_some_and(|m| m.installed(&app.models_dir()));
            if !installed || app.ensure_translator().await.is_err() {
                return;
            }
            futures_util::future::join_all(LINES.iter().map(|line| {
                let prompt = serde_json::json!(crate::prompt::translation(line, "fr", &[], &[]));
                let app = &app;
                async move { app.translator.chat(prompt, 24, 0.0).await.ok() }
            }))
            .await;
        });
    }

    pub fn start_install(self: &Arc<Self>, id: &str) -> Result<()> {
        let model = models::get(id).with_context(|| say!("modèle inconnu", "unknown model"))?;
        let mut installs = self.installs.lock().unwrap();
        if installs.get(model.id).is_some_and(|(i, _)| i.error.is_none()) {
            return Ok(());
        }
        installs.insert(model.id, (Install { done: 0, total: model.bytes(), error: None }, None));
        let app = self.clone();
        let task = tokio::spawn(async move { app.run_install(model).await });
        if let Some((_, handle)) = installs.get_mut(model.id) {
            *handle = Some(task.abort_handle());
        }
        Ok(())
    }

    async fn run_install(self: Arc<Self>, model: &'static Model) {
        let dir = self.models_dir();
        let result = models::install(&self.http, model, &dir, |done| {
            if let Some((i, _)) = self.installs.lock().unwrap().get_mut(model.id) {
                i.done = done;
            }
        })
        .await;
        match result {
            Ok(()) => {
                self.installs.lock().unwrap().remove(model.id);
                if self.prefs().translate_model == model.id {
                    self.warm_up();
                }
            }
            Err(error) => {
                if let Some((i, _)) = self.installs.lock().unwrap().get_mut(model.id) {
                    i.error = Some(format!("{error:#}"));
                }
            }
        }
    }

    /// Met en pause : la partie déjà reçue est gardée pour reprendre plus tard.
    pub fn cancel_install(&self, id: &str) {
        if let Some((_, Some(task))) = self.installs.lock().unwrap().remove(id) {
            task.abort();
        }
    }

    pub async fn remove_model(&self, id: &str) -> Result<()> {
        let model = models::get(id).with_context(|| say!("modèle inconnu", "unknown model"))?;
        self.cancel_install(id);
        match model.kind {
            Kind::Translate => self.translator.stop().await,
            Kind::Listen => self.listener.stop().await,
        }
        for file in model.files {
            let path = self.models_dir().join(file.name);
            for p in [path.with_extension("part"), path] {
                if p.exists() {
                    tokio::fs::remove_file(&p).await.with_context(|| say!("suppression de {}", "deleting {}", p.display()))?;
                }
            }
        }
        Ok(())
    }

    pub async fn gpu(&self) -> Option<(String, u32)> {
        self.gpu.get_or_init(|| engine::detect_gpu(&self.config.engine)).await.clone()
    }

    pub(crate) fn count(&self, line: &Line, targets: usize) {
        if line.error.is_none() {
            let counter = if line.cached { &self.reused } else { &self.translated };
            counter.fetch_add(targets as u64, Relaxed);
        }
    }
    pub(crate) fn extension_contact(&self) {
        self.extension_seen.store(crate::store::now(), Relaxed);
    }
    pub fn set_server_error(&self, error: Option<String>) {
        *self.server_error.lock().unwrap() = error;
    }

    pub async fn status(&self) -> Status {
        let (prefs, dir) = (self.prefs(), self.models_dir());
        let gpu = self.gpu().await;
        let seen = self.extension_seen.load(Relaxed);
        let installs: HashMap<_, _> =
            self.installs.lock().unwrap().iter().map(|(k, (i, _))| (*k, i.clone())).collect();
        Status {
            version: crate::VERSION,
            translator: self.translator.state(),
            listener: self.listener.state(),
            gpu,
            models: models::MODELS
                .iter()
                .map(|m| ModelStatus {
                    id: m.id,
                    kind: m.kind,
                    name: m.name,
                    license: m.license,
                    vram_mb: m.vram_mb,
                    bytes: m.bytes(),
                    installed: m.installed(&dir),
                    selected: m.id == prefs.translate_model || m.id == prefs.listen_model,
                    install: installs.get(m.id).cloned(),
                })
                .collect(),
            free_bytes: models::free_space(dir.ancestors().find(|p| p.exists()).unwrap_or(&dir)),
            models_dir: dir,
            extension_seen: (seen > 0).then(|| crate::store::now() - seen),
            server_error: self.server_error.lock().unwrap().clone(),
            translated: self.translated.load(Relaxed),
            reused: self.reused.load(Relaxed),
            remembered: self.store.line_count(),
        }
    }

    pub async fn shutdown(&self) {
        self.translator.stop().await;
        self.listener.stop().await;
    }
}
