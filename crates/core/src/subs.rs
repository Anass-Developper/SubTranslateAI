//! Lecture et écriture des sous-titres SRT, VTT et ASS.

use crate::text;
use anyhow::{Result, bail};

#[derive(Debug, Clone, PartialEq)]
pub struct Cue {
    pub start_ms: u64,
    pub end_ms: u64,
    pub text: String,
}

/// Décode UTF-8, UTF-16 ou, à défaut, l'encodage occidental des vieux SRT.
pub fn decode(bytes: &[u8]) -> String {
    match bytes {
        [0xEF, 0xBB, 0xBF, rest @ ..] => String::from_utf8_lossy(rest).into_owned(),
        [0xFF, 0xFE, rest @ ..] => utf16(rest, u16::from_le_bytes),
        [0xFE, 0xFF, rest @ ..] => utf16(rest, u16::from_be_bytes),
        _ => match std::str::from_utf8(bytes) {
            Ok(s) => s.to_owned(),
            Err(_) => bytes.iter().map(|b| windows_1252(*b)).collect(),
        },
    }
}
fn utf16(bytes: &[u8], read: fn([u8; 2]) -> u16) -> String {
    char::decode_utf16(bytes.chunks_exact(2).map(|c| read([c[0], c[1]]))).map(|c| c.unwrap_or('\u{FFFD}')).collect()
}
fn windows_1252(b: u8) -> char {
    const HIGH: &str =
        "€\u{81}‚ƒ„…†‡ˆ‰Š‹Œ\u{8D}Ž\u{8F}\u{90}‘’“”•–—˜™š›œ\u{9D}žŸ";
    match b {
        0x80..=0x9F => HIGH.chars().nth(usize::from(b) - 0x80).unwrap_or('?'),
        _ => char::from(b),
    }
}

pub fn parse(source: &str) -> Result<Vec<Cue>> {
    let source = source.replace("\r\n", "\n").replace('\r', "\n");
    let mut cues = if source.contains("[Events]") { parse_ass(&source) } else { parse_blocks(&source) };
    cues.retain(|c| !c.text.is_empty() && c.end_ms > c.start_ms);
    cues.sort_by_key(|c| (c.start_ms, c.end_ms));
    // Les ASS répètent souvent une même ligne sur plusieurs calques.
    cues.dedup();
    if cues.is_empty() {
        bail!("{}", crate::say!("Aucun sous-titre lisible dans ce fichier.", "No readable subtitle in this file."));
    }
    Ok(cues)
}

fn parse_blocks(source: &str) -> Vec<Cue> {
    let lines: Vec<&str> = source.lines().collect();
    let mut cues = Vec::new();
    let mut i = 0;
    while i < lines.len() {
        let Some((start_ms, end_ms)) = timing(lines[i]) else {
            i += 1;
            continue;
        };
        i += 1;
        let mut body = Vec::new();
        while i < lines.len() && !lines[i].trim().is_empty() && timing(lines[i]).is_none() {
            // Un numéro collé au minutage suivant appartient à la réplique suivante.
            let numbers_next = lines[i].trim().chars().all(|c| c.is_ascii_digit())
                && lines.get(i + 1).is_some_and(|n| timing(n).is_some());
            if numbers_next {
                break;
            }
            body.push(lines[i]);
            i += 1;
        }
        cues.push(Cue { start_ms, end_ms, text: text::clean(&body.join("\n")) });
    }
    cues
}

fn timing(line: &str) -> Option<(u64, u64)> {
    let (start, rest) = line.split_once("-->")?;
    Some((timestamp(start.trim())?, timestamp(rest.split_whitespace().next()?)?))
}

fn timestamp(s: &str) -> Option<u64> {
    let (clock, fraction) = s.split_once([',', '.']).unwrap_or((s, "0"));
    let parts: Vec<&str> = clock.split(':').collect();
    if !(2..=3).contains(&parts.len()) {
        return None;
    }
    let mut total = 0u64;
    for p in parts {
        total = total.checked_mul(60)?.checked_add(p.parse().ok()?)?;
    }
    let fraction: String = fraction.chars().chain("000".chars()).take(3).collect();
    total.checked_mul(1000)?.checked_add(fraction.parse().ok()?)
}

fn parse_ass(source: &str) -> Vec<Cue> {
    let (mut start, mut end, mut body, mut count) = (1, 2, 9, 10);
    let mut in_events = false;
    let mut cues = Vec::new();
    for line in source.lines().map(str::trim) {
        if line.starts_with('[') {
            in_events = line.eq_ignore_ascii_case("[events]");
        }
        if !in_events {
            continue;
        }
        if let Some(format) = line.strip_prefix("Format:") {
            let names: Vec<String> = format.split(',').map(|n| n.trim().to_lowercase()).collect();
            let find = |n: &str, default| names.iter().position(|x| x == n).unwrap_or(default);
            (start, end, body, count) = (find("start", 1), find("end", 2), find("text", 9), names.len());
        } else if let Some(values) = line.strip_prefix("Dialogue:") {
            let fields: Vec<&str> = values.splitn(count, ',').collect();
            let time = |i: usize| fields.get(i).and_then(|s| timestamp(s.trim()));
            // Les dessins vectoriels (\p1) ne sont pas du texte.
            let text = fields.get(body).filter(|t| !t.contains("\\p1"));
            if let (Some(start_ms), Some(end_ms), Some(t)) = (time(start), time(end), text) {
                cues.push(Cue { start_ms, end_ms, text: text::clean(t) });
            }
        }
    }
    cues
}

pub fn to_srt(cues: &[Cue]) -> String {
    let stamp = |ms: u64| {
        format!("{:02}:{:02}:{:02},{:03}", ms / 3_600_000, ms / 60_000 % 60, ms / 1000 % 60, ms % 1000)
    };
    let mut out = String::new();
    for (i, c) in cues.iter().enumerate() {
        out.push_str(&format!("{}\n{} --> {}\n{}\n\n", i + 1, stamp(c.start_ms), stamp(c.end_ms), c.text));
    }
    out
}

/// Coupe une réplique longue en deux lignes équilibrées.
pub fn wrap(s: &str) -> String {
    let han = s.chars().any(crate::lang::is_han);
    let chars: Vec<char> = s.chars().collect();
    let (count, limit) = (chars.len(), if han { 20 } else { 42 });
    if count <= limit {
        return s.to_owned();
    }
    let breakable = |i: usize| if han { "，。！？、；：".contains(chars[i - 1]) } else { chars[i] == ' ' };
    let best = (1..count).filter(|&i| breakable(i)).min_by_key(|&i| i.abs_diff(count / 2));
    match best {
        Some(i) if i.abs_diff(count / 2) < count / 3 => {
            let (a, b): (String, String) = (chars[..i].iter().collect(), chars[i..].iter().collect());
            format!("{}\n{}", a.trim_end(), b.trim_start())
        }
        _ => s.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cue(start_ms: u64, end_ms: u64, text: &str) -> Cue {
        Cue { start_ms, end_ms, text: text.into() }
    }

    #[test]
    fn reads_srt() {
        let srt = "1\r\n00:00:01,000 --> 00:00:02,500\r\n<i>Hello</i>\r\nyou\r\n2\r\n00:00:03,000 --> 00:00:04,000\r\n12\r\n";
        assert_eq!(parse(srt).unwrap(), [cue(1000, 2500, "Hello you"), cue(3000, 4000, "12")]);
        assert!(parse("rien").is_err());
    }

    #[test]
    fn reads_vtt() {
        let vtt = "WEBVTT\n\nNOTE x\n\nid\n01:02.5 --> 01:04.000 line:80%\nSalut\n";
        assert_eq!(parse(vtt).unwrap(), [cue(62_500, 64_000, "Salut")]);
    }

    #[test]
    fn reads_ass_without_layers_or_drawings() {
        let ass = "[Script Info]\n[Events]\nFormat: Layer, Start, End, Style, Text\n\
            Dialogue: 0,0:00:01.00,0:00:02.00,D,{\\b1}Oui, non\\Nvoilà\n\
            Dialogue: 1,0:00:01.00,0:00:02.00,D,Oui, non\\Nvoilà\n\
            Dialogue: 0,0:00:03.00,0:00:04.00,D,{\\p1}m 0 0\n";
        assert_eq!(parse(ass).unwrap(), [cue(1000, 2000, "Oui, non voilà")]);
    }

    #[test]
    fn writes_what_it_reads() {
        let cues = [cue(3_723_004, 3_724_000, "Bonjour")];
        assert_eq!(to_srt(&cues), "1\n01:02:03,004 --> 01:02:04,000\nBonjour\n\n");
        assert_eq!(parse(&to_srt(&cues)).unwrap(), cues);
    }

    #[test]
    fn decodes_old_files() {
        assert_eq!(decode(b"\xe9t\xe9 \x80 \x9c"), "été € œ");
        assert_eq!(decode(&[0xFF, 0xFE, 0x60, 0x4F]), "你");
        assert_eq!(decode("\u{FEFF}é".as_bytes()), "é");
    }

    #[test]
    fn long_lines_are_balanced() {
        let wrapped = wrap("Je croyais que tu avais dit que le train n'était pas en retard.");
        let lengths: Vec<usize> = wrapped.lines().map(|l| l.chars().count()).collect();
        assert_eq!(lengths.len(), 2);
        assert!(lengths[0].abs_diff(lengths[1]) < 10);
        assert_eq!(wrap("Court."), "Court.");
    }
}
