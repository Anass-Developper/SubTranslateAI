//! Traduit un fichier de sous-titres, ou sous-titre une vidéo.

use crate::say;
use crate::asr::{Pace, Segment, Segmenter, to_cues};
use crate::subs::{self, Cue};
use crate::translate::{Cue as Line, Priority, Request};
use crate::{App, lang, media};
use anyhow::{Context, Result, anyhow, bail};
use futures_util::{StreamExt, stream};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::Arc;

const SUBTITLES: &[&str] = &["srt", "vtt", "ass", "ssa"];
const MAX_SUBTITLE_BYTES: u64 = 16 << 20;
const BATCH: usize = 24;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "step", rename_all = "lowercase")]
pub enum Progress {
    Listening { ratio: f32 },
    Translating { ratio: f32 },
}

#[derive(Debug, Clone, Serialize)]
pub struct Output {
    pub path: PathBuf,
    pub cues: usize,
    /// Répliques laissées dans leur langue d'origine faute de traduction.
    pub missed: usize,
    pub source: Option<&'static str>,
}

fn extension(path: &Path) -> String {
    path.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default()
}

impl App {
    /// Écrit un `.srt` à côté du fichier d'origine, sans jamais rien écraser.
    pub async fn process_file(
        self: &Arc<Self>,
        path: &Path,
        targets: &[String],
        keep_source: bool,
        progress: impl Fn(Progress) + Send + Sync,
    ) -> Result<Output> {
        if targets.iter().any(|t| lang::get(t).is_none()) {
            bail!("{}", say!("Langue inconnue.", "Unknown language."));
        }
        let ext = extension(path);
        let (cues, heard) = if SUBTITLES.contains(&ext.as_str()) {
            if std::fs::metadata(path)?.len() > MAX_SUBTITLE_BYTES {
                bail!("{}", say!("Ce fichier de sous-titres est anormalement gros.", "This subtitle file is unusually large."));
            }
            (subs::parse(&subs::decode(&std::fs::read(path)?))?, None)
        } else if media::EXTENSIONS.contains(&ext.as_str()) {
            self.transcribe(path, &progress).await?
        } else {
            bail!("{}", say!("Format non pris en charge : .{ext}", "Unsupported format: .{ext}"));
        };
        let source = heard.or_else(|| lang::detect_many(cues.iter().map(|c| c.text.as_str())));
        let (translated, missed) = self.translate_cues(&cues, source, targets, keep_source, &progress).await?;
        let path = write_beside(path, targets, &subs::to_srt(&translated))?;
        Ok(Output { path, cues: translated.len(), missed, source })
    }

    async fn transcribe(
        self: &Arc<Self>,
        path: &Path,
        progress: &(impl Fn(Progress) + Send + Sync),
    ) -> Result<(Vec<Cue>, Option<&'static str>)> {
        self.ensure_listener().await?;
        let (sender, receiver) = tokio::sync::mpsc::channel::<(Segment, f32)>(4);
        let owned = path.to_owned();
        let decoder = tokio::task::spawn_blocking(move || {
            let mut segmenter = Segmenter::new(Pace::FILE);
            media::decode(&owned, |samples, ratio| {
                segmenter.push(samples).into_iter().all(|s| sender.blocking_send((s, ratio)).is_ok())
            })?;
            if let Some(last) = segmenter.finish() {
                sender.blocking_send((last, 1.0)).ok();
            }
            anyhow::Ok(())
        });
        let segments = stream::unfold(receiver, |mut r| async move { r.recv().await.map(|s| (s, r)) });
        let mut heard = std::pin::pin!(
            segments
                .map(|(segment, ratio)| async move {
                    let heard = self.hear(&segment.samples).await;
                    (segment, ratio, heard)
                })
                .buffered(2)
        );
        let (mut cues, mut languages) = (Vec::new(), Vec::new());
        while let Some((segment, ratio, result)) = heard.next().await {
            if let Some(h) = result? {
                languages.extend(h.lang);
                cues.extend(to_cues(&segment, &h.text));
            }
            progress(Progress::Listening { ratio });
        }
        decoder.await.map_err(|_| anyhow!("{}", say!("Le décodage s'est interrompu.", "Decoding stopped unexpectedly.")))??;
        if cues.is_empty() {
            bail!("{}", say!("Aucune parole reconnue dans ce fichier.", "No speech was recognized in this file."));
        }
        let most = languages.iter().max_by_key(|l| languages.iter().filter(|o| o == l).count()).copied();
        Ok((cues, most))
    }

    async fn translate_cues(
        &self,
        cues: &[Cue],
        source: Option<&'static str>,
        targets: &[String],
        keep_source: bool,
        progress: &(impl Fn(Progress) + Send + Sync),
    ) -> Result<(Vec<Cue>, usize)> {
        let (mut out, mut missed) = (Vec::with_capacity(cues.len()), 0);
        for start in (0..cues.len()).step_by(BATCH) {
            let batch = &cues[start..cues.len().min(start + BATCH)];
            let lines = batch.iter().enumerate().map(|(i, cue)| Line {
                id: i.to_string(),
                text: cue.text.clone(),
                context: cues[(start + i).saturating_sub(2)..start + i].iter().map(|c| c.text.clone()).collect(),
            });
            let request = Request {
                cues: lines.collect(),
                source: source.map(str::to_owned),
                targets: targets.to_vec(),
                priority: Priority::Ahead,
                romanize: false,
            };
            let translated = self.translate(request).await?;
            if translated.iter().all(|l| l.error.is_some()) {
                bail!(translated[0].error.clone().unwrap_or_default());
            }
            for (cue, line) in batch.iter().zip(translated) {
                missed += usize::from(line.error.is_some());
                let mut shown: Vec<&str> = targets.iter().filter_map(|t| line.lines.get(t)).map(String::as_str).collect();
                // Inutile de répéter l'original quand il est déjà l'une des langues demandées.
                if shown.is_empty() || (keep_source && !shown.contains(&cue.text.as_str())) {
                    shown.insert(0, &cue.text);
                }
                let text = shown.iter().map(|s| subs::wrap(s)).collect::<Vec<_>>().join("\n");
                out.push(Cue { text, ..cue.clone() });
            }
            progress(Progress::Translating { ratio: out.len() as f32 / cues.len() as f32 });
        }
        Ok((out, missed))
    }
}

fn write_beside(source: &Path, targets: &[String], content: &str) -> Result<PathBuf> {
    use std::io::Write;
    let stem = source.file_stem().with_context(|| say!("nom de fichier invalide", "invalid file name"))?.to_string_lossy();
    let tag = targets.join("-");
    for n in 1..1000 {
        let name = if n == 1 { format!("{stem}.{tag}.srt") } else { format!("{stem}.{tag} ({n}).srt") };
        let path = source.with_file_name(name);
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(mut file) => {
                // Certains lecteurs vidéo ne reconnaissent l'UTF-8 qu'avec cette marque.
                file.write_all("\u{FEFF}".as_bytes())?;
                file.write_all(content.as_bytes())?;
                return Ok(path);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e).with_context(|| say!("Impossible d'écrire dans ce dossier ({}).", "Cannot write to this folder ({}).", path.display())),
        }
    }
    bail!("{}", say!("Trop de versions de ce fichier existent déjà.", "Too many versions of this file already exist."))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn never_overwrites() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("film.srt");
        let targets = ["fr".to_owned(), "zh".to_owned()];
        let a = write_beside(&source, &targets, "a").unwrap();
        let b = write_beside(&source, &targets, "b").unwrap();
        assert_eq!(a.file_name().unwrap(), "film.fr-zh.srt");
        assert_eq!(b.file_name().unwrap(), "film.fr-zh (2).srt");
        assert_eq!(std::fs::read_to_string(a).unwrap(), "\u{FEFF}a");
    }
}
