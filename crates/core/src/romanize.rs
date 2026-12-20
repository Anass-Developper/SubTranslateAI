//! Prononciation affichable au-dessus du texte chinois (pinyin).

use crate::lang::is_han;
use pinyin::ToPinyin;

/// Un fragment de texte et sa lecture (vide pour la ponctuation et les mots latins).
pub type Ruby = (String, String);

/// Mots courants où un caractère ne prend pas sa lecture la plus fréquente.
const WORDS: &[(&str, &str)] = &[
    ("哪儿", "nǎ r"), ("这儿", "zhè r"), ("那儿", "nà r"), ("一会儿", "yí huì r"), ("点儿", "diǎn r"), ("儿子", "ér zi"),
    ("银行", "yín háng"), ("行业", "háng yè"), ("行李", "xíng li"), ("同行", "tóng háng"), ("一行", "yì háng"),
    ("长大", "zhǎng dà"), ("校长", "xiào zhǎng"), ("队长", "duì zhǎng"), ("部长", "bù zhǎng"), ("市长", "shì zhǎng"),
    ("船长", "chuán zhǎng"), ("成长", "chéng zhǎng"), ("家长", "jiā zhǎng"), ("局长", "jú zhǎng"), ("生长", "shēng zhǎng"),
    ("音乐", "yīn yuè"), ("乐队", "yuè duì"), ("乐器", "yuè qì"), ("睡觉", "shuì jiào"), ("午觉", "wǔ jiào"),
    ("觉得", "jué de"), ("记得", "jì de"), ("值得", "zhí de"), ("舍得", "shě de"), ("得了", "dé le"), ("得到", "dé dào"),
    ("我得", "wǒ děi"), ("你得", "nǐ děi"), ("还得", "hái děi"), ("总得", "zǒng děi"), ("就得", "jiù děi"), ("必得", "bì děi"),
    ("受不了", "shòu bù liǎo"), ("了解", "liǎo jiě"), ("不了", "bù liǎo"), ("得了吗", "dé liǎo ma"), ("了不起", "liǎo bu qǐ"), ("为了", "wèi le"),
    ("因为", "yīn wèi"), ("为什么", "wèi shén me"), ("为你", "wèi nǐ"), ("为我", "wèi wǒ"), ("以为", "yǐ wéi"), ("认为", "rèn wéi"),
    ("成为", "chéng wéi"), ("作为", "zuò wéi"), ("行为", "xíng wéi"), ("还给", "huán gěi"), ("还钱", "huán qián"), ("归还", "guī huán"),
    ("重新", "chóng xīn"), ("重复", "chóng fù"), ("重来", "chóng lái"), ("重庆", "chóng qìng"), ("便宜", "pián yi"),
    ("教书", "jiāo shū"), ("教我", "jiāo wǒ"), ("教你", "jiāo nǐ"), ("好奇", "hào qí"), ("爱好", "ài hào"), ("喜好", "xǐ hào"),
    ("没收", "mò shōu"), ("淹没", "yān mò"), ("差不多", "chà bu duō"), ("出差", "chū chāi"), ("差点", "chà diǎn"),
    ("看着", "kàn zhe"), ("睡着", "shuì zháo"), ("着急", "zháo jí"), ("找不着", "zhǎo bu zháo"), ("着火", "zháo huǒ"),
    ("放假", "fàng jià"), ("假期", "jià qī"), ("请假", "qǐng jià"), ("休假", "xiū jià"), ("地方", "dì fang"), ("地球", "dì qiú"),
    ("地上", "dì shang"), ("地下", "dì xià"), ("地点", "dì diǎn"), ("地址", "dì zhǐ"), ("地图", "dì tú"), ("土地", "tǔ dì"),
    ("目的", "mù dì"), ("的确", "dí què"), ("打的", "dǎ dī"), ("数学", "shù xué"), ("数数", "shǔ shù"), ("都市", "dū shì"),
    ("首都", "shǒu dū"), ("成都", "chéng dū"), ("调查", "diào chá"), ("空调", "kōng tiáo"), ("空儿", "kòng r"), ("有空", "yǒu kòng"),
    ("没空", "méi kòng"), ("中奖", "zhòng jiǎng"), ("相信", "xiāng xìn"), ("照相", "zhào xiàng"), ("真相", "zhēn xiàng"),
    ("角色", "jué sè"), ("处理", "chǔ lǐ"), ("到处", "dào chù"), ("好处", "hǎo chù"), ("尽管", "jǐn guǎn"), ("尽量", "jǐn liàng"),
    ("弹琴", "tán qín"), ("炸弹", "zhà dàn"), ("子弹", "zǐ dàn"), ("答应", "dā ying"), ("应该", "yīng gāi"), ("反应", "fǎn yìng"),
    ("发现", "fā xiàn"), ("头发", "tóu fa"), ("理发", "lǐ fà"), ("什么", "shén me"), ("怎么", "zěn me"), ("这么", "zhè me"),
    ("那么", "nà me"), ("朋友", "péng you"), ("知道", "zhī dào"), ("东西", "dōng xi"), ("妈妈", "mā ma"), ("爸爸", "bà ba"),
    ("哥哥", "gē ge"), ("姐姐", "jiě jie"), ("弟弟", "dì di"), ("妹妹", "mèi mei"), ("孩子", "hái zi"), ("谢谢", "xiè xie"),
    ("先生", "xiān sheng"), ("我们", "wǒ men"), ("你们", "nǐ men"), ("他们", "tā men"), ("她们", "tā men"), ("不是", "bú shì"),
    ("不要", "bú yào"), ("不会", "bú huì"), ("不对", "bú duì"), ("不用", "bú yòng"), ("不在", "bú zài"), ("不够", "bú gòu"),
    ("特工", "tè gōng"), ("曾经", "céng jīng"), ("似的", "shì de"), ("薄弱", "bó ruò"), ("琢磨", "zuó mo"), ("暖和", "nuǎn huo"),
];

/// Lecture habituelle des particules, que la table par caractère donne sous leur forme pleine.
fn particle(c: char) -> Option<&'static str> {
    Some(match c {
        '的' | '得' | '地' => "de",
        '了' => "le",
        '着' => "zhe",
        '吗' => "ma",
        '呢' => "ne",
        '吧' => "ba",
        '啊' => "a",
        '们' => "men",
        '都' => "dōu",
        '还' => "hái",
        '没' => "méi",
        '为' => "wèi",
        '行' => "xíng",
        '长' => "cháng",
        _ => return None,
    })
}

pub fn pinyin(text: &str) -> Vec<Ruby> {
    let chars: Vec<char> = text.chars().collect();
    let mut out: Vec<Ruby> = Vec::with_capacity(chars.len());
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if !is_han(c) {
            match out.last_mut() {
                Some((t, r)) if r.is_empty() => t.push(c),
                _ => out.push((c.to_string(), String::new())),
            }
            i += 1;
            continue;
        }
        let word = WORDS
            .iter()
            .filter(|(w, _)| w.chars().enumerate().all(|(k, wc)| chars.get(i + k) == Some(&wc)))
            .max_by_key(|(w, _)| w.len());
        if let Some((w, reading)) = word {
            for (wc, r) in w.chars().zip(reading.split(' ')) {
                out.push((wc.to_string(), r.to_owned()));
            }
            i += w.chars().count();
            continue;
        }
        let reading = particle(c).or_else(|| c.to_pinyin().map(|p| p.with_tone())).unwrap_or_default();
        out.push((c.to_string(), reading.to_owned()));
        i += 1;
    }
    out
}

pub fn plain(ruby: &[Ruby]) -> String {
    ruby.iter()
        .map(|(t, r)| if r.is_empty() { t.trim() } else { r.as_str() })
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_word_has_one_reading_per_character() {
        for (w, r) in WORDS {
            assert_eq!(w.chars().count(), r.split(' ').count(), "{w}");
        }
    }

    #[test]
    fn context_changes_the_reading() {
        assert_eq!(plain(&pinyin("我得走了")), "wǒ děi zǒu le");
        assert_eq!(plain(&pinyin("我觉得他在银行睡觉。")), "wǒ jué de tā zài yín háng shuì jiào 。");
        assert_eq!(plain(&pinyin("你好，FBI")), "nǐ hǎo ，FBI");
    }
}
