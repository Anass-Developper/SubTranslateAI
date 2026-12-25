//! Noms propres dont la traduction est fixée par l'usage, que les petits modèles inventent sinon.
//!
//! Pour l'instant : Harry Potter, avec les noms des éditions de Chine continentale et de France.

use std::sync::atomic::{AtomicI64, Ordering::Relaxed};

/// Durée pendant laquelle les noms ambigus restent reconnus après un nom sans équivoque.
const MEMORY_SECS: i64 = 3 * 60 * 60;

struct Term {
    en: &'static str,
    fr: &'static str,
    zh: &'static str,
    /// Existe aussi ailleurs (« Neville », « Seeker ») : ne vaut que si l'on est dans cet univers.
    ambiguous: bool,
}

const fn sure(en: &'static str, fr: &'static str, zh: &'static str) -> Term {
    Term { en, fr, zh, ambiguous: false }
}
const fn maybe(en: &'static str, fr: &'static str, zh: &'static str) -> Term {
    Term { en, fr, zh, ambiguous: true }
}

const TERMS: &[Term] = &[
    sure("Hogwarts Express", "Poudlard Express", "霍格沃茨特快"),
    sure("Hogwarts", "Poudlard", "霍格沃茨"),
    sure("Gryffindor", "Gryffondor", "格兰芬多"),
    sure("Slytherin", "Serpentard", "斯莱特林"),
    sure("Ravenclaw", "Serdaigle", "拉文克劳"),
    sure("Hufflepuff", "Poufsouffle", "赫奇帕奇"),
    sure("Sorting Hat", "Choixpeau", "分院帽"),
    sure("Muggle", "Moldu", "麻瓜"),
    sure("Quidditch", "Quidditch", "魁地奇"),
    sure("Quaffle", "Souafle", "鬼飞球"),
    sure("Bludger", "Cognard", "游走球"),
    sure("Golden Snitch", "Vif d'or", "金色飞贼"),
    sure("Dumbledore", "Dumbledore", "邓布利多"),
    sure("McGonagall", "McGonagall", "麦格"),
    sure("Snape", "Rogue", "斯内普"),
    sure("Hagrid", "Hagrid", "海格"),
    sure("Quirrell", "Quirrell", "奇洛"),
    sure("Flitwick", "Flitwick", "弗立维"),
    sure("Filch", "Rusard", "费尔奇"),
    sure("Ollivander", "Ollivander", "奥利凡德"),
    sure("Hermione", "Hermione", "赫敏"),
    sure("Weasley", "Weasley", "韦斯莱"),
    sure("Longbottom", "Londubat", "隆巴顿"),
    sure("Malfoy", "Malefoy", "马尔福"),
    sure("Dursley", "Dursley", "德思礼"),
    sure("Voldemort", "Voldemort", "伏地魔"),
    sure("You-Know-Who", "Vous-Savez-Qui", "神秘人"),
    sure("Nicolas Flamel", "Nicolas Flamel", "尼可·勒梅"),
    sure("Nearly Headless Nick", "Nick Quasi-Sans-Tête", "差点没头的尼克"),
    sure("Hedwig", "Hedwige", "海德薇"),
    sure("Gringotts", "Gringotts", "古灵阁"),
    sure("Diagon Alley", "Chemin de Traverse", "对角巷"),
    sure("Knockturn Alley", "Allée des Embrumes", "翻倒巷"),
    sure("Leaky Cauldron", "Chaudron Baveur", "破釜酒吧"),
    sure("Privet Drive", "Privet Drive", "女贞路"),
    sure("platform nine and three-quarters", "voie 9 3/4", "九又四分之三站台"),
    sure("platform nine and three quarters", "voie 9 3/4", "九又四分之三站台"),
    sure("Platform Nine and Three-Quarters", "voie 9 3/4", "九又四分之三站台"),
    sure("Platform nine and three-quarters", "voie 9 3/4", "九又四分之三站台"),
    sure("Remembrall", "Rapeltout", "记忆球"),
    sure("Mirror of Erised", "Miroir du Riséd", "厄里斯魔镜"),
    sure("Philosopher's Stone", "pierre philosophale", "魔法石"),
    sure("Sorcerer's Stone", "pierre philosophale", "魔法石"),
    sure("Ministry of Magic", "ministère de la Magie", "魔法部"),
    sure("Death Eater", "Mangemort", "食死徒"),
    sure("Dementor", "Détraqueur", "摄魂怪"),
    sure("Parseltongue", "Fourchelang", "蛇佬腔"),
    maybe("Neville", "Neville", "纳威"),
    maybe("Draco", "Drago", "德拉科"),
    maybe("Crabbe", "Crabbe", "克拉布"),
    maybe("Goyle", "Goyle", "高尔"),
    maybe("Seamus", "Seamus", "西莫"),
    maybe("Dudley", "Dudley", "达力"),
    maybe("Petunia", "Pétunia", "佩妮"),
    maybe("Vernon", "Vernon", "弗农"),
    maybe("Percy", "Percy", "珀西"),
    maybe("Peeves", "Peeves", "皮皮鬼"),
    maybe("Snitch", "Vif d'or", "金色飞贼"),
    maybe("Seeker", "Attrapeur", "找球手"),
    maybe("Chaser", "Poursuiveur", "追球手"),
    maybe("Beater", "Batteur", "击球手"),
    maybe("Keeper", "Gardien", "守门员"),
    maybe("Nimbus Two Thousand", "Nimbus 2000", "光轮2000"),
    maybe("Invisibility Cloak", "cape d'invisibilité", "隐形衣"),
    maybe("invisibility cloak", "cape d'invisibilité", "隐形衣"),
    maybe("Forbidden Forest", "Forêt interdite", "禁林"),
    maybe("Galleon", "Gallion", "加隆"),
    maybe("prefect", "préfet", "级长"),
    maybe("goblin", "gobelin", "妖精"),
    maybe("wand", "baguette", "魔杖"),
];

/// Retient qu'on regarde cet univers, pour les noms ambigus des répliques suivantes.
pub struct Glossary {
    seen: AtomicI64,
}

impl Default for Glossary {
    fn default() -> Self {
        Self { seen: AtomicI64::new(i64::MIN / 2) }
    }
}

impl Glossary {
    /// Couples (nom dans la réplique, traduction attendue) utiles à cette réplique.
    pub fn terms(&self, text: &str, context: &[String], target: &str, now: i64) -> Vec<(&'static str, &'static str)> {
        let texts = || std::iter::once(text).chain(context.iter().map(String::as_str));
        if TERMS.iter().any(|t| !t.ambiguous && texts().any(|line| mentions(line, t.en) || mentions(line, t.fr))) {
            self.seen.store(now, Relaxed);
        }
        if !matches!(target, "zh" | "fr") {
            return vec![];
        }
        let here = now - self.seen.load(Relaxed) < MEMORY_SECS;
        TERMS
            .iter()
            .filter(|t| here || !t.ambiguous)
            .filter_map(|t| {
                let name = [t.en, t.fr].into_iter().find(|name| mentions(text, name))?;
                let wanted = if target == "zh" { t.zh } else { t.fr };
                (name != wanted || target == "zh").then_some((name, wanted))
            })
            .collect()
    }
}

/// Le nom figure en entier, au singulier ou au pluriel.
fn mentions(text: &str, name: &str) -> bool {
    text.match_indices(name).any(|(start, found)| {
        let before = text[..start].chars().next_back();
        let mut after = text[start + found.len()..].chars();
        let next = match after.next() {
            Some('s') => after.next(),
            other => other,
        };
        !before.is_some_and(char::is_alphanumeric) && !next.is_some_and(char::is_alphanumeric)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_whole_names_only() {
        assert!(mentions("The Muggles left.", "Muggle") && mentions("Hagrid's hut", "Hagrid"));
        assert!(!mentions("a wandering man", "wand") && !mentions("Hogwartsian", "Hogwarts"));
    }

    #[test]
    fn ambiguous_names_need_the_right_story() {
        let glossary = Glossary::default();
        let names = |text: &str, now| glossary.terms(text, &[], "zh", now);
        assert!(names("Neville, wake up!", 100).is_empty());
        assert_eq!(names("Welcome to Hogwarts.", 200), [("Hogwarts", "霍格沃茨")]);
        assert_eq!(names("Neville, wake up!", 300), [("Neville", "纳威")]);
        assert!(names("Neville, wake up!", 200 + MEMORY_SECS).is_empty());
        assert!(glossary.terms("Welcome to Hogwarts.", &[], "ja", 400).is_empty());
        assert_eq!(glossary.terms("Welcome to Hogwarts.", &[], "fr", 400), [("Hogwarts", "Poudlard")]);
    }
}
