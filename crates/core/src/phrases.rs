//! Export des répliques enregistrées vers Anki (fichier texte importable).

use crate::{romanize, store::Phrase};

pub fn anki(phrases: &[Phrase]) -> String {
    let mut out = String::from("#separator:tab\n#html:true\n#columns:Recto\tVerso\tPrononciation\tSource\n");
    for p in phrases {
        let reading = [(&p.source_lang, &p.source), (&p.target_lang, &p.target)]
            .iter()
            .find(|(lang, _)| *lang == "zh")
            .map(|(_, text)| romanize::plain(&romanize::pinyin(text)))
            .unwrap_or_default();
        let row = [&p.source, &p.target, &reading, &p.title].map(|f| field(f));
        out.push_str(&row.join("\t"));
        out.push('\n');
    }
    out
}

fn field(s: &str) -> String {
    let s = s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;");
    s.split(['\t', '\n', '\r']).collect::<Vec<_>>().join(" ")
}

/// Adresse qui rouvre la vidéo juste avant la réplique, quand le site le permet.
pub fn link(phrase: &Phrase) -> Option<String> {
    let mut url = reqwest::Url::parse(&phrase.url).ok().filter(|u| u.scheme() == "https")?;
    let host = url.host_str()?.trim_start_matches("www.").to_owned();
    let seconds = (phrase.time_ms / 1000 - 1).max(0).to_string();
    match host.as_str() {
        // Les premières versions ne gardaient pas l'identifiant de la vidéo.
        "youtube.com" if url.path() == "/watch" && !url.query_pairs().any(|(name, _)| name == "v") => return None,
        "youtube.com" | "bilibili.com" => {
            url.query_pairs_mut().append_pair("t", &seconds);
        }
        _ => {}
    }
    Some(url.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fields_cannot_break_the_file() {
        let p = Phrase {
            source: "a\tb <i>".into(),
            target_lang: "zh".into(),
            target: "你好".into(),
            title: "T".into(),
            ..Default::default()
        };
        assert_eq!(anki(&[p]).lines().last().unwrap(), "a b &lt;i&gt;\t你好\tnǐ hǎo\tT");
    }

    #[test]
    fn links_back_to_the_video() {
        let at = |url: &str| link(&Phrase { url: url.into(), time_ms: 65_400, ..Default::default() });
        assert_eq!(at("https://www.youtube.com/watch?v=abc").unwrap(), "https://www.youtube.com/watch?v=abc&t=64");
        assert_eq!(at("https://www.netflix.com/watch/1").unwrap(), "https://www.netflix.com/watch/1");
        assert_eq!(at("https://www.youtube.com/watch"), None);
        assert_eq!(at("javascript:alert(1)"), None);
        assert_eq!(at("file:///C:/Windows"), None);
    }
}
