//! Messages destinés à l'utilisateur, en français ou en anglais comme l'application.

use std::sync::atomic::{AtomicBool, Ordering::Relaxed};

static ENGLISH: AtomicBool = AtomicBool::new(false);

pub fn english() -> bool {
    ENGLISH.load(Relaxed)
}

/// `None` : la langue de Windows, français s'il est en français, anglais sinon.
pub fn set_locale(choice: Option<&str>) {
    let locale = choice.map(str::to_owned).or_else(sys_locale::get_locale).unwrap_or_default();
    ENGLISH.store(is_english(&locale), Relaxed);
}

fn is_english(locale: &str) -> bool {
    !locale.to_ascii_lowercase().starts_with("fr")
}

/// `say!("Bonjour {name}", "Hello {name}")` : les deux textes sont vérifiés à la compilation.
#[macro_export]
macro_rules! say {
    ($fr:literal, $en:literal $(, $arg:expr)* $(,)?) => {
        if $crate::say::english() { format!($en $(, $arg)*) } else { format!($fr $(, $arg)*) }
    };
}

#[cfg(test)]
mod tests {
    #[test]
    fn follows_the_windows_language() {
        assert!(!super::is_english("fr-CA") && !super::is_english("FR"));
        assert!(super::is_english("en-GB") && super::is_english("de-DE") && super::is_english(""));
    }
}
