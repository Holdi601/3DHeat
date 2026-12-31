//! What a match was, in the words its converter's file names use: the mode
//! (`Competitive`, `Conquest`, `Race`) and the type (`Premier`, `Pro`,
//! `Realistic-Ground`, `Dry-12-Laps-GT3`). A file named by the rule
//!
//!   <Map>_<Mode>_<Type>[_<Event>-<Year>][_<TeamA>-vs-<TeamB>]_[<date>-]<id>
//!
//! says both in its name. A file with an older name gets the same words from
//! what it holds: its manifest, its match document, its `.meta.json`. What a
//! match does not say stays empty, never a guess.
//!
//! This is the mode and type part of `match_name.py`, which every 3DHeat
//! converter carries; `tests/match-words.json` holds that file's own answers
//! for made-up matches, and `tests/words.rs` compares.

use std::sync::OnceLock;

use regex::{Regex, RegexBuilder};
use serde_json::{json, Map, Value};
use unicode_normalization::UnicodeNormalization;

/// Bumped when the words are worked out differently: the catalogue's matches are then asked again.
pub const VERSION: i64 = 3;

/// A mode and a type, each only when known.
pub type Words = (Option<String>, Option<String>);

macro_rules! re {
    (i $s:expr) => {{
        static R: OnceLock<Regex> = OnceLock::new();
        R.get_or_init(|| RegexBuilder::new($s).case_insensitive(true).build().unwrap())
    }};
    ($s:expr) => {{
        static R: OnceLock<Regex> = OnceLock::new();
        R.get_or_init(|| Regex::new($s).unwrap())
    }};
}

/// Any text as one field: plain letters and digits, `-` for everything else.
pub fn text(s: &str) -> String {
    let mut plain = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            'ø' => plain.push('o'),
            'Ø' => plain.push('O'),
            'ł' => plain.push('l'),
            'Ł' => plain.push('L'),
            'đ' | 'ð' => plain.push('d'),
            'Đ' => plain.push('D'),
            'ß' => plain.push_str("ss"),
            'æ' => plain.push_str("ae"),
            'Æ' => plain.push_str("AE"),
            'œ' => plain.push_str("oe"),
            'Œ' => plain.push_str("OE"),
            'ı' => plain.push('i'),
            'þ' => plain.push_str("th"),
            'Þ' => plain.push_str("Th"),
            '&' => plain.push_str("-and-"),
            '+' => plain.push_str("-plus-"),
            '\'' | '\u{2019}' => {}
            c => plain.push(c),
        }
    }
    let ascii: String = plain.nfkd().filter(char::is_ascii).collect();
    re!("[^A-Za-z0-9]+").replace_all(&ascii, "-").trim_matches('-').to_owned()
}

/// `text`, or nothing when nothing is left.
fn word(s: &str) -> Option<String> {
    Some(text(s)).filter(|t| !t.is_empty())
}

fn some(s: &str) -> Option<String> {
    Some(s.to_owned())
}

/// The words of a name of the rule; `None` for a name of another kind.
pub fn from_name(stem: &str) -> Option<Words> {
    let f: Vec<&str> = stem.split('_').collect();
    if !(4..=6).contains(&f.len()) || f.iter().any(|x| x.is_empty()) {
        return None;
    }
    // A game's or a recorder's own name may have as many parts: `Tacview-..-BlueFlag_Syria_2014_01`, `Narva_RAAS_v1_2026`.
    let number = re!(r"^v?\d+$");
    if !re!("^(?:[A-Z0-9]|unknown-map$)").is_match(f[0]) || re!(r"^(?:Tacview-\d|\d+$)").is_match(f[0]) || number.is_match(f[1]) || number.is_match(f[2]) {
        return None;
    }
    let (mut teams, mut event) = (false, false);
    for x in &f[3..f.len() - 1] {
        if x.contains("-vs-") && !teams {
            teams = true;
        } else if re!(r"-20\d\d$").is_match(x) && !event {
            event = true;
        } else {
            return None;
        }
    }
    let known = |s: &str, none: &str| (s != none).then(|| s.to_owned());
    Some((known(f[1], "unknown-mode"), known(f[2], "unknown-type")))
}

/// The document's keys that name the mode or the type, taken as they are.
const KEYS: &[&str] = &[
    "mode", "gameMode", "matchMode", "gameType", "scenario", "battleClass", "difficulty", "mission", "match_type", "tournament", "league", "lobbyType", "queueId", "queue", "roundsToWin", "layer", "gameplay", "battleType",
    "server", "track", "session", "sessionType", "weather", "laps", "minutes", "carClass", "car",
];

/// What of a match document tells the mode and the type. The document itself can be large and is not kept.
pub fn facts(doc: &Value) -> Value {
    let mut o = Map::new();
    for k in KEYS {
        if let Some(v) = doc.get(k).filter(|v| v.is_string() || v.is_number() || v.is_boolean()) {
            o.insert((*k).into(), v.clone());
        }
    }
    if let Some(n) = doc.pointer("/car/name") {
        o.insert("car".into(), n.clone());
    }
    if let Some(l) = doc.pointer("/gem/leagueid").filter(|_| falsy(doc.get("league"))) {
        o.insert("league".into(), l.clone());
    }
    if doc.get("esports").is_some_and(Value::is_object) {
        o.insert("esports".into(), json!(doc["esports"].as_object().is_some_and(|e| !e.is_empty())));
        if let Some(t) = doc.pointer("/esports/tournament/name").filter(|_| falsy(doc.get("tournament"))) {
            o.insert("tournament".into(), t.clone());
        }
    }
    let players = doc.get("players").and_then(Value::as_array);
    o.insert("playerCount".into(), json!(players.map_or(0, Vec::len)));
    if let Some(t) = players.into_iter().flatten().filter_map(|p| whole(p.get("tier"))).max() {
        o.insert("tier".into(), json!(t));
    }
    if let Some(s) = doc.pointer("/header/server_name") {
        o.insert("serverName".into(), s.clone());
    }
    let rank = doc.get("profiles").and_then(Value::as_object).into_iter().flat_map(|p| p.values()).filter_map(|p| whole(p.get("rank"))).max();
    o.insert("rank".into(), json!(rank.unwrap_or(0)));
    if let Some(r) = cs2_rounds(doc) {
        o.insert("rounds".into(), json!(r));
    }
    Value::Object(o)
}

fn falsy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) | Some(Value::Bool(false)) => true,
        Some(Value::String(s)) => s.is_empty(),
        Some(Value::Number(n)) => n.as_f64() == Some(0.0),
        _ => false,
    }
}

/// A whole number, also one written as text (`"8"`).
fn whole(v: Option<&Value>) -> Option<i64> {
    match v? {
        Value::Number(n) => n.as_i64().or_else(|| n.as_f64().map(|f| f as i64)),
        Value::String(s) => s.trim().parse().ok(),
        _ => None,
    }
}

/// The most rounds a demo's server allowed: its own rule, else measured from the sides' swap.
fn cs2_rounds(doc: &Value) -> Option<i64> {
    for e in doc.get("events").and_then(Value::as_array).into_iter().flatten().rev() {
        if !["name", "type", "cvarname"].iter().any(|k| e.get(k).and_then(Value::as_str) == Some("mp_maxrounds")) {
            continue;
        }
        for k in ["value", "cvarvalue", "decoded"] {
            let n = match e.get(k) {
                Some(Value::Number(n)) => n.as_f64(),
                Some(Value::String(s)) => s.trim().parse::<f64>().ok(),
                _ => None,
            };
            if let Some(n) = n {
                return Some(n as i64);
            }
        }
    }
    whole(doc.get("halfLength")).filter(|h| *h != 0).map(|h| 2 * h)
}

/// The words from what a match says. `facts`: of its match document (`facts`); `mode`: its manifest's own word;
/// `map`: its map (Squad's layer says the mode); `side`: the `.meta.json` beside it.
pub fn describe(game: Option<&str>, stem: &str, facts: &Value, mode: Option<&str>, map: Option<&str>, side: &Value) -> Words {
    let raw = |v: &Value, k: &str| -> Option<String> {
        match v.get(k) {
            v if falsy(v) => None,
            Some(Value::String(s)) => Some(s.clone()),
            Some(Value::Number(n)) => Some(n.to_string()),
            _ => None,
        }
    };
    let d = |k: &str| raw(facts, k);
    let s = |k: &str| raw(side, k);
    let tagged = side.get("tags").and_then(Value::as_array).is_some_and(|t| t.iter().any(|x| x == "pro"));
    let pro = s("event").is_some() || d("tournament").is_some() || tagged || s("type").as_deref() == Some("Pro");
    let or_pro = |pro: bool, t: Option<String>| if pro { some("Pro") } else { t };
    let general = d("mode").or_else(|| mode.map(str::to_owned)).and_then(|m| word(&m));
    match game.unwrap_or("") {
        "warthunder" => {
            let c = re!(r"^.+?(?:_(AB|RB|SB)(?:_([A-Za-z]+\d*))?)?_(?:\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d|unknown)_[0-9a-f]+(?:_.*)?$").captures(stem);
            let part = |i: usize| c.as_ref().and_then(|c| c.get(i)).map(|m| m.as_str().to_owned());
            warthunder(
                part(1).or_else(|| d("difficulty")).or_else(|| s("battle")),
                d("battleClass").or_else(|| mode.map(str::to_owned)).or_else(|| s("vehicle")),
                part(2).or_else(|| d("mission").and_then(|m| m.rsplit('_').next().map(str::to_owned))),
                !falsy(side.get("clanBattle")),
            )
        }
        "cs2" => {
            let n = whole(facts.get("playerCount")).unwrap_or(0);
            let mode = match whole(facts.get("rounds")) {
                Some(24 | 30) if n >= 9 => some("Competitive"),
                Some(16) if (3..=5).contains(&n) => some("Wingman"),
                _ => None,
            };
            let server = d("serverName").unwrap_or_default().to_lowercase();
            // A demo that is not converted does not tell its players' ranks: Premier or Matchmaking stays open.
            let kind = if server.starts_with("valve") {
                facts.get("rank").map(|r| if whole(Some(r)).unwrap_or(0) > 18 { "Premier" } else { "Matchmaking" })
            } else {
                server.contains("faceit").then_some("FACEIT")
            };
            (mode, or_pro(pro, kind.map(str::to_owned)))
        }
        "wows" => {
            let tiers = side.get("tiers").and_then(Value::as_array).into_iter().flatten().filter_map(|t| whole(Some(t)));
            wows(d("gameType").or_else(|| s("mode")), d("scenario"), whole(facts.get("tier")).filter(|t| *t != 0).or_else(|| tiers.max()))
        }
        "dcs" => match re!(i r"^Tacview-\d{8}-\d{6}-DCS(?:-(Host|Client))?(?:-(.+))?$").captures(stem) {
            Some(c) => {
                let who = match c.get(1).map(|m| m.as_str().to_ascii_lowercase()).as_deref() {
                    Some("host") => "Server",
                    Some("client") => "Client",
                    _ => "Single-Player",
                };
                (dcs_mission(c.get(2).map_or("", |m| m.as_str())), some(who))
            }
            None => (d("mission").and_then(|m| dcs_mission(&m)), None),
        },
        "r6" => {
            let t = d("match_type").unwrap_or_default().trim().to_owned();
            let kind = match t.to_lowercase().as_str() {
                "ranked" => some("Ranked"),
                "quick match" => some("Quick-Match"),
                "standard" => some("Standard"),
                "unranked" => some("Unranked"),
                x if x.starts_with("custom") => some("Custom"),
                _ => word(&t),
            };
            match general {
                // Some matches name the playlist in front of the mode.
                Some(m) if m.to_lowercase().starts_with("quick-match-") => (word(&m["quick-match-".len()..]), or_pro(pro, some("Quick-Match"))),
                m => (m, or_pro(pro, kind)),
            }
        }
        "dota2" => {
            let mode = whole(facts.get("gameMode")).map(|m| dota_mode(m).map_or(format!("Mode-{m}"), str::to_owned));
            let lobby = facts.get("lobbyType").and_then(Value::as_i64).and_then(|l| match l {
                0 => some("Public"),
                1 => some("Practice"),
                2 => some("Tournament"),
                4 => some("Coop"),
                7 => some("Ranked"),
                12 => some("Event"),
                _ => None,
            });
            (mode, or_pro(d("league").or_else(|| s("leagueTier")).is_some(), lobby))
        }
        "deadlock" => (
            d("gameMode").or_else(|| s("gameMode")).and_then(|m| word(&m)),
            or_pro(pro, d("matchMode").or_else(|| s("matchMode")).or_else(|| s("mode")).and_then(|m| word(&m))),
        ),
        "lol" => {
            let told = d("gameMode").unwrap_or_default();
            let mode = match told.to_lowercase().as_str() {
                "classic" => some("Classic"),
                "aram" => some("ARAM"),
                "urf" => some("URF"),
                "cherry" => some("Arena"),
                _ => word(&told).or(general),
            };
            let queue = facts.get("queueId").and_then(Value::as_i64).and_then(|q| match q {
                0 => some("Custom"),
                400 | 430 | 450 => some("Normal"),
                420 => some("Ranked"),
                440 => some("Ranked-Flex"),
                490 => some("Quickplay"),
                700 => some("Clash"),
                _ => None,
            });
            (mode, or_pro(pro || !falsy(facts.get("esports")), queue))
        }
        "valorant" => {
            let mode = if whole(facts.get("roundsToWin")) == Some(13) { some("Standard") } else { d("mode").or_else(|| d("gameMode")).and_then(|m| word(&m)) };
            (mode, or_pro(pro || !falsy(facts.get("esports")), d("queue").or_else(|| d("queueId")).and_then(|q| word(&q))))
        }
        "squad" => squad(&d("layer").or_else(|| map.map(str::to_owned)).unwrap_or_default()),
        "wot" => {
            let play: String = d("gameplay").unwrap_or_default().to_lowercase().chars().take_while(char::is_ascii_lowercase).collect();
            let mode = match play.as_str() {
                "ctf" => some("Standard"),
                "domination" => some("Encounter"),
                "assault" => some("Assault"),
                p => word(p).or(general),
            };
            let kind = d("battleType").map(|b| match b.as_str() {
                "1" => "Random".to_owned(),
                "2" => "Training".to_owned(),
                b => format!("Type-{b}"),
            });
            (mode, kind)
        }
        "arma3" => (d("mission").and_then(|m| word(&m)).or(general), (!falsy(facts.get("server"))).then(|| "Server".to_owned())),
        _ if d("track").is_some() || d("session").is_some() => race(facts, &d),
        _ => (general, None),
    }
}

/// (`Conquest`, `Realistic-Ground`): `battle` names the battle's kind (`RB ground`, `air_ground_Conq`), `mission` is its
/// short name (`Conq2`; the number, the point layout, is no mode).
/// A mode in a player's words where the game's own short word for it is known ("NDom" is Domination at sea, and the
/// type says "Naval" already); any other word as it is. Also for the word a file's name carries.
pub fn plain_mode(game: Option<&str>, word: &str) -> String {
    let plain = match (game.unwrap_or(""), word.to_lowercase().as_str()) {
        ("warthunder", "dom" | "ndom") => "Domination",
        ("warthunder", "conq" | "nconq") => "Conquest",
        ("warthunder", "bttl" | "nbttl") => "Battle",
        ("warthunder", "gs") => "Ground-Strike",
        _ => word,
    };
    plain.to_owned()
}

fn warthunder(difficulty: Option<String>, battle: Option<String>, mission: Option<String>, clan: bool) -> Words {
    let mode = mission.as_deref().and_then(|m| re!(r"^([A-Za-z]+?)\d*$").captures(m)).and_then(|c| word(&plain_mode(Some("warthunder"), &c[1])));
    let b = battle.unwrap_or_default().to_lowercase();
    let has = |w: &[&str]| w.iter().any(|x| b.contains(x));
    let place = if has(&["naval", "ship", "fleet"]) {
        "Naval"
    } else if has(&["heli"]) {
        "Helicopter"
    } else if has(&["ground", "tank"]) {
        "Ground"
    } else if has(&["air", "aviation"]) {
        "Air"
    } else {
        ""
    };
    let how = match difficulty.unwrap_or_default().to_lowercase().as_str() {
        "ab" | "arcade" => "Arcade",
        "rb" | "realistic" => "Realistic",
        "sb" | "simulator" | "hardcore" => "Simulator",
        _ => "",
    };
    if how.is_empty() && place.is_empty() {
        return (mode, None);
    }
    (mode, Some(join(&[if how.is_empty() { "unknown-difficulty" } else { how }, place, if clan { "Squadron" } else { "" }])))
}

fn join(parts: &[&str]) -> String {
    parts.iter().filter(|p| !p.is_empty()).copied().collect::<Vec<_>>().join("-")
}

/// (`Domination`, `Clan-T8`): the tier is the battle's, its highest ship's.
fn wows(game_type: Option<String>, scenario: Option<String>, tier: Option<i64>) -> Words {
    let raw = game_type.unwrap_or_default();
    let kind = match raw.to_lowercase().as_str() {
        "rankedbattle" | "ranked" => some("Ranked"),
        "clanbattle" | "clan" => some("Clan"),
        "randombattle" | "random" | "pvp" => some("Random"),
        "cooperativebattle" | "pve" | "coop" => some("Coop"),
        "brawlbattle" => some("Brawl"),
        "eventbattle" => some("Event"),
        "trainingbattle" | "trainingroom" => some("Training"),
        _ => word(raw.strip_suffix("Battle").unwrap_or(&raw)),
    };
    let scenario = scenario.unwrap_or_default();
    let low = scenario.to_lowercase();
    let base = re!(r"^(?:ranked|cvc|clan)_").replace(&low, "");
    let base = re!(r"_(?:\d+point|localweather|romb|\d+x\d+)").replace_all(&base, "");
    let mode = match base.as_ref() {
        "domination" => some("Domination"),
        "armsrace" => some("Arms-Race"),
        "epicenter" => some("Epicenter"),
        "skirmish" | "standard" => some("Standard"),
        "airship" => some("Airship-Escort"),
        "convoy" => some("Convoy"),
        _ => word(&scenario),
    };
    (mode, kind.map(|k| tier.map_or(k.clone(), |t| format!("{k}-T{t}"))))
}

/// DCS has no game modes: what is played is the campaign or mission the recording's name says.
fn dcs_mission(name: &str) -> Option<String> {
    if let Some(c) = re!(r"^BlueFlag_[A-Za-z]+_(\d{4})(?:_\d+)?$").captures(name) {
        return Some(format!("BlueFlag-{}", &c[1]));
    }
    if let Some(c) = re!(r"^SPS-Contention-(?:(?:Caucasus|Syria|PG|PersianGulf|GermanyCW|Sinai|Kola|Marianas\w*|Normandy\w*|Nevada|Afghanistan|Iraq)-)?([A-Za-z]+)(?:-E\d*)?$").captures(name) {
        return Some(format!("SPS-Contention-{}", &c[1]));
    }
    let s = re!(r"^Server_\d+_").replace(name, "");
    let s = re!(i r"[_ ](?:Version[_ ]?|v\.?)?\d+(?:\.\d+)+$").replace(&s, "");
    let mut s = re!(i "_Version$").replace(&s, "").into_owned();
    // The theatre is the map's field. Taken out one at a time: two in a row share the `_` between them.
    loop {
        let t = re!(r"_(?:Cauc|Caucasus|Syria|PG|Germany\w*)(_|$)").replace(&s, "$1").into_owned();
        if t == s {
            return word(&s);
        }
        s = t;
    }
}

fn dota_mode(n: i64) -> Option<&'static str> {
    Some(match n {
        1 => "All-Pick",
        2 => "Captains-Mode",
        3 => "Random-Draft",
        4 => "Single-Draft",
        5 => "All-Random",
        8 => "Reverse-Captains-Mode",
        11 => "Mid-Only",
        12 => "Least-Played",
        16 => "Captains-Draft",
        17 => "Balanced-Draft",
        18 => "Ability-Draft",
        20 => "All-Random-Deathmatch",
        21 => "1v1-Mid",
        22 => "All-Draft",
        23 => "Turbo",
        24 => "Mutation",
        _ => return None,
    })
}

/// A Squad layer's mode and type: `Narva_RAAS_v1` -> (`RAAS`, `Layer-v1`).
fn squad(layer: &str) -> Words {
    let mut p: Vec<&str> = layer.split('_').filter(|x| !x.is_empty()).collect();
    let v = if p.len() > 1 && re!(i r"^v\d+$").is_match(p[p.len() - 1]) { p.pop() } else { None };
    let modes = re!(i "^(?:R?AAS|Invasion|Insurgency|TC|TerritoryControl|Destruction|Skirmish|Seed|Training|Tanks|FogOfWar|Tutorial)$");
    match (1..p.len()).find(|&i| modes.is_match(p[i])) {
        Some(i) => (word(&p[i..].join("-")), v.map(|v| format!("Layer-{}", v.to_lowercase()))),
        None => (None, None),
    }
}

/// (`Race`, `Dry-12-Laps-GT3`): every racing game; the car where its class is not told.
fn race(facts: &Value, d: &dyn Fn(&str) -> Option<String>) -> Words {
    let session = d("sessionType").or_else(|| d("session")).unwrap_or_default();
    let low = session.to_lowercase();
    let names = [
        ("race", "Race"),
        ("quali", "Qualifying"),
        ("practice", "Practice"),
        ("hotlap", "Hotlap"),
        ("hot lap", "Hotlap"),
        ("hotstint", "Hotstint"),
        ("time", "Time-Attack"),
        ("rally", "Rally"),
        ("drift", "Drift"),
    ];
    let mode = names.iter().find(|(k, _)| low.contains(k)).map(|(_, v)| (*v).to_owned()).or_else(|| word(&session));
    let w = d("weather").unwrap_or_default().to_lowercase();
    let wet = match w.as_str() {
        "" => "",
        w if ["wet", "rain", "storm", "snow", "ice"].iter().any(|x| w.contains(x)) => "Wet",
        _ => "Dry",
    };
    let laps = facts.get("laps").and_then(Value::as_i64).filter(|n| *n != 0);
    let minutes = whole(facts.get("minutes")).filter(|n| *n != 0);
    let length = laps.map(|n| format!("{n}-Laps")).or_else(|| minutes.map(|n| format!("{n}-Min"))).unwrap_or_default();
    let car = d("carClass").or_else(|| d("car")).map(|c| text(&c)).unwrap_or_default();
    (mode, Some(join(&[wet, &length, &car])).filter(|t| !t.is_empty()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_games_short_word_for_a_mode_is_said_plainly() {
        assert_eq!(plain_mode(Some("warthunder"), "NDom"), "Domination");
        assert_eq!(plain_mode(Some("warthunder"), "GS"), "Ground-Strike");
        assert_eq!(plain_mode(Some("warthunder"), "Conq"), "Conquest");
        // A word nobody knows better, and another game's word, stay as they are.
        assert_eq!(plain_mode(Some("warthunder"), "Convoy"), "Convoy");
        assert_eq!(plain_mode(Some("cs2"), "GS"), "GS");
        assert_eq!(plain_mode(None, "NDom"), "NDom");
    }

    #[test]
    fn names_of_the_rule_say_mode_and_type() {
        let w = |s: &str| from_name(s).map(|(a, b)| (a.unwrap_or_default(), b.unwrap_or_default()));
        let pair = |a: &str, b: &str| Some((a.to_owned(), b.to_owned()));
        assert_eq!(w("Mirage_Competitive_Pro_Made-Up-Cup-2026_Alpha-vs-Bravo_2026-04-01-1234567-m2"), pair("Competitive", "Pro"));
        assert_eq!(w("Finland_Conquest_Realistic-Ground_2026-11-13-2b315cb7003adc4f-client"), pair("Conquest", "Realistic-Ground"));
        assert_eq!(w("Nuke_unknown-mode_unknown-type_match1"), pair("", ""));
        // Names of other kinds: a game's, a recorder's, a user's own.
        for n in ["Tacview-20260301-120000-DCS-BlueFlag_Syria_2014_01", "Narva_RAAS_v1_2026", "avg_alpha_RB_Dom_2026-11-05_23-27-45_2b31", "run", "a_b_c_d", "One_Two_Three_Four_Five", "forest_valley_match_000"] {
            assert_eq!(from_name(n), None, "{n}");
        }
    }

    #[test]
    fn a_demo_that_is_not_converted_leaves_the_rank_open() {
        let raw = json!({ "serverName": "Valve Counter-Strike 2 server" });
        assert_eq!(describe(Some("cs2"), "match730_1", &raw, None, None, &Value::Null), (None, None));
        let read = facts(&json!({ "header": { "server_name": "Valve Counter-Strike 2 server" }, "profiles": { "1": { "rank": 15500 } } }));
        assert_eq!(describe(Some("cs2"), "match730_1", &read, None, None, &Value::Null).1.as_deref(), Some("Premier"));
    }
}
