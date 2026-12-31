//! Pro 1v1 matchup tips and lane marginals for Ranked.

use super::types::{RankedCounterItem, RankedEnemyMatchup, RankedPowerCurve};
use crate::matchup_reasons::explain_duel;
use crate::predictor::tables::LANE_KEYS;
use crate::pyfloat::py_sum;
use indexmap::IndexMap;
use std::collections::HashMap;
use std::io::{BufReader, ErrorKind, Read, Seek, SeekFrom};
use std::path::Path;

const STAGE_EDGE_THRESHOLD: f64 = 10.0;

pub fn stage_verdict(margin: f64) -> String {
    if margin >= STAGE_EDGE_THRESHOLD {
        "advantage"
    } else if margin <= -STAGE_EDGE_THRESHOLD {
        "disadvantage"
    } else {
        "even"
    }
    .into()
}

/// `(hero, opponent) -> (lv4, lv10, lv15, same_main_lane)` and `(hero, opponent) -> (swing, item, reason)`.
#[derive(Default)]
pub struct MatchupIndex {
    pub margins: HashMap<(String, String), (f64, f64, f64, bool)>,
    pub flips: HashMap<(String, String), (f64, String, String)>,
}

/// Python `float(x or 0.0)` on a CSV cell.
fn pyfloat_str(v: Option<&str>) -> Result<f64, ()> {
    match v.map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok(0.0),
        Some(s) => s.parse::<f64>().map_err(|_| ()),
    }
}

fn open_csv(path: &Path) -> Option<csv::Reader<BufReader<std::fs::File>>> {
    let mut file = std::fs::File::open(path).ok()?;
    let mut bom = [0u8; 3];
    let has_bom = match file.read_exact(&mut bom) {
        Ok(()) => bom == [0xEF, 0xBB, 0xBF],
        Err(e) if e.kind() == ErrorKind::UnexpectedEof => false,
        Err(_) => return None,
    };
    file.seek(SeekFrom::Start(if has_bom { 3 } else { 0 })).ok()?;
    Some(csv::ReaderBuilder::new().flexible(true).from_reader(BufReader::new(file)))
}

impl MatchupIndex {
    pub fn load(data_dir: &Path) -> Self {
        let mut idx = MatchupIndex::default();
        if let Some(mut rdr) = open_csv(&data_dir.join("mechanical_matchups_130x130.csv"))
            && let Ok(headers) = rdr.headers().cloned()
        {
            let col = |name: &str| headers.iter().position(|h| h == name);
            let (ci_hero, ci_opp, ci_lv4, ci_lv10, ci_lv15, ci_same) = (
                col("hero"),
                col("opponent"),
                col("margin_lv4"),
                col("margin_lv10"),
                col("margin_lv15"),
                col("same_main_lane"),
            );
            for rec in rdr.records().flatten() {
                let get = |ci: Option<usize>| ci.and_then(|i| rec.get(i)).map(str::trim);
                let (hero, opp) = (get(ci_hero).unwrap_or(""), get(ci_opp).unwrap_or(""));
                if hero.is_empty() || opp.is_empty() {
                    continue;
                }
                let (Ok(a), Ok(b), Ok(c)) =
                    (pyfloat_str(get(ci_lv4)), pyfloat_str(get(ci_lv10)), pyfloat_str(get(ci_lv15)))
                else {
                    continue;
                };
                let same = get(ci_same).unwrap_or("").eq_ignore_ascii_case("true");
                idx.margins.insert((hero.to_string(), opp.to_string()), (a, b, c, same));
            }
        }
        if let Some(mut rdr) = open_csv(&data_dir.join("counter_item_flips.csv"))
            && let Ok(headers) = rdr.headers().cloned()
        {
            let col = |name: &str| headers.iter().position(|h| h == name);
            let (ci_hero, ci_opp, ci_item, ci_reason, ci_swing) =
                (col("hero"), col("opponent"), col("counter_item"), col("reason"), col("swing"));
            for rec in rdr.records().flatten() {
                let get = |ci: Option<usize>| ci.and_then(|i| rec.get(i)).map(str::trim);
                let (hero, opp, item, reason) = (
                    get(ci_hero).unwrap_or(""),
                    get(ci_opp).unwrap_or(""),
                    get(ci_item).unwrap_or(""),
                    get(ci_reason).unwrap_or(""),
                );
                if hero.is_empty() || opp.is_empty() || item.is_empty() {
                    continue;
                }
                let swing = pyfloat_str(get(ci_swing)).unwrap_or(0.0);
                let key = (hero.to_string(), opp.to_string());
                if idx.flips.get(&key).is_none_or(|p| swing > p.0) {
                    idx.flips.insert(key, (swing, item.to_string(), reason.to_string()));
                }
            }
        }
        idx
    }
}

/// Board order (lane, then name), never entry order.
pub fn sort_enemy_picks(enemy: &[String], lanes: &IndexMap<String, String>) -> Vec<String> {
    let rank = |e: &String| lanes.get(e).and_then(|l| LANE_KEYS.iter().position(|k| k == l)).unwrap_or(LANE_KEYS.len());
    let mut v = enemy.to_vec();
    v.sort_by(|a, b| rank(a).cmp(&rank(b)).then_with(|| a.cmp(b)));
    v
}

fn curve(ms: &[(f64, f64, f64, bool)], focus: Option<String>) -> RankedPowerCurve {
    let n = ms.len() as f64;
    let avg = |f: fn(&(f64, f64, f64, bool)) -> f64| py_sum(ms.iter().map(f)) / n;
    RankedPowerCurve {
        lv4: stage_verdict(avg(|m| m.0)),
        lv10: stage_verdict(avg(|m| m.1)),
        lv15: stage_verdict(avg(|m| m.2)),
        focus_opponent: focus,
    }
}

pub type Tips = (Option<RankedPowerCurve>, Vec<RankedCounterItem>, Vec<RankedEnemyMatchup>, Option<RankedPowerCurve>);

/// Power curve, counter items, per-enemy matchups and the team curve for one hero (enemies already sorted).
pub fn build_matchup_tips(
    hero: &str,
    position: &str,
    enemy_picks: &[String],
    enemy_lanes: &IndexMap<String, String>,
    idx: &MatchupIndex,
) -> Tips {
    if enemy_picks.is_empty() {
        return (None, vec![], vec![], None);
    }
    let key = |e: &String| (hero.to_string(), e.clone());
    let focus = enemy_picks
        .iter()
        .find(|e| enemy_lanes.get(*e).map(String::as_str) == Some(position) && idx.margins.contains_key(&key(e)))
        .or_else(|| enemy_picks.iter().find(|e| idx.margins.get(&key(e)).is_some_and(|m| m.3)));
    let power_curve = match focus {
        Some(f) => {
            let (a, b, c, _) = idx.margins[&key(f)];
            Some(RankedPowerCurve {
                lv4: stage_verdict(a),
                lv10: stage_verdict(b),
                lv15: stage_verdict(c),
                focus_opponent: Some(f.clone()),
            })
        }
        None => {
            let matched: Vec<_> = enemy_picks.iter().filter_map(|e| idx.margins.get(&key(e)).copied()).collect();
            (!matched.is_empty())
                .then(|| curve(&matched, if enemy_picks.len() == 1 { Some(enemy_picks[0].clone()) } else { None }))
        }
    };
    let mut cands: Vec<(f64, &String, &String, &String)> =
        enemy_picks.iter().filter_map(|e| idx.flips.get(&key(e)).map(|(s, item, r)| (*s, e, item, r))).collect();
    cands.sort_by(|a, b| b.0.total_cmp(&a.0));
    let mut items: Vec<RankedCounterItem> = Vec::new();
    for (_, e, item, reason) in cands {
        if items.iter().any(|i| &i.item_name == item) {
            continue;
        }
        items.push(RankedCounterItem { item_name: item.clone(), against_hero: e.clone(), reason: reason.clone() });
        if items.len() >= 2 {
            break;
        }
    }
    let mut matchups = Vec::new();
    for e in enemy_picks {
        let Some(m) = idx.margins.get(&key(e)) else { continue };
        let flip = idx.flips.get(&key(e));
        matchups.push(RankedEnemyMatchup {
            opponent: e.clone(),
            lv4: stage_verdict(m.0),
            lv10: stage_verdict(m.1),
            lv15: stage_verdict(m.2),
            same_lane: enemy_lanes.get(e).map_or(m.3, |l| l == position),
            counter_item: flip.map(|f| RankedCounterItem {
                item_name: f.1.clone(),
                against_hero: e.clone(),
                reason: f.2.clone(),
            }),
            reasons: explain_duel(hero, e, (m.0, m.1, m.2)),
        });
    }
    let all: Vec<_> = enemy_picks.iter().filter_map(|e| idx.margins.get(&key(e)).copied()).collect();
    let team = (all.len() >= 2).then(|| curve(&all, None));
    (power_curve, items, matchups, team)
}

/// All `permutations(range(5), k)` in itertools order.
fn permutations(k: usize) -> Vec<Vec<usize>> {
    fn go(k: usize, cur: &mut Vec<usize>, out: &mut Vec<Vec<usize>>) {
        if cur.len() == k {
            out.push(cur.clone());
            return;
        }
        for l in 0..5 {
            if !cur.contains(&l) {
                cur.push(l);
                go(k, cur, out);
                cur.pop();
            }
        }
    }
    let mut out = Vec::new();
    go(k, &mut Vec::new(), &mut out);
    out
}

/// Marginal lane probabilities over distinct-lane assignments; `probs` is `[k][5]` float32.
pub fn lane_marginals(probs: &[[f32; 5]], locked: &IndexMap<usize, usize>) -> Vec<[f64; 5]> {
    let k = probs.len();
    if k == 0 {
        return vec![];
    }
    let mut assigns = permutations(k);
    let mut soft = Vec::new();
    let mut hard = Vec::new();
    for (&row, &lane) in locked {
        let wide = probs[row].iter().filter(|&&p| p >= 0.15f32).count() >= 2;
        if wide && f64::from(probs[row][lane]) >= 0.10 {
            soft.push((row, lane));
        } else {
            hard.push((row, lane));
        }
    }
    if !hard.is_empty() {
        assigns.retain(|a| hard.iter().all(|&(r, l)| a[r] == l));
    }
    let mut weights: Vec<f32> = assigns
        .iter()
        .map(|a| {
            let mut w = 1.0f32;
            for (r, &l) in a.iter().enumerate() {
                w *= probs[r][l].max(1e-4f32);
            }
            w
        })
        .collect();
    // The first factor multiplies 1.0 exactly, matching numpy's product that starts from the first element.
    for &(row, lane) in &soft {
        for (w, a) in weights.iter_mut().zip(&assigns) {
            *w = (f64::from(*w) * if a[row] == lane { 2.5 } else { 1.0 }) as f32;
        }
    }
    let total = crate::model::np_sum(&weights);
    for w in &mut weights {
        *w /= total;
    }
    let mut out = vec![[0.0f64; 5]; k];
    for (a, &w) in assigns.iter().zip(&weights) {
        for (r, &l) in a.iter().enumerate() {
            out[r][l] += f64::from(w);
        }
    }
    out
}
