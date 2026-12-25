//! Traduction des répliques : cache, contexte, contrôle qualité, parallélisme.

use crate::say;
use crate::{App, glossary::Glossary, lang, prompt, romanize, store, text};
use anyhow::Result;
use futures_util::future::join_all;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex, Weak};
use tokio::sync::{OnceCell, Semaphore};

pub const MAX_CUES: usize = 40;
pub const MAX_TEXT: usize = 2_000;
const MAX_CONTEXT: usize = 3;

#[derive(Debug, Clone, Deserialize)]
pub struct Cue {
    pub id: String,
    pub text: String,
    #[serde(default)]
    pub context: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Priority {
    /// Réplique à l'écran ou sur le point d'y être.
    #[default]
    Now,
    /// Préchargement : laisse toujours des places libres pour l'écran.
    Ahead,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Request {
    pub cues: Vec<Cue>,
    /// Code de langue, étiquette de piste (« en-US ») ou absent pour détecter.
    #[serde(default)]
    pub source: Option<String>,
    pub targets: Vec<String>,
    #[serde(default)]
    pub priority: Priority,
    #[serde(default)]
    pub romanize: bool,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct Line {
    pub id: String,
    pub source: Option<&'static str>,
    pub lines: BTreeMap<String, String>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub readings: BTreeMap<String, Vec<romanize::Ruby>>,
    pub cached: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

type Flight = Arc<OnceCell<String>>;

pub struct Scheduler {
    slots: Semaphore,
    ahead: Semaphore,
    flights: Mutex<HashMap<[u8; 32], Weak<OnceCell<String>>>>,
    glossary: Glossary,
}

impl Default for Scheduler {
    fn default() -> Self {
        Self {
            slots: Semaphore::new(crate::engine::SLOTS),
            ahead: Semaphore::new(crate::engine::SLOTS - 3),
            flights: Default::default(),
            glossary: Default::default(),
        }
    }
}

impl Scheduler {
    /// Deux demandes identiques partagent un seul calcul ; si l'une abandonne, l'autre reprend.
    fn flight(&self, key: [u8; 32]) -> Flight {
        let mut flights = self.flights.lock().unwrap();
        if let Some(f) = flights.get(&key).and_then(Weak::upgrade) {
            return f;
        }
        if flights.len() > 512 {
            flights.retain(|_, f| f.strong_count() > 0);
        }
        let f = Flight::default();
        flights.insert(key, Arc::downgrade(&f));
        f
    }
}

impl App {
    pub async fn translate(&self, request: Request) -> Result<Vec<Line>> {
        let texts: Vec<String> = request.cues.iter().map(|c| text::clean(&c.text)).collect();
        let hint = request
            .source
            .as_deref()
            .and_then(lang::from_tag)
            .or_else(|| {
                // Une réplique seule est trop courte : les précédentes aident à reconnaître la langue.
                let context = request.cues.iter().flat_map(|c| &c.context);
                lang::detect_many(texts.iter().chain(context).map(String::as_str))
            });
        let jobs = request.cues.iter().zip(&texts).map(|(cue, clean)| self.translate_cue(cue, clean, hint, &request));
        Ok(join_all(jobs).await)
    }

    async fn translate_cue(&self, cue: &Cue, clean: &str, hint: Option<&'static str>, request: &Request) -> Line {
        // L'écriture de la réplique prime sur la langue annoncée de la piste.
        let source = match (lang::by_script(clean), hint) {
            (Some("zh"), Some(h @ ("zh-Hant" | "yue" | "ja"))) => Some(h),
            (Some(s), _) => Some(s),
            (None, h) => h,
        };
        let mut line = Line { id: cue.id.clone(), source, cached: true, ..Default::default() };
        let context: Vec<String> =
            cue.context.iter().map(|c| text::clean(c)).filter(|c| !text::is_untranslatable(c)).collect();
        let context = &context[context.len().saturating_sub(MAX_CONTEXT)..];
        let results = join_all(request.targets.iter().map(|target| async move {
            if source == Some(target.as_str()) || text::is_untranslatable(clean) {
                return (target, Ok((clean.to_owned(), true)));
            }
            (target, self.translate_line(clean, target, context, request.priority).await)
        }))
        .await;
        for (target, result) in results {
            match result {
                Ok((output, cached)) => {
                    line.cached &= cached;
                    if request.romanize && target == "zh" {
                        line.readings.insert(target.clone(), romanize::pinyin(&output));
                    }
                    line.lines.insert(target.clone(), output);
                }
                Err(error) => {
                    line.cached = false;
                    line.error = Some(format!("{error:#}"));
                }
            }
        }
        self.count(&line, request.targets.len());
        line
    }

    async fn translate_line(
        &self,
        clean: &str,
        target: &str,
        context: &[String],
        priority: Priority,
    ) -> Result<(String, bool)> {
        let terms = self.scheduler.glossary.terms(clean, context, target, store::now());
        // Le glossaire change la traduction : il compte dans la clé, mais seulement s'il sert.
        let imposed = terms.iter().map(|(name, wanted)| format!("{name}={wanted}"));
        let identity: Vec<String> = context.iter().cloned().chain(imposed).collect();
        let key = store::key(self.translator_id(), target, clean, &identity);
        if let Some(hit) = self.store.line(&key) {
            return Ok((hit, true));
        }
        let flight = self.scheduler.flight(key);
        let output = flight
            .get_or_try_init(|| async {
                let _ahead = match priority {
                    Priority::Ahead => Some(self.scheduler.ahead.acquire().await?),
                    Priority::Now => None,
                };
                let _slot = self.scheduler.slots.acquire().await?;
                self.ensure_translator().await?;
                let (output, sound) = self.generate(clean, target, context, &terms).await?;
                if sound {
                    self.store.remember(&key, &output)?;
                }
                anyhow::Ok(output)
            })
            .await?;
        Ok((output.clone(), false))
    }

    /// Trois essais de plus en plus libres. Le booléen dit si la sortie mérite d'être mémorisée.
    async fn generate(&self, clean: &str, target: &str, context: &[String], terms: &[(&str, &str)]) -> Result<(String, bool)> {
        let budget = clean.chars().count() * 3 + 48;
        let mut fallback = None;
        for (context, temperature) in [(context, 0.0), (&[][..], 0.0), (&[][..], 0.7)] {
            let prompt = json!(prompt::translation(clean, target, context, terms));
            let (raw, _) = self.translator.chat(prompt, budget, temperature).await?;
            match text::flaw(clean, &raw, target) {
                None => return Ok((text::polish(&raw, target), true)),
                Some(text::Flaw::Empty) => {}
                Some(_) => {
                    fallback = raw.lines().find(|l| !l.trim().is_empty()).map(|l| text::polish(l, target));
                }
            }
        }
        fallback
            .map(|f| (f, false))
            .ok_or_else(|| anyhow::anyhow!("{}", say!("Le modèle n'a rien renvoyé pour cette réplique.", "The model returned nothing for this line.")))
    }
}
