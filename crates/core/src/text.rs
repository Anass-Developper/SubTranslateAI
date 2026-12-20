//! Nettoyage des répliques et contrôle des traductions.

use crate::lang;
use unicode_normalization::UnicodeNormalization;

/// Retire balises, entités et caractères invisibles, puis remet la réplique sur une ligne.
pub fn clean(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '<' if chars.peek().is_some_and(|n| n.is_ascii_alphabetic() || matches!(n, '/' | '0'..='9')) => {
                for n in chars.by_ref() {
                    if n == '>' {
                        break;
                    }
                }
            }
            '{' if chars.peek() == Some(&'\\') => {
                for n in chars.by_ref() {
                    if n == '}' {
                        break;
                    }
                }
            }
            '\\' if matches!(chars.peek(), Some('N' | 'n' | 'h')) => {
                chars.next();
                out.push(' ');
            }
            '\u{200B}'..='\u{200F}' | '\u{2060}' | '\u{FEFF}' | '\u{202A}'..='\u{202E}' => {}
            c if c.is_control() || c.is_whitespace() => out.push(' '),
            c => out.push(c),
        }
    }
    let out = decode_entities(&out);
    // Seules les formes pleine chasse des lettres et chiffres sont normalisées : la
    // ponctuation chinoise (，。？) doit rester telle quelle.
    let out: String = out
        .chars()
        .map(|c| match c as u32 {
            0xFF10..=0xFF19 | 0xFF21..=0xFF3A | 0xFF41..=0xFF5A => char::from_u32(c as u32 - 0xFEE0).unwrap_or(c),
            _ => c,
        })
        .nfc()
        .collect();
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn decode_entities(s: &str) -> String {
    if !s.contains('&') {
        return s.to_owned();
    }
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(start) = rest.find('&') {
        out.push_str(&rest[..start]);
        rest = &rest[start..];
        let decoded = rest.find(';').filter(|end| *end <= 10).and_then(|end| {
            let name = &rest[1..end];
            let c = match name {
                "amp" => '&',
                "lt" => '<',
                "gt" => '>',
                "quot" => '"',
                "apos" => '\'',
                "nbsp" => ' ',
                _ => {
                    let n = name.strip_prefix('#')?;
                    let code = match n.strip_prefix(['x', 'X']) {
                        Some(hex) => u32::from_str_radix(hex, 16).ok()?,
                        None => n.parse().ok()?,
                    };
                    char::from_u32(code)?
                }
            };
            Some((c, end + 1))
        });
        match decoded {
            Some((c, len)) => {
                out.push(c);
                rest = &rest[len..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// Rien à traduire : musique, ponctuation ou nombres seuls.
pub fn is_untranslatable(text: &str) -> bool {
    !text.chars().any(char::is_alphabetic)
}

/// Remet en forme la sortie du modèle pour la langue cible.
pub fn polish(output: &str, target: &str) -> String {
    let mut s = output.trim().to_owned();
    for (open, close) in [('"', '"'), ('“', '”'), ('«', '»'), ('「', '」')] {
        if s.starts_with(open) && s.ends_with(close) && s.chars().count() > 2 && s.matches([open, close]).count() == 2 {
            s = s[open.len_utf8()..s.len() - close.len_utf8()].trim().to_owned();
        }
    }
    s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if target == "fr" {
        s = french(&s);
    }
    s
}

/// Élisions oubliées par les modèles (« de un peu ») et espaces insécables françaises.
fn french(s: &str) -> String {
    let mut s = s.replace(['’', '‘'], "'");
    for (bad, good) in [(" de un ", " d'un "), (" de une ", " d'une "), (" que il ", " qu'il "), (" que elle ", " qu'elle "), (" que on ", " qu'on ")] {
        s = s.replace(bad, good);
    }
    let mut out = String::with_capacity(s.len() + 8);
    for c in s.chars() {
        if matches!(c, '?' | '!' | ':' | ';' | '»') {
            if out.ends_with(' ') {
                out.pop();
                out.push('\u{202F}');
            }
        } else if c == ' ' && out.ends_with('«') {
            out.push('\u{202F}');
            continue;
        }
        out.push(c);
    }
    out
}

#[derive(Debug, PartialEq)]
pub enum Flaw {
    Empty,
    /// Le modèle a recopié le contexte ou ajouté des commentaires.
    Rambling,
    WrongScript,
}

/// Repère les sorties manifestement fausses, qui méritent un nouvel essai.
pub fn flaw(source: &str, raw_output: &str, target: &str) -> Option<Flaw> {
    let out = raw_output.trim();
    if out.is_empty() {
        return Some(Flaw::Empty);
    }
    let (from, to) = (weight(source), weight(out));
    if out.contains('\n') || to > from * 4 + 24 {
        return Some(Flaw::Rambling);
    }
    let letters = out.chars().filter(|c| c.is_alphabetic()).count();
    let han = out.chars().filter(|c| lang::is_han(*c)).count();
    let wrong = match target {
        "zh" | "zh-Hant" | "yue" => {
            // Un mot latin absent de la source est une hallucination (« 通向 nowhere »).
            let source_lower = source.to_lowercase();
            let stray = out
                .split(|c: char| !c.is_ascii_alphabetic())
                .filter(|w| w.len() > 2)
                .any(|w| !source_lower.contains(&w.to_lowercase()) && !w.chars().all(|c| c.is_ascii_uppercase()));
            (han == 0 && letters > 0 && !is_proper_noun_only(source)) || stray
        }
        "ja" => false,
        _ => han > 0 && !source.chars().any(lang::is_han) || han * 4 > letters.max(1),
    };
    wrong.then_some(Flaw::WrongScript)
}

/// Longueur visuelle : un idéogramme compte pour trois lettres latines.
fn weight(s: &str) -> usize {
    s.chars().map(|c| if lang::is_han(c) { 3 } else { 1 }).sum()
}

fn is_proper_noun_only(source: &str) -> bool {
    source
        .split_whitespace()
        .all(|w| w.chars().find(|c| c.is_alphabetic()).is_none_or(char::is_uppercase))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleans_markup_entities_and_spaces() {
        assert_eq!(clean("<i>Hello</i>,\n  it&#39;s&nbsp;me &amp; you"), "Hello, it's me & you");
        assert_eq!(clean(r"{\an8}Top\Nline"), "Top line");
        assert_eq!(clean("a < b & c"), "a < b & c");
        assert_eq!(clean("\u{200B}你好，　世界。"), "你好， 世界。");
        assert_eq!(clean("&lt;3"), "<3");
    }

    #[test]
    fn music_is_left_alone() {
        assert!(is_untranslatable("♪ ♪"));
        assert!(is_untranslatable("1 2 3…"));
        assert!(!is_untranslatable("♪ la ♪"));
    }

    #[test]
    fn french_typography_and_elision() {
        assert_eq!(polish("J’ai juste besoin de un peu de temps.", "fr"), "J'ai juste besoin d'un peu de temps.");
        assert_eq!(polish("Tu viens ?", "fr"), "Tu viens\u{202F}?");
        assert_eq!(polish("“On y va.”", "fr"), "On y va.");
    }

    #[test]
    fn spots_bad_outputs() {
        assert_eq!(flaw("Where does it lead?", "这扇门通向 nowhere。", "zh"), Some(Flaw::WrongScript));
        assert_eq!(flaw("Agent Reyes, FBI.", "雷耶斯特工，FBI。", "zh"), None);
        assert_eq!(flaw("Yes, under the name Delcourt.", "是的，以Delcourt的名义。", "zh"), None);
        assert_eq!(flaw("Drop it.", "扔掉它。\n雷耶斯特工，FBI。", "zh"), Some(Flaw::Rambling));
        assert_eq!(flaw("Hello", "你好", "fr"), Some(Flaw::WrongScript));
        assert_eq!(flaw("Hello", " ", "fr"), Some(Flaw::Empty));
        assert_eq!(flaw("Netflix", "Netflix", "zh"), None);
        assert_eq!(flaw("我不是不相信你，我只是需要一点时间。", "Ce n'est pas que je ne te crois pas, j'ai juste besoin d'un peu de temps.", "fr"), None);
    }
}
