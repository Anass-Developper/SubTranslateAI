//! Cœur de SubTranslateAI : moteur local, traduction, transcription, fichiers.

pub mod asr;
pub mod engine;
pub mod files;
pub mod glossary;
pub mod lang;
pub mod media;
pub mod models;
pub mod phrases;
pub mod prompt;
pub mod romanize;
pub mod say;
pub mod server;
pub mod store;
pub mod subs;
pub mod text;
pub mod translate;

mod app;
pub use app::{App, Config, Prefs, Status};

/// Port local de l'API. Différent de celui de la v1 (47831) pour que les deux
/// versions puissent être installées en même temps.
pub const PORT: u16 = 47841;
pub const VERSION: &str = env!("CARGO_PKG_VERSION");
/// Identifiants des extensions officielles, un par ligne. Le premier découle de la clé
/// publique du manifeste ; celui du Chrome Web Store s'ajoutera à la suite.
pub const EXTENSION_IDS: &str = include_str!("extension-ids.txt");
