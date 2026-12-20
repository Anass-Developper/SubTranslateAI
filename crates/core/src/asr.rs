//! Écoute : repère la parole, la transcrit, puis la découpe en sous-titres.

use crate::{App, lang, subs::Cue, text};
use anyhow::Result;
use base64::{Engine as _, prelude::BASE64_STANDARD};
use serde_json::json;
use std::collections::VecDeque;

pub const RATE: usize = 16_000;
/// Une trame de détection : 16 ms.
const FRAME: usize = 256;
const PREROLL: usize = 15; // 240 ms gardées avant la parole, pour ne pas couper l'attaque
const MIN_VOICED: usize = 12; // moins de 190 ms de voix : bruit

#[derive(Debug, Clone, Copy)]
pub struct Pace {
    /// Silence qui termine une réplique, en trames.
    pub hangover: usize,
    /// Durée maximale avant de couper au creux le plus calme, en trames.
    pub longest: usize,
}

impl Pace {
    /// En direct : couper vite pour afficher vite.
    pub const LIVE: Self = Self { hangover: 26, longest: 440 };
    /// Sur un fichier : des phrases plus complètes se transcrivent mieux.
    pub const FILE: Self = Self { hangover: 34, longest: 750 };
}

#[derive(Debug, Clone)]
pub struct Segment {
    pub start_ms: u64,
    pub end_ms: u64,
    pub samples: Vec<i16>,
}

fn ms(sample: usize) -> u64 {
    (sample * 1000 / RATE) as u64
}

/// Découpe un flux audio continu en segments de parole.
pub struct Segmenter {
    detector: Box<dyn FnMut(&[i16]) -> f32 + Send>,
    pace: Pace,
    pending: Vec<i16>,
    preroll: VecDeque<Vec<i16>>,
    speech: Option<Speech>,
    level: f32,
    attack: usize,
    /// Position, en échantillons, de la prochaine trame.
    position: usize,
}

struct Speech {
    start: usize,
    samples: Vec<i16>,
    levels: Vec<f32>,
    quiet: usize,
}

impl Speech {
    fn close(mut self, trailing: usize) -> Option<Segment> {
        let voiced = self.levels.iter().filter(|l| **l >= 0.5).count();
        if voiced < MIN_VOICED {
            return None;
        }
        // On garde un peu de silence final : le modèle entend mieux la fin des mots.
        let drop = trailing.saturating_sub(8) * FRAME;
        self.samples.truncate(self.samples.len().saturating_sub(drop));
        Some(Segment { start_ms: ms(self.start), end_ms: ms(self.start + self.samples.len()), samples: self.samples })
    }
}

impl Segmenter {
    pub fn new(pace: Pace) -> Self {
        let mut detector = earshot::Detector::default_boxed();
        Self::with_detector(pace, Box::new(move |frame| detector.predict(frame).as_f32()))
    }

    fn with_detector(pace: Pace, detector: Box<dyn FnMut(&[i16]) -> f32 + Send>) -> Self {
        Self {
            detector,
            pace,
            pending: Vec::new(),
            preroll: VecDeque::new(),
            speech: None,
            level: 0.0,
            attack: 0,
            position: 0,
        }
    }

    pub fn push(&mut self, samples: &[i16]) -> Vec<Segment> {
        self.pending.extend_from_slice(samples);
        let pending = std::mem::take(&mut self.pending);
        let mut frames = pending.chunks_exact(FRAME);
        let out = frames.by_ref().filter_map(|f| self.frame(f)).collect();
        self.pending = frames.remainder().to_vec();
        out
    }

    fn frame(&mut self, frame: &[i16]) -> Option<Segment> {
        self.level = self.level * 0.4 + (self.detector)(frame) * 0.6;
        self.position += FRAME;
        let Some(speech) = &mut self.speech else {
            self.preroll.push_back(frame.to_vec());
            if self.preroll.len() > PREROLL {
                self.preroll.pop_front();
            }
            self.attack = if self.level >= 0.5 { self.attack + 1 } else { 0 };
            if self.attack >= 3 {
                let samples: Vec<i16> = self.preroll.drain(..).flatten().collect();
                let mut levels = vec![0.0; samples.len() / FRAME];
                let known = levels.len().saturating_sub(self.attack);
                levels[known..].fill(self.level);
                self.speech = Some(Speech { start: self.position - samples.len(), samples, levels, quiet: 0 });
                self.attack = 0;
            }
            return None;
        };
        speech.samples.extend_from_slice(frame);
        speech.levels.push(self.level);
        speech.quiet = if self.level < 0.35 { speech.quiet + 1 } else { 0 };
        if speech.quiet >= self.pace.hangover {
            let quiet = speech.quiet;
            return self.speech.take()?.close(quiet);
        }
        if speech.levels.len() >= self.pace.longest {
            return self.cut();
        }
        None
    }

    /// Parole ininterrompue : coupe au moment le plus calme de la seconde moitié.
    fn cut(&mut self) -> Option<Segment> {
        let mut head = self.speech.take()?;
        let half = head.levels.len() / 2;
        let at = (half..head.levels.len()).min_by(|a, b| head.levels[*a].total_cmp(&head.levels[*b]))?.max(1);
        let tail = Speech {
            start: head.start + at * FRAME,
            samples: head.samples.split_off(at * FRAME),
            levels: head.levels.split_off(at),
            quiet: 0,
        };
        self.speech = Some(tail);
        head.close(0)
    }

    /// Réplique en cours, pour un affichage provisoire.
    pub fn ongoing(&self) -> Option<Segment> {
        let s = self.speech.as_ref()?;
        Some(Segment { start_ms: ms(s.start), end_ms: ms(s.start + s.samples.len()), samples: s.samples.clone() })
    }

    pub fn finish(&mut self) -> Option<Segment> {
        let speech = self.speech.take()?;
        let quiet = speech.quiet;
        speech.close(quiet)
    }
}

pub struct Heard {
    pub text: String,
    pub lang: Option<&'static str>,
}

pub fn wav(samples: &[i16]) -> Vec<u8> {
    let size = (samples.len() * 2) as u32;
    let mut out = Vec::with_capacity(44 + samples.len() * 2);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + size).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes()); // PCM
    out.extend_from_slice(&1u16.to_le_bytes()); // mono
    out.extend_from_slice(&(RATE as u32).to_le_bytes());
    out.extend_from_slice(&(RATE as u32 * 2).to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&size.to_le_bytes());
    out.extend(samples.iter().flat_map(|s| s.to_le_bytes()));
    out
}

impl App {
    /// Transcrit un segment. `None` : rien d'intelligible (musique, bruit, boucle du modèle).
    pub async fn hear(&self, samples: &[i16]) -> Result<Option<Heard>> {
        self.ensure_listener().await?;
        let audio = BASE64_STANDARD.encode(wav(samples));
        let content = json!([{ "type": "input_audio", "input_audio": { "data": audio, "format": "wav" } }]);
        let budget = samples.len() / RATE * 12 + 48;
        let (said, reasoning) = self.listener.listen(content, budget).await?;
        let seconds = samples.len() as f32 / RATE as f32;
        Ok(interpret(&said, reasoning.as_deref()).filter(|h| is_dense(&h.text, seconds)))
    }
}

fn interpret(said: &str, reasoning: Option<&str>) -> Option<Heard> {
    let text = text::clean(said);
    if text::is_untranslatable(&text) || is_loop(&text) {
        return None;
    }
    let name = reasoning.and_then(|r| r.trim().strip_prefix("language "));
    let lang = name.and_then(lang::from_english_name).or_else(|| lang::detect(&text));
    Some(Heard { text, lang })
}

/// Une interjection isolée pour plusieurs secondes de son : c'est du bruit, pas une réplique.
fn is_dense(text: &str, seconds: f32) -> bool {
    let letters = text.chars().filter(|c| c.is_alphanumeric()).count();
    let spoken = if text.chars().any(lang::is_han) { letters * 3 } else { letters };
    seconds < 3.0 || spoken as f32 >= seconds * 2.5
}

/// Les modèles vocaux répètent un mot sans fin sur la musique ou le bruit.
fn is_loop(text: &str) -> bool {
    let han = text.chars().any(lang::is_han);
    let units: Vec<String> = if han {
        text.chars().filter(|c| c.is_alphanumeric()).map(String::from).collect()
    } else {
        text.split_whitespace().map(|w| w.trim_matches(|c: char| !c.is_alphanumeric()).to_lowercase()).collect()
    };
    (1..=4).any(|period| {
        let needed = 6 * period;
        units.len() >= needed && units.windows(needed).any(|w| (period..needed).all(|i| w[i] == w[i - period]))
    })
}

/// Répartit un texte transcrit en sous-titres de taille lisible.
pub fn to_cues(segment: &Segment, text: &str) -> Vec<Cue> {
    let han = text.chars().any(lang::is_han);
    let limit = if han { 32 } else { 84 };
    let mut parts: Vec<String> = Vec::new();
    for piece in pieces(text, han) {
        match parts.last_mut() {
            Some(last) if last.chars().count() + piece.chars().count() <= limit && !ends_sentence(last) => {
                last.push_str(&piece);
            }
            _ => parts.push(piece),
        }
    }
    let total: usize = parts.iter().map(|p| p.chars().count()).sum::<usize>().max(1);
    let span = segment.end_ms - segment.start_ms;
    let mut spoken = 0;
    parts
        .iter()
        .map(|part| {
            let start_ms = segment.start_ms + span * spoken as u64 / total as u64;
            spoken += part.chars().count();
            let end_ms = segment.start_ms + span * spoken as u64 / total as u64;
            Cue { start_ms, end_ms, text: part.trim().to_owned() }
        })
        .filter(|c| !c.text.is_empty())
        .collect()
}

fn ends_sentence(s: &str) -> bool {
    s.trim_end().ends_with(['.', '!', '?', '…', '。', '！', '？']) && s.chars().count() > 24
}

/// Morceaux insécables : phrases, propositions, puis groupes de mots si nécessaire.
fn pieces(text: &str, han: bool) -> Vec<String> {
    let mut out = vec![String::new()];
    let chars: Vec<char> = text.chars().collect();
    for (i, c) in chars.iter().enumerate() {
        let last = out.last_mut().expect("jamais vide");
        last.push(*c);
        let strong = "。！？，；：".contains(*c) || (".!?…,;:".contains(*c) && chars.get(i + 1).is_none_or(|n| *n == ' '));
        let full = if han { last.chars().count() >= 24 } else { *c == ' ' && last.chars().count() >= 60 };
        if strong || full {
            out.push(String::new());
        }
    }
    out.retain(|p| !p.trim().is_empty());
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Détecteur factice : toute amplitude non nulle est de la voix.
    fn segmenter(pace: Pace) -> Segmenter {
        Segmenter::with_detector(pace, Box::new(|f| if f[0] == 0 { 0.0 } else { 1.0 }))
    }
    fn seconds(value: i16, s: f32) -> Vec<i16> {
        vec![value; (s * RATE as f32) as usize]
    }

    #[test]
    fn silence_and_clicks_produce_nothing() {
        let mut s = segmenter(Pace::LIVE);
        assert!(s.push(&seconds(0, 5.0)).is_empty());
        assert!(s.push(&seconds(900, 0.08)).is_empty());
        assert!(s.push(&seconds(0, 2.0)).is_empty());
        assert!(s.finish().is_none());
    }

    #[test]
    fn speech_is_framed_with_its_position() {
        let mut s = segmenter(Pace::LIVE);
        let audio = [seconds(0, 2.0), seconds(900, 1.5), seconds(0, 2.0)].concat();
        let found: Vec<Segment> = audio.chunks(777).flat_map(|c| s.push(c)).collect();
        assert_eq!(found.len(), 1);
        assert!(found[0].start_ms.abs_diff(1800) < 120, "{}", found[0].start_ms);
        assert!(found[0].end_ms.abs_diff(3600) < 200, "{}", found[0].end_ms);
        assert_eq!(found[0].samples.len() as u64 / 16, found[0].end_ms - found[0].start_ms);
    }

    #[test]
    fn endless_speech_is_cut_without_losing_audio() {
        let mut s = segmenter(Pace::LIVE);
        let mut found = s.push(&seconds(900, 20.0));
        found.extend(s.finish());
        assert!(found.len() >= 2);
        assert!(found.windows(2).all(|w| w[0].end_ms == w[1].start_ms));
        assert!(found.iter().all(|f| f.end_ms - f.start_ms <= 7_100));
    }

    #[test]
    fn loops_and_empty_results_are_dropped() {
        assert!(interpret("the the the the the the the", None).is_none());
        assert!(interpret("谢谢谢谢谢谢谢谢谢谢谢谢", None).is_none());
        assert!(interpret("♪", Some("language None")).is_none());
        assert_eq!(interpret("No, no, no!", Some("language English")).unwrap().lang, Some("en"));
    }

    #[test]
    fn an_interjection_does_not_fill_ten_seconds() {
        assert!(!is_dense("啊！", 9.0));
        assert!(is_dense("啊！", 0.8));
        assert!(is_dense("On y va maintenant.", 4.0));
    }

    #[test]
    fn long_transcripts_become_readable_cues() {
        let segment = Segment { start_ms: 1000, end_ms: 11_000, samples: vec![] };
        let text = "Il y a de nombreuses répercussions sociales et politiques, telles que l'utilisation du système métrique, le passage de l'absolutisme au républicanisme et le nationalisme.";
        let cues = to_cues(&segment, text);
        assert!(cues.len() >= 2 && cues.iter().all(|c| c.text.chars().count() <= 100));
        assert_eq!((cues[0].start_ms, cues.last().unwrap().end_ms), (1000, 11_000));
        assert_eq!(cues.iter().map(|c| c.text.as_str()).collect::<Vec<_>>().join(" "), text);
    }

    #[test]
    fn wav_header_is_valid() {
        let w = wav(&[1, -1]);
        assert_eq!((w.len(), &w[..4], &w[8..12]), (48, &b"RIFF"[..], &b"WAVE"[..]));
    }
}
