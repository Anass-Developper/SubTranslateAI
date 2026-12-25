//! Consignes officielles de Hy-MT3 (fiche du modèle, novembre 2026).

use crate::lang;

/// `terms` : noms à traduire d'une façon précise.
pub fn translation(text: &str, target: &str, context: &[String], terms: &[(&str, &str)]) -> String {
    let prompt = plain(text, target, context);
    if terms.is_empty() {
        return prompt;
    }
    let list: String = terms.iter().map(|(name, wanted)| format!("{name} translates to {wanted}\n")).collect();
    format!("Reference the following translations:\n{list}\n{prompt}")
}

fn plain(text: &str, target: &str, context: &[String]) -> String {
    let language = lang::get(target).map_or(target, |l| l.english);
    if context.is_empty() {
        return format!(
            "Translate the following text into {language}. Note that you should only output the translated result without any additional explanation:\n\n{text}"
        );
    }
    format!(
        "[Background Information]\nFilm dialogue. Previous lines:\n{}\n\nPlease translate the following text into {language}, taking the provided background information into consideration. Only output the translated result without any additional explanation.\n\n[Source Text]\n{text}",
        context.join("\n")
    )
}
