//! Langues proposées et détection de la langue source.

use serde::Serialize;

#[derive(Debug, Clone, Copy, Serialize, PartialEq)]
pub struct Language {
    pub code: &'static str,
    /// Nom attendu par le modèle dans les consignes en anglais.
    pub english: &'static str,
    pub native: &'static str,
}

macro_rules! languages { ($(($c:literal, $e:literal, $n:literal)),* $(,)?) => {
    pub const LANGUAGES: &[Language] = &[$(Language { code: $c, english: $e, native: $n }),*];
}}

languages![
    ("fr", "French", "Français"),
    ("en", "English", "English"),
    ("zh", "Simplified Chinese", "简体中文"),
    ("zh-Hant", "Traditional Chinese", "繁體中文"),
    ("es", "Spanish", "Español"),
    ("de", "German", "Deutsch"),
    ("it", "Italian", "Italiano"),
    ("pt", "Portuguese", "Português"),
    ("ja", "Japanese", "日本語"),
    ("ko", "Korean", "한국어"),
    ("ar", "Arabic", "العربية"),
    ("ru", "Russian", "Русский"),
    ("nl", "Dutch", "Nederlands"),
    ("pl", "Polish", "Polski"),
    ("tr", "Turkish", "Türkçe"),
    ("vi", "Vietnamese", "Tiếng Việt"),
    ("th", "Thai", "ไทย"),
    ("id", "Indonesian", "Bahasa Indonesia"),
    ("ms", "Malay", "Bahasa Melayu"),
    ("tl", "Filipino", "Filipino"),
    ("hi", "Hindi", "हिन्दी"),
    ("bn", "Bengali", "বাংলা"),
    ("ur", "Urdu", "اردو"),
    ("fa", "Persian", "فارسی"),
    ("he", "Hebrew", "עברית"),
    ("uk", "Ukrainian", "Українська"),
    ("cs", "Czech", "Čeština"),
    ("sk", "Slovak", "Slovenčina"),
    ("ro", "Romanian", "Română"),
    ("hu", "Hungarian", "Magyar"),
    ("el", "Greek", "Ελληνικά"),
    ("bg", "Bulgarian", "Български"),
    ("sr", "Serbian", "Српски"),
    ("hr", "Croatian", "Hrvatski"),
    ("sv", "Swedish", "Svenska"),
    ("da", "Danish", "Dansk"),
    ("nb", "Norwegian", "Norsk"),
    ("fi", "Finnish", "Suomi"),
    ("ca", "Catalan", "Català"),
    ("ta", "Tamil", "தமிழ்"),
    ("te", "Telugu", "తెలుగు"),
    ("km", "Khmer", "ខ្មែរ"),
    ("sw", "Swahili", "Kiswahili"),
    ("yue", "Cantonese", "粵語"),
];

pub fn get(code: &str) -> Option<&'static Language> {
    LANGUAGES.iter().find(|l| l.code == code)
}

/// Ramène une étiquette de piste (« en-US », « zh-CN », « fra »…) à un code connu.
pub fn from_tag(tag: &str) -> Option<&'static str> {
    let tag = tag.trim().replace('_', "-").to_ascii_lowercase();
    let mut parts = tag.split('-');
    let base = parts.next()?;
    let rest: Vec<&str> = parts.collect();
    let traditional = rest.iter().any(|p| matches!(*p, "hant" | "tw" | "hk" | "mo"));
    let code = match base {
        "zh" | "cmn" | "zho" | "chi" => return Some(if traditional { "zh-Hant" } else { "zh" }),
        "fra" | "fre" => "fr",
        "eng" => "en",
        "spa" => "es",
        "deu" | "ger" => "de",
        "ita" => "it",
        "por" => "pt",
        "jpn" => "ja",
        "kor" => "ko",
        "ara" => "ar",
        "rus" => "ru",
        "no" | "nn" | "nor" => "nb",
        "fil" => "tl",
        "iw" => "he",
        "in" => "id",
        other => other,
    };
    get(code).map(|l| l.code)
}

/// Nom renvoyé par la reconnaissance vocale (« language French »).
pub fn from_english_name(name: &str) -> Option<&'static str> {
    let name = name.trim();
    if name.eq_ignore_ascii_case("chinese") {
        return Some("zh");
    }
    LANGUAGES.iter().find(|l| l.english.eq_ignore_ascii_case(name)).map(|l| l.code)
}

pub fn is_han(c: char) -> bool {
    matches!(c as u32, 0x3400..=0x4DBF | 0x4E00..=0x9FFF | 0xF900..=0xFAFF | 0x20000..=0x323AF)
}
fn is_kana(c: char) -> bool {
    matches!(c as u32, 0x3040..=0x30FF | 0x31F0..=0x31FF | 0xFF66..=0xFF9F)
}
fn is_hangul(c: char) -> bool {
    matches!(c as u32, 0xAC00..=0xD7AF | 0x1100..=0x11FF | 0x3130..=0x318F)
}

/// Langue certaine grâce à l'écriture seule, même sur une réplique d'un mot.
pub fn by_script(text: &str) -> Option<&'static str> {
    if text.chars().any(is_kana) {
        return Some("ja");
    }
    if text.chars().any(is_hangul) {
        return Some("ko");
    }
    let letters = text.chars().filter(|c| c.is_alphabetic()).count();
    let han = text.chars().filter(|c| is_han(*c)).count();
    (han > 0 && han * 2 >= letters).then_some("zh")
}

/// Détecte la langue d'un texte. `None` quand l'indice est trop faible.
pub fn detect(text: &str) -> Option<&'static str> {
    if let Some(code) = by_script(text) {
        return Some(code);
    }
    let info = whatlang::detect(text)?;
    if !info.is_reliable() && text.chars().count() < 60 {
        return None;
    }
    let code = match info.lang().code() {
        "cmn" => "zh",
        "fra" => "fr",
        "eng" => "en",
        "spa" => "es",
        "deu" => "de",
        "ita" => "it",
        "por" => "pt",
        "rus" => "ru",
        "ara" => "ar",
        "nld" => "nl",
        "pol" => "pl",
        "tur" => "tr",
        "vie" => "vi",
        "tha" => "th",
        "ind" => "id",
        "hin" => "hi",
        "ben" => "bn",
        "urd" => "ur",
        "pes" => "fa",
        "heb" => "he",
        "ukr" => "uk",
        "ces" => "cs",
        "slk" => "sk",
        "ron" => "ro",
        "hun" => "hu",
        "ell" => "el",
        "bul" => "bg",
        "srp" => "sr",
        "hrv" => "hr",
        "swe" => "sv",
        "dan" => "da",
        "nob" => "nb",
        "fin" => "fi",
        "cat" => "ca",
        "tam" => "ta",
        "tel" => "te",
        "khm" => "km",
        _ => return None,
    };
    Some(code)
}

/// Détecte la langue d'un ensemble de répliques (bien plus fiable qu'une seule).
pub fn detect_many<'a>(lines: impl IntoIterator<Item = &'a str>) -> Option<&'static str> {
    let mut sample = String::new();
    for line in lines {
        sample.push_str(line);
        sample.push('\n');
        if sample.len() > 6_000 {
            break;
        }
    }
    detect(&sample)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn script_decides_even_for_one_word() {
        assert_eq!(detect("好"), Some("zh"));
        assert_eq!(detect("ありがとう"), Some("ja"));
        assert_eq!(detect("안녕하세요"), Some("ko"));
        assert_eq!(by_script("Bonjour 你"), None);
    }

    #[test]
    fn short_latin_lines_stay_undecided() {
        assert_eq!(detect("Ok."), None);
    }

    #[test]
    fn whole_track_is_detected() {
        let lines = ["On y va ?", "Je ne sais pas encore ce que je vais faire.", "Attends-moi devant la gare."];
        assert_eq!(detect_many(lines), Some("fr"));
    }

    #[test]
    fn tags_are_normalized() {
        assert_eq!(from_tag("en-US"), Some("en"));
        assert_eq!(from_tag("zh-TW"), Some("zh-Hant"));
        assert_eq!(from_tag("zh-Hans-CN"), Some("zh"));
        assert_eq!(from_tag("fre"), Some("fr"));
        assert_eq!(from_tag("xx"), None);
        assert_eq!(from_english_name("Chinese"), Some("zh"));
    }
}
