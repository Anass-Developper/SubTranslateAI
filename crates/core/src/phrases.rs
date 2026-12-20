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
}
