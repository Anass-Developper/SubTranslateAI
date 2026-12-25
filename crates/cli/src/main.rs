//! Version en ligne de commande : serveur sans fenêtre, traduction de fichiers, modèles.

use anyhow::{Context, Result, bail};
use clap::{Parser, Subcommand};
use std::io::Write;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};
use subtranslate_core::{App, Config, PORT, engine, files::Progress, models, server, translate};

#[derive(Parser)]
#[command(name = "subtranslate", version, about = "Sous-titres bilingues, traduits sur ta machine")]
struct Cli {
    /// Dossier des données (modèles, mémoire de traduction)
    #[arg(long, global = true, env = "SUBTRANSLATE_DATA")]
    data: Option<PathBuf>,
    /// Chemin de llama-server
    #[arg(long, global = true, env = "SUBTRANSLATE_ENGINE")]
    engine: Option<PathBuf>,
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Démarre l'API locale pour l'extension
    Serve {
        #[arg(long, default_value_t = PORT)]
        port: u16,
    },
    /// Traduit une phrase
    Say {
        text: String,
        #[arg(short, long, value_delimiter = ',', default_value = "fr,zh")]
        to: Vec<String>,
    },
    /// Traduit un fichier de sous-titres, ou sous-titre une vidéo
    File {
        path: PathBuf,
        #[arg(short, long, value_delimiter = ',', default_value = "fr,zh")]
        to: Vec<String>,
        /// Garde aussi le texte d'origine
        #[arg(long)]
        keep_source: bool,
    },
    /// Liste les modèles, ou en télécharge un
    Models { install: Option<String> },
    /// Choisit le modèle de traduction ou d'écoute à utiliser
    Use { model: String },
}

#[tokio::main]
async fn main() -> Result<()> {
    let cli = Cli::parse();
    let home = if cfg!(target_os = "macos") {
        std::env::var_os("HOME").map(|home| PathBuf::from(home).join("Library/Application Support"))
    } else {
        std::env::var_os("LOCALAPPDATA").or_else(|| std::env::var_os("HOME")).map(PathBuf::from)
    };
    let data_dir = match cli.data {
        Some(dir) => dir,
        None => home.context("dossier utilisateur introuvable")?.join("SubTranslateAI"),
    };
    let server = cli.engine.unwrap_or_else(|| data_dir.join("engine").join(engine::EXECUTABLE));
    let app = App::open(Config { data_dir, engine: server })?;
    let result = run(&app, cli.command).await;
    app.shutdown().await;
    result
}

async fn run(app: &Arc<App>, command: Command) -> Result<()> {
    match command {
        Command::Serve { port } => {
            let listener = server::bind(port).await?;
            println!("SubTranslateAI écoute sur http://127.0.0.1:{port} (Ctrl+C pour arrêter)");
            app.warm_up();
            tokio::select! {
                result = server::run(app.clone(), listener) => result?,
                _ = tokio::signal::ctrl_c() => {}
            }
        }
        Command::Say { text, to } => {
            let started = Instant::now();
            let cue = translate::Cue { id: String::new(), text, context: vec![] };
            let request = translate::Request {
                cues: vec![cue],
                source: None,
                targets: to,
                priority: Default::default(),
                romanize: false,
            };
            for line in app.translate(request).await? {
                if let Some(error) = line.error {
                    bail!(error);
                }
                for (lang, text) in line.lines {
                    println!("{lang}  {text}");
                }
            }
            eprintln!("{} ms", started.elapsed().as_millis());
        }
        Command::File { path, to, keep_source } => {
            let started = Instant::now();
            let show = |p| {
                let (label, ratio) = match p {
                    Progress::Listening { ratio } => ("Écoute    ", ratio),
                    Progress::Translating { ratio } => ("Traduction", ratio),
                };
                eprint!("\r{label} {:3.0} %", ratio * 100.0);
                std::io::stderr().flush().ok();
            };
            let output = app.process_file(&path, &to, keep_source, show).await?;
            eprintln!();
            println!("{} ({} répliques, {:.1} s)", output.path.display(), output.cues, started.elapsed().as_secs_f32());
            if output.missed > 0 {
                println!("{} répliques n'ont pas pu être traduites.", output.missed);
            }
        }
        Command::Models { install: None } => {
            for m in app.status().await.models {
                let mark = if m.installed { "installé" } else { "absent" };
                println!("{:<16} {:>5} Mo  {mark}{}", m.id, m.bytes / 1_000_000, if m.selected { " (choisi)" } else { "" });
            }
        }
        Command::Models { install: Some(id) } => {
            let model = models::get(&id).context("modèle inconnu")?;
            app.start_install(model.id)?;
            loop {
                tokio::time::sleep(Duration::from_millis(300)).await;
                let status = app.status().await;
                let m = status.models.iter().find(|m| m.id == id).context("modèle inconnu")?;
                match &m.install {
                    None => break,
                    Some(i) if i.error.is_some() => bail!(i.error.clone().unwrap_or_default()),
                    Some(i) => eprint!("\r{:3.0} %", i.done as f64 * 100.0 / i.total as f64),
                }
            }
            println!("\r{} installé", model.name);
        }
        Command::Use { model } => {
            let model = models::get(&model).context("modèle inconnu")?;
            let mut prefs = app.prefs();
            match model.kind {
                models::Kind::Translate => prefs.translate_model = model.id.into(),
                models::Kind::Listen => prefs.listen_model = model.id.into(),
            }
            app.set_prefs(prefs).await?;
            println!("{} est maintenant utilisé", model.name);
        }
    }
    Ok(())
}
