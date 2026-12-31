//! The maps of the user's own matches: which of a tool's new maps they played on
//! (docs/extractors.md, "Which maps come by themselves").
//!
//! A game can have 150 maps and tens of gigabytes; whoever adds it wants the few they have replays
//! of. So the manager fetches by itself only those (`Manager::extract_mine`, after a game was added
//! and at the regular look), what a game update brought to someone who has the rest
//! (`by_themselves`), and everything only when asked for (`Settings::all_maps`).

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use heat3d_plugins::Manifest;

use crate::manager::Manager;
use crate::maps::{Counts, ExtractRequest, Status};

/// The game and map of every replay and match the Library knows.
pub type Played = Arc<dyn Fn() -> Vec<(String, String)> + Send + Sync>;

/// So many new maps come by themselves in any case: a small game, or an update's worth.
pub(crate) const FEW: u64 = 5;

fn plain(s: &str) -> String {
    s.chars().filter(|c| c.is_ascii_alphanumeric()).collect::<String>().to_ascii_lowercase()
}

/// Whether a match's game (`war-thunder`, `battlefield-6`, `r6siege`) is the one of this id or name.
fn same_game(played: &str, name: &str) -> bool {
    let p = plain(played);
    let p = if p == "r6siege" { "r6".into() } else { p };
    let n = plain(name);
    !p.is_empty() && (p == n || (p == "dota" && n == "dota2") || (p == "dota2" && n == "dota"))
}

/// Digital Combat Simulator's own names of theatres whose folder is called otherwise (as `ALSO` in src/plugins/getMap.ts).
const ALSO: [(&str, &str); 3] = [("germanycw", "germanycoldwar"), ("marianaislandswwii", "marianaswwii"), ("sinaimap", "sinai")];

/// Whether an extractor's map (`id`, `title`) is the one a match names: by its whole name, its last part
/// (`spaces/44_Path_warrior`), or with the game before it (`r6_Clubhouse`). A lap that names a track without its layout
/// is on any of them (`ks_barcelona@layout_gp`).
fn same_map(played: &str, game: &str, id: &str, title: &str) -> bool {
    let last = played.rsplit(['/', '\\']).next().unwrap_or(played);
    let track = id.split_once('@').map(|(t, _)| plain(t));
    [played, last].into_iter().map(plain).any(|p| {
        let id = plain(id);
        let also = ALSO.iter().find(|(a, _)| *a == p).map(|(_, b)| *b);
        !p.is_empty() && (p == id || also == Some(id.as_str()) || track.as_deref() == Some(p.as_str()) || p == plain(title) || format!("{}{p}", plain(game)) == id)
    })
}

/// The new maps of `status` the user has matches on, by the tool's game key. `plugin`: the tool's, which knows the
/// games by more names than the tool's status does.
pub fn mine(status: &Status, plugin: Option<&Manifest>, played: &[(String, String)]) -> BTreeMap<String, Vec<String>> {
    let mut out = BTreeMap::new();
    for g in status.games.iter().filter(|g| g.found) {
        let mut names = vec![g.game.clone(), g.label.clone()];
        for p in plugin.into_iter().flat_map(|p| &p.games) {
            // The tool's only game, or the one it calls by one of these names.
            if status.games.len() == 1 || names.iter().any(|n| plain(n) == plain(&p.id) || plain(n) == plain(&p.name)) {
                names.extend([p.id.clone(), p.name.clone()]);
            }
        }
        let maps: Vec<&str> = played.iter().filter(|(game, _)| names.iter().any(|n| same_game(game, n))).map(|(_, m)| m.as_str()).collect();
        let ids: BTreeSet<String> =
            g.maps.iter().filter(|m| m.state == "new" && maps.iter().any(|p| same_map(p, &g.game, &m.id, &m.title))).map(|m| m.id.clone()).collect();
        if !ids.is_empty() {
            out.insert(g.game.clone(), ids.into_iter().collect());
        }
    }
    out
}

/// Whether all of a game's new maps come by themselves: they are few, or the user has most of the game's maps already.
pub fn by_themselves(c: &Counts) -> bool {
    c.new <= FEW.max(c.current + c.changed + c.outdated)
}

impl Manager {
    /// Where the user's own matches are listed (the Library).
    pub fn set_played(&self, f: Played) {
        *self.played.write().unwrap() = Some(f);
    }

    pub(crate) fn mine_of(&self, id: &str, status: &Status) -> BTreeMap<String, Vec<String>> {
        let Some(f) = self.played.read().unwrap().clone() else { return BTreeMap::new() };
        let plugin = self.manifests().into_iter().find(|m| m.program(id).is_some());
        mine(status, plugin.as_ref(), &f())
    }

    /// The user asked for every map of this tool: the ones a game update brings later come by themselves too.
    pub(crate) fn wants_all(&self, id: &str) -> bool {
        self.settings().all_maps.contains(id)
    }

    /// The new maps that come without being asked for, by game: all of them where they are few or the user wants
    /// them all, else those of the user's own matches.
    pub(crate) fn come_by_themselves(&self, id: &str, status: &Status) -> BTreeMap<String, Vec<String>> {
        let mut out = self.mine_of(id, status);
        for g in status.games.iter().filter(|g| g.found && (self.wants_all(id) || by_themselves(&g.counts))) {
            let new: Vec<String> = g.maps.iter().filter(|m| m.state == "new").map(|m| m.id.clone()).collect();
            if !new.is_empty() {
                out.insert(g.game.clone(), new);
            }
        }
        out
    }

    /// Fetches the maps that come by themselves, one game after the other; how many there are.
    pub async fn extract_mine(self: &Arc<Self>, id: &str) -> Result<usize, String> {
        let status = self.map_status(id, false).await;
        if let Some(e) = &status.error {
            return Err(e.clone());
        }
        let mut n = 0;
        for (game, maps) in self.come_by_themselves(id, &status) {
            n += maps.len();
            self.extract(id, ExtractRequest { game: Some(game), maps, ..Default::default() }).await?;
        }
        Ok(n)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::maps::parse_status;

    fn played(list: &[(&str, &str)]) -> Vec<(String, String)> {
        list.iter().map(|(g, m)| (g.to_string(), m.to_string())).collect()
    }

    /// 2026-12-31, the first hour of a new user: 158 maps in the order of the alphabet, the one of the match among the last.
    #[test]
    fn only_the_maps_of_the_users_matches_are_theirs() {
        let s = parse_status(
            br#"{"games":[{"game":"warthunder","label":"War Thunder","found":true,"maps":[{"id":"air_x","title":"Air X","state":"new"},
            {"id":"avg_made_up","title":"Made Up","state":"new"},{"id":"avg_there","title":"There","state":"current"}]}]}"#,
        );
        let got = mine(&s, None, &played(&[("war-thunder", "avg_made_up"), ("warthunder", "avg_there"), ("cs2", "air_x")]));
        assert_eq!(got, BTreeMap::from([("warthunder".to_string(), vec!["avg_made_up".to_string()])]), "not what is there, not another game's");
        assert!(mine(&s, None, &[]).is_empty());
    }

    #[test]
    fn a_match_and_a_tool_may_write_game_and_map_differently() {
        let s = parse_status(
            br#"{"games":[{"game":"battlefield-6","label":"Battlefield 6","found":true,"maps":[{"id":"MP_One","state":"new"}]},
            {"game":"battlefield-1","label":"Battlefield 1","found":true,"maps":[{"id":"MP_One","state":"new"}]},
            {"game":"r6","label":"Rainbow Six Siege","found":true,"maps":[{"id":"r6_House","state":"new"},{"id":"r6_Other","state":"new"}]},
            {"game":"wows","label":"World of Warships","found":true,"maps":[{"id":"44_Some_way","state":"new"}]},
            {"game":"gone","label":"Gone","found":false,"maps":[{"id":"a","state":"new"}]}]}"#,
        );
        let got = mine(&s, None, &played(&[("battlefield-6", "mp_one"), ("r6siege", "House"), ("wows", "spaces/44_Some_way"), ("gone", "a")]));
        assert_eq!(got.keys().collect::<Vec<_>>(), ["battlefield-6", "r6", "wows"]);
        assert_eq!(got["r6"], ["r6_House"]);
    }

    /// The keys and names the tools really use (2026-12-31).
    #[test]
    fn a_theatre_by_its_own_name_and_a_track_without_its_layout() {
        let s = parse_status(
            br#"{"games":[{"game":"dcs","label":"DCS World","found":true,"maps":[{"id":"GermanyColdWar","state":"new"},{"id":"Syria","state":"new"}]},
            {"game":"ac","label":"Assetto Corsa","found":true,"maps":[{"id":"ks_one@layout_a","state":"new"},{"id":"ks_one@layout_b","state":"new"},{"id":"ks_two","state":"new"}]}]}"#,
        );
        let got = mine(&s, None, &played(&[("dcs", "GermanyCW"), ("assetto-corsa", "ks_one")]));
        assert_eq!(got["dcs"], ["GermanyColdWar"]);
        assert_eq!(got["ac"], ["ks_one@layout_a", "ks_one@layout_b"]);
    }

    #[test]
    fn a_game_update_comes_by_itself_a_whole_game_does_not() {
        let c = |new, current| Counts { new, current, ..Default::default() };
        assert!(by_themselves(&c(3, 150)) && by_themselves(&c(2, 0)));
        assert!(!by_themselves(&c(158, 0)) && !by_themselves(&c(157, 1)));
    }
}
