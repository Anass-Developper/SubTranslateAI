//! Pilotage de `llama-server` : un processus par modèle, fermé avec l'application.

use crate::say;
use crate::models::Model;
use anyhow::{Context, Result, bail};
use serde::Serialize;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};

pub const SLOTS: usize = 8;
/// Nom du programme livré dans le dossier du moteur.
pub const EXECUTABLE: &str = if cfg!(windows) { "llama-server.exe" } else { "llama-server" };

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "state", rename_all = "lowercase")]
pub enum State {
    Stopped,
    Starting,
    Ready { model: String },
    Failed { reason: String },
}

struct Running {
    child: Child,
    #[cfg(windows)]
    _job: job::Job,
    #[cfg(unix)]
    _guard: Child,
    base: String,
    key: String,
    model: &'static str,
}

/// Un emplacement de moteur (traduction ou écoute) démarré à la demande.
pub struct Engine {
    http: reqwest::Client,
    exe: PathBuf,
    running: tokio::sync::RwLock<Option<Running>>,
    state: Mutex<State>,
    log: Arc<Mutex<Vec<String>>>,
}

impl Engine {
    pub fn new(http: reqwest::Client, exe: PathBuf) -> Self {
        Self { http, exe, running: Default::default(), state: Mutex::new(State::Stopped), log: Default::default() }
    }

    pub fn state(&self) -> State {
        self.state.lock().unwrap().clone()
    }
    pub fn log_tail(&self) -> Vec<String> {
        self.log.lock().unwrap().clone()
    }
    fn set(&self, state: State) {
        *self.state.lock().unwrap() = state;
    }

    pub async fn stop(&self) {
        *self.running.write().await = None;
        self.set(State::Stopped);
    }

    /// Démarre le modèle s'il ne tourne pas déjà. Les appels simultanés attendent le même démarrage.
    pub async fn ensure(&self, model: &'static Model, dir: &Path, idle: Duration) -> Result<()> {
        let mut slot = self.running.write().await;
        if let Some(r) = &mut *slot
            && r.model == model.id
            && matches!(r.child.try_wait(), Ok(None))
        {
            return Ok(());
        }
        *slot = None;
        self.set(State::Starting);
        match self.launch(model, dir, idle).await {
            Ok(running) => {
                *slot = Some(running);
                self.set(State::Ready { model: model.id.to_owned() });
                Ok(())
            }
            Err(error) => {
                self.set(State::Failed { reason: format!("{error:#}") });
                Err(error)
            }
        }
    }

    async fn launch(&self, model: &'static Model, dir: &Path, idle: Duration) -> Result<Running> {
        if !self.exe.is_file() {
            bail!("{}", say!("Le moteur est introuvable ({}). Réinstalle SubTranslateAI.", "The engine is missing ({}). Reinstall SubTranslateAI.", self.exe.display()));
        }
        if !model.installed(dir) {
            bail!("{}", say!("Le modèle {} n'est pas installé.", "The {} model is not installed.", model.name));
        }
        let port = std::net::TcpListener::bind("127.0.0.1:0")?.local_addr()?.port();
        let key: String = (0..32).map(|_| format!("{:x}", rand::random_range(0..16u8))).collect();
        let projector = model.projector(dir);
        let (slots, context) = if projector.is_some() { (2, 8192) } else { (SLOTS, SLOTS * 1024) };
        let mut command = Command::new(&self.exe);
        command
            .arg("-m")
            .arg(model.weights(dir))
            .args(["--host", "127.0.0.1", "--jinja", "--no-webui", "--kv-unified", "--offline"])
            .args(["--port", &port.to_string(), "-c", &context.to_string(), "--parallel", &slots.to_string()])
            .args(["--sleep-idle-seconds", &idle.as_secs().max(30).to_string()])
            // La clé passe par l'environnement : elle n'apparaît pas dans la liste des processus.
            .env("LLAMA_API_KEY", &key)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        if let Some(p) = projector {
            command.arg("--mmproj").arg(p);
        }
        #[cfg(windows)]
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        let mut child = command.spawn().with_context(|| say!("lancement du moteur", "starting the engine"))?;
        #[cfg(windows)]
        let job = job::Job::holding(&child)?;
        #[cfg(unix)]
        let guard = guard(&child)?;

        let log = self.log.clone();
        log.lock().unwrap().clear();
        let mut lines = BufReader::new(child.stderr.take().expect("stderr redirigé")).lines();
        tokio::spawn(async move {
            while let Ok(Some(line)) = lines.next_line().await {
                let mut log = log.lock().unwrap();
                if log.len() >= 200 {
                    log.remove(0);
                }
                log.push(line);
            }
        });

        let base = format!("http://127.0.0.1:{port}");
        let deadline = Instant::now() + Duration::from_secs(180);
        loop {
            if let Some(status) = child.try_wait()? {
                tokio::time::sleep(Duration::from_millis(100)).await;
                let reason = self.log_tail().iter().rev().find(|l| l.contains("error") || l.contains("failed")).cloned().unwrap_or_default();
                bail!("{}", say!("Le moteur s'est arrêté au démarrage ({status}). {reason}", "The engine stopped while starting ({status}). {reason}"));
            }
            if self.http.get(format!("{base}/health")).timeout(Duration::from_secs(2)).send().await.is_ok_and(|r| r.status().is_success()) {
                break;
            }
            if Instant::now() > deadline {
                bail!("{}", say!("Le moteur ne répond pas après 3 minutes.", "The engine has not answered after 3 minutes."));
            }
            tokio::time::sleep(Duration::from_millis(120)).await;
        }
        Ok(Running {
            child,
            #[cfg(windows)]
            _job: job,
            #[cfg(unix)]
            _guard: guard,
            base,
            key,
            model: model.id,
        })
    }

    /// Traduit une consigne. L'abandon du futur annule la génération.
    pub async fn chat(&self, content: Value, max_tokens: usize, temperature: f32) -> Result<(String, Option<String>)> {
        self.send(json!({
            "messages": [{ "role": "user", "content": content }],
            "temperature": temperature,
            "top_k": if temperature == 0.0 { 1 } else { 20 },
            "top_p": 0.6,
            "repeat_penalty": 1.05,
            "max_tokens": max_tokens,
            "seed": 42,
        }))
        .await
    }

    /// Transcrit un extrait sonore ; la langue reconnue arrive dans le second champ.
    pub async fn listen(&self, content: Value, max_tokens: usize) -> Result<(String, Option<String>)> {
        self.send(json!({
            "messages": [{ "role": "user", "content": content }],
            "temperature": 0,
            "max_tokens": max_tokens,
        }))
        .await
    }

    async fn send(&self, body: Value) -> Result<(String, Option<String>)> {
        let (base, key) = {
            let guard = self.running.read().await;
            let r = guard.as_ref().with_context(|| say!("Le moteur n'est pas démarré.", "The engine is not running."))?;
            (r.base.clone(), r.key.clone())
        };
        let response = self
            .http
            .post(format!("{base}/v1/chat/completions"))
            .bearer_auth(key)
            .timeout(Duration::from_secs(90))
            .json(&body)
            .send()
            .await
            .with_context(|| say!("Le moteur local ne répond plus.", "The local engine stopped answering."))?;
        let status = response.status();
        let data: Value = response.json().await.with_context(|| say!("réponse illisible du moteur", "unreadable answer from the engine"))?;
        if !status.is_success() {
            let reason = data["error"]["message"].as_str().unwrap_or("raison inconnue");
            bail!("{}", say!("Le moteur a refusé la requête ({status}) : {reason}", "The engine refused the request ({status}): {reason}"));
        }
        let message = &data["choices"][0]["message"];
        let field = |name: &str| message[name].as_str().map(str::to_owned);
        Ok((field("content").unwrap_or_default(), field("reasoning_content")))
    }
}

/// Carte graphique vue par le moteur, avec sa mémoire totale en Mio.
pub async fn detect_gpu(exe: &Path) -> Option<(String, u32)> {
    let mut command = Command::new(exe);
    command.arg("--list-devices").stdin(Stdio::null()).stderr(Stdio::piped()).stdout(Stdio::piped());
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    let output = tokio::time::timeout(Duration::from_secs(20), command.output()).await.ok()?.ok()?;
    let text = String::from_utf8_lossy(&output.stdout).into_owned() + &String::from_utf8_lossy(&output.stderr);
    parse_devices(&text)
}

fn parse_devices(text: &str) -> Option<(String, u32)> {
    text.lines()
        .filter_map(|line| {
            let (device, rest) = line.trim().split_once(": ")?;
            if !device.chars().last()?.is_ascii_digit() || device.contains(' ') {
                return None;
            }
            let (name, memory) = rest.rsplit_once(" (")?;
            let total = memory.split(" MiB").next()?.trim().parse().ok()?;
            Some((name.to_owned(), total))
        })
        .max_by_key(|(_, total)| *total)
}

/// Ferme le moteur même si l'application plante : ce petit processus attend la fin de son
/// entrée, que le système ferme avec l'application, puis arrête le moteur.
#[cfg(unix)]
fn guard(engine: &Child) -> Result<Child> {
    let pid = engine.id().with_context(|| say!("lancement du moteur", "starting the engine"))?;
    Command::new("/bin/sh")
        .args(["-c", "trap '' INT TERM HUP; read -r _; kill -9 \"$0\" 2>/dev/null", &pid.to_string()])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .with_context(|| say!("lancement du moteur", "starting the engine"))
}

#[cfg(windows)]
mod job {
    //! Attache le moteur à l'application : Windows le ferme même si elle plante.
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::System::JobObjects::*;

    pub struct Job(HANDLE);
    unsafe impl Send for Job {}
    unsafe impl Sync for Job {}

    impl Job {
        pub fn holding(child: &tokio::process::Child) -> anyhow::Result<Self> {
            unsafe {
                let job = Job(CreateJobObjectW(None, None)?);
                let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                SetInformationJobObject(job.0, JobObjectExtendedLimitInformation, (&raw const info).cast(), size_of_val(&info) as u32)?;
                if let Some(handle) = child.raw_handle() {
                    AssignProcessToJobObject(job.0, HANDLE(handle))?;
                }
                Ok(job)
            }
        }
    }
    impl Drop for Job {
        fn drop(&mut self) {
            unsafe { CloseHandle(self.0).ok() };
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn reads_the_device_list() {
        let text = "load_backend: loaded Vulkan backend\nAvailable devices:\n  Vulkan0: Intel(R) UHD Graphics 630 (7980 MiB, 7000 MiB free)\n  Vulkan1: NVIDIA GeForce RTX 3070 (8232 MiB, 7294 MiB free)\n";
        assert_eq!(super::parse_devices(text), Some(("NVIDIA GeForce RTX 3070".into(), 8232)));
        assert_eq!(super::parse_devices("Available devices:\n"), None);
        let mac = "Available devices:\n  MTL0: Apple M2 Pro (12124 MiB, 12123 MiB free)\n  BLAS: Accelerate (0 MiB, 0 MiB free)\n";
        assert_eq!(super::parse_devices(mac), Some(("Apple M2 Pro".into(), 12124)));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn the_engine_dies_with_the_application() {
        let mut engine = tokio::process::Command::new("sleep").arg("60").spawn().unwrap();
        let mut guard = super::guard(&engine).unwrap();
        assert!(engine.try_wait().unwrap().is_none());
        drop(guard.stdin.take()); // ce que fait le système quand l'application disparaît
        let status = tokio::time::timeout(std::time::Duration::from_secs(5), engine.wait()).await.unwrap().unwrap();
        assert!(!status.success());
    }
}
