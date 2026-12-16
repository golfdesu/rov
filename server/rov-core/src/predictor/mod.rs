//! Draft predictor (port of `RoVDraftPredictor` in `src/backend/predictor.py` and its mixins).
//!
//! Float32/float64 choices follow numpy's: arrays from the model stay float32, Python `float(...)`
//! comparisons are float64. Keep that when editing, or the golden parity test will drift.

mod forecast;
mod intel;
mod lanes;
pub use lanes::LaneSet;
mod predict;
pub mod tables;
pub mod types;

use crate::encoding::{EncodedBatch, ModelInput};
use crate::league::league_vector;
use crate::model::DraftModel;
use crate::pyfloat::py_round;
use anyhow::Result;
use indexmap::IndexMap;
use intel::IntelTables;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use tables::{CsvTable, HeroTables};
use types::HeroRecommendation;

/// One team's view of the board (canonical hero names).
#[derive(Clone, Debug)]
pub struct TeamDraft {
    pub side: &'static str,
    pub picks: Vec<String>,
    pub opp_picks: Vec<String>,
    pub bans: Vec<String>,
    pub opp_bans: Vec<String>,
}

/// One row of model output plus its board vectors (`ap`, `ep`, `unavail` are float32/bool rows).
#[derive(Clone, Debug)]
pub struct Row {
    pub probs: Vec<f32>,
    pub win: Vec<f32>,
    pub ap: Vec<f32>,
    pub ep: Vec<f32>,
    pub unavail: Vec<bool>,
}

impl Row {
    fn from_batch(b: &EncodedBatch, probs: &[f32], win: &[f32], row: usize) -> Self {
        let h = b.num_heroes;
        Row {
            probs: probs[row * h..(row + 1) * h].to_vec(),
            win: win[row * h..(row + 1) * h].to_vec(),
            ap: b.row(&b.ally_picks, row).to_vec(),
            ep: b.row(&b.enemy_picks, row).to_vec(),
            unavail: b.row(&b.unavailable, row).to_vec(),
        }
    }
}

pub struct Paths {
    pub onnx: PathBuf,
    pub heroes_csv: PathBuf,
    pub hero_stats_csv: PathBuf,
    pub matches_training: PathBuf,
    pub matches_archive: PathBuf,
}

impl Paths {
    /// Default layout under the repository (or `/app` in the container).
    pub fn under(base: &Path) -> Self {
        Paths {
            onnx: base.join("models/sota_draft_gnn_transformer.onnx"),
            heroes_csv: base.join("data/heroes_130_summary.csv"),
            hero_stats_csv: base.join("data/hero_draft_stats.csv"),
            matches_training: base.join("data/matches_training.json"),
            matches_archive: base.join("data/matches_draft_full.json"),
        }
    }
}

pub struct Predictor {
    pub model: DraftModel,
    pub hero_names: Vec<String>,
    pub hero_to_id: IndexMap<String, usize>,
    pub architecture: String,
    pub lane_probs: Vec<f32>,
    pub synergy: Vec<f32>,
    pub counter: Vec<f32>,
    pub tables: HeroTables,
    lookup: IndexMap<String, String>,
    intel: IntelTables,
}

impl Predictor {
    pub fn load(paths: &Paths, num_threads: usize) -> Result<Self> {
        let model = DraftModel::load(&paths.onnx, num_threads)?;
        let hero_names = model.meta.hero_names.clone();
        let mut hero_to_id = model.meta.hero_to_id.clone();
        tables::apply_hero_aliases(&mut hero_to_id);
        let lane_probs = model.tables.lane_probs.clone();
        let heroes = CsvTable::load(&paths.heroes_csv)?;
        let stats = CsvTable::load(&paths.hero_stats_csv)?;
        let tables = HeroTables::build(&hero_names, &lane_probs, &heroes, &stats)?;
        let lookup = tables::build_alias_lookup(&hero_to_id);
        let intel =
            intel::build_intel_tables(&paths.matches_training, &paths.matches_archive, &hero_to_id, hero_names.len())?;
        Ok(Predictor {
            architecture: model.meta.architecture.clone(),
            synergy: model.tables.synergy.clone(),
            counter: model.tables.counter.clone(),
            model,
            hero_names,
            hero_to_id,
            lane_probs,
            tables,
            lookup,
            intel,
        })
    }

    pub fn n(&self) -> usize {
        self.hero_names.len()
    }

    pub fn id(&self, hero: &str) -> usize {
        self.hero_to_id[hero]
    }

    pub fn resolve_heroes(&self, names: &[String]) -> Result<Vec<String>> {
        tables::resolve_heroes(&self.lookup, names)
    }

    pub fn lane_prob(&self, h: usize, lane: usize) -> f32 {
        self.lane_probs[h * 5 + lane]
    }

    /// Co-pick and directional counter edges between two heroes, without inference.
    pub fn draft_pair_edges(&self, hero: &str, other: &str) -> (f64, f64) {
        let (a, b, n) = (self.id(hero), self.id(other), self.n());
        let synergy = f64::from(self.synergy[a * n + b]);
        let counter = f64::from(self.counter[a * n + b] - self.counter[b * n + a]) / 2.0;
        (synergy, counter)
    }

    pub fn draft_primary_lane(&self, hero: &str) -> &str {
        &self.tables.lane_key[self.id(hero)]
    }

    fn ban_unlocked_scores(&self, bans: &[String], unavail: &[bool]) -> (Vec<f32>, HashMap<usize, Vec<String>>) {
        intel::sum_contributions(&self.intel.ban_to_pick, self.n(), &self.hero_to_id, bans, unavail, 1.5)
    }

    fn pick_to_ban_scores(&self, picks: &[String], unavail: &[bool]) -> (Vec<f32>, HashMap<usize, Vec<String>>) {
        intel::sum_contributions(&self.intel.pick_to_ban, self.n(), &self.hero_to_id, picks, unavail, 1.0)
    }

    /// One draft position from the acting team's point of view.
    #[allow(clippy::too_many_arguments)]
    pub fn model_input(
        &self,
        ally_picks: &[String],
        enemy_picks: &[String],
        ally_bans: &[String],
        enemy_bans: &[String],
        global_bans: &[String],
        is_pick: bool,
        is_red: bool,
        phase: u8,
        league: &str,
        step_idx: Option<usize>,
        ally_global_bans: Option<&[String]>,
        enemy_global_bans: Option<&[String]>,
    ) -> ModelInput {
        let step = step_idx.unwrap_or(ally_picks.len() + enemy_picks.len() + ally_bans.len() + enemy_bans.len());
        let model_step = step.min(17);
        let mut meta = vec![
            model_step as f64 / 17.0,
            if phase == 2 { 1.0 } else { 0.0 },
            if is_pick { 1.0 } else { 0.0 },
            if is_red { 1.0 } else { 0.0 },
            1.0,
            ally_picks.len() as f64 / 5.0,
            enemy_picks.len() as f64 / 5.0,
        ];
        meta.extend(league_vector(league));
        let ids = |v: &[String]| -> Vec<i64> { v.iter().map(|h| self.id(h) as i64).collect() };
        ModelInput {
            ally_picks: ids(ally_picks),
            enemy_picks: ids(enemy_picks),
            ally_bans: ids(ally_bans),
            enemy_bans: ids(enemy_bans),
            global_bans: ids(global_bans),
            meta,
            act_type: i64::from(is_pick),
            phase: i64::from(phase),
            ally_global_bans: ids(ally_global_bans.unwrap_or(global_bans)),
            enemy_global_bans: ids(enemy_global_bans.unwrap_or(global_bans)),
        }
    }

    /// Encode and run a batch; returns one [`Row`] per input.
    pub fn run_rows(&self, inputs: &[ModelInput]) -> Result<Vec<Row>> {
        let b = crate::encoding::encode_batch(inputs, self.n(), self.model.use_dual_global_ban);
        let out = self.model.run(&b)?;
        Ok((0..b.n).map(|r| Row::from_batch(&b, &out.probs, &out.win, r)).collect())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn build_rec(
        &self,
        rank: usize,
        h: usize,
        probs: &[f32],
        win: &[f32],
        ap: &[f32],
        ep: &[f32],
        triggered_by: Vec<String>,
        reason: Option<&str>,
    ) -> HeroRecommendation {
        let n = self.n();
        let dot = |row: &[f32], mat: &[f32]| -> f32 {
            let mut acc = 0.0f32;
            for (i, &x) in row.iter().enumerate() {
                acc += x * mat[h * n + i];
            }
            acc
        };
        let syn_edge = f64::from(dot(ap, &self.synergy)) * 100.0;
        let cnt_edge = f64::from(dot(ep, &self.counter)) * 100.0;
        HeroRecommendation {
            rank,
            hero_name: self.hero_names[h].clone(),
            probability_pct: py_round(f64::from(probs[h] * 100.0f32), 2),
            predicted_win_rate_pct: py_round(f64::from(win[h] * 100.0f32), 2),
            primary_lane: self.tables.main_lane[h].clone(),
            flex_lanes: self.tables.flex_lanes[h].clone(),
            primary_role: self.tables.primary_role[h].clone(),
            synergy_edge_pct: py_round(syn_edge, 2),
            counter_edge_pct: py_round(cnt_edge, 2),
            capabilities: self.tables.capabilities[h].clone(),
            triggered_by,
            trigger_reason: reason.map(str::to_string),
        }
    }

    /// Counter, then combo, then ban-unlock reasons for a pick recommendation.
    fn pick_triggers(
        &self,
        h: usize,
        ally_picks: &[String],
        enemy_picks: &[String],
        ban_triggers: &HashMap<usize, Vec<String>>,
    ) -> (Vec<String>, Option<&'static str>) {
        let n = self.n();
        let top = |heroes: &[String], mat: &[f32]| -> Vec<String> {
            let mut edges: Vec<(String, f64)> = heroes
                .iter()
                .filter_map(|e| self.hero_to_id.get(e).map(|&id| (e.clone(), f64::from(mat[h * n + id]))))
                .collect();
            edges.sort_by(|a, b| b.1.total_cmp(&a.1));
            if edges.first().is_some_and(|e| e.1 >= 0.02) {
                edges.into_iter().filter(|e| e.1 >= 0.02).take(2).map(|e| e.0).collect()
            } else {
                vec![]
            }
        };
        if !enemy_picks.is_empty() {
            let t = top(enemy_picks, &self.counter);
            if !t.is_empty() {
                return (t, Some("counter"));
            }
        }
        if !ally_picks.is_empty() {
            let t = top(ally_picks, &self.synergy);
            if !t.is_empty() {
                return (t, Some("combo"));
            }
        }
        match ban_triggers.get(&h) {
            Some(t) if !t.is_empty() => (t.clone(), Some("ban_unlock")),
            _ => (vec![], None),
        }
    }
}

/// `list(dict.fromkeys(v))`.
pub(crate) fn unique(v: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for x in v {
        if !out.contains(&x) {
            out.push(x);
        }
    }
    out
}
