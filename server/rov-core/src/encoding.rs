//! Model input encoding (port of `ModelInput`, `sequence_events` and `encode_batch` in
//! `src/backend/search/draft_mcts.py`). The array layout must match training exactly.

use crate::draft_steps::{DRAFT_STEPS, MAX_HISTORY_LEN};

/// One draft position from the acting team's point of view (hero ids).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct ModelInput {
    pub ally_picks: Vec<i64>,
    pub enemy_picks: Vec<i64>,
    pub ally_bans: Vec<i64>,
    pub enemy_bans: Vec<i64>,
    pub global_bans: Vec<i64>,
    pub meta: Vec<f64>,
    pub act_type: i64,
    pub phase: i64,
    pub ally_global_bans: Vec<i64>,
    pub enemy_global_bans: Vec<i64>,
}

/// `(hero_id, token_type, step_idx)` in draft turn order, as in training.
pub fn sequence_events(inp: &ModelInput) -> Vec<(i64, i64, i64)> {
    let acting_side = if inp.meta.len() > 3 && inp.meta[3] >= 0.5 { 1 } else { 0 };
    let (b_picks, r_picks, b_bans, r_bans) = if acting_side == 0 {
        (&inp.ally_picks, &inp.enemy_picks, &inp.ally_bans, &inp.enemy_bans)
    } else {
        (&inp.enemy_picks, &inp.ally_picks, &inp.enemy_bans, &inp.ally_bans)
    };
    let (mut bp, mut rp, mut bb, mut rb) = (0usize, 0usize, 0usize, 0usize);
    let mut events = Vec::new();
    for st in DRAFT_STEPS {
        let mut h = None;
        if st.action == 0 {
            if st.side == 0 && bb < b_bans.len() {
                h = Some(b_bans[bb]);
                bb += 1;
            } else if st.side == 1 && rb < r_bans.len() {
                h = Some(r_bans[rb]);
                rb += 1;
            }
        } else if st.side == 0 && bp < b_picks.len() {
            h = Some(b_picks[bp]);
            bp += 1;
        } else if st.side == 1 && rp < r_picks.len() {
            h = Some(r_picks[rp]);
            rp += 1;
        }
        if let Some(h) = h.filter(|&h| h != -1) {
            let same = st.side == acting_side;
            let ttype = match (st.action == 1, same) {
                (true, true) => 1,
                (true, false) => 2,
                (false, true) => 3,
                (false, false) => 4,
            };
            events.push((h, ttype, st.idx as i64));
        }
    }
    let blue_is_ally = acting_side == 0;
    let overflow = [
        (&b_bans[bb..], if blue_is_ally { 3 } else { 4 }),
        (&r_bans[rb..], if blue_is_ally { 4 } else { 3 }),
        (&b_picks[bp..], if blue_is_ally { 1 } else { 2 }),
        (&r_picks[rp..], if blue_is_ally { 2 } else { 1 }),
    ];
    for (rest, ttype) in overflow {
        events.extend(rest.iter().filter(|&&h| h != -1).map(|&h| (h, ttype, 17)));
    }
    events
}

/// The model's input arrays, row-major, in `RoVDraftGNNTransformer.forward` order.
#[derive(Clone, Debug, PartialEq)]
pub struct EncodedBatch {
    pub n: usize,
    pub num_heroes: usize,
    pub meta_dim: usize,
    pub ally_picks: Vec<f32>,
    pub enemy_picks: Vec<f32>,
    pub ally_bans: Vec<f32>,
    pub enemy_bans: Vec<f32>,
    pub unavailable: Vec<bool>,
    pub tok_heroes: Vec<i64>,
    pub tok_types: Vec<i64>,
    pub tok_steps: Vec<i64>,
    pub tok_pad: Vec<bool>,
    pub meta: Vec<f32>,
    pub act_types: Vec<i64>,
    pub phases: Vec<i64>,
    /// Present only for a dual Global Ban model.
    pub ally_gb: Option<Vec<f32>>,
    pub enemy_gb: Option<Vec<f32>>,
}

impl EncodedBatch {
    pub fn row<'a, T>(&self, v: &'a [T], row: usize) -> &'a [T] {
        &v[row * self.num_heroes..(row + 1) * self.num_heroes]
    }
}

fn set(v: &mut [f32], base: usize, ids: &[i64], value: f32) {
    for &id in ids {
        v[base + to_index(id)] = value;
    }
}

/// numpy fancy indexing: negative ids count from the end (only `-1` occurs, for an empty slot).
fn to_index(id: i64) -> usize {
    usize::try_from(id).unwrap_or_else(|_| panic!("hero id {id} is negative"))
}

pub fn encode_batch(inputs: &[ModelInput], num_heroes: usize, dual_global_ban: bool) -> EncodedBatch {
    let n = inputs.len();
    let h = num_heroes;
    let meta_dim = inputs.first().map_or(11, |i| i.meta.len());
    let mut b = EncodedBatch {
        n,
        num_heroes: h,
        meta_dim,
        ally_picks: vec![0.0; n * h],
        enemy_picks: vec![0.0; n * h],
        ally_bans: vec![0.0; n * h],
        enemy_bans: vec![0.0; n * h],
        unavailable: vec![false; n * h],
        tok_heroes: vec![0; n * MAX_HISTORY_LEN],
        tok_types: vec![0; n * MAX_HISTORY_LEN],
        tok_steps: vec![0; n * MAX_HISTORY_LEN],
        tok_pad: vec![true; n * MAX_HISTORY_LEN],
        meta: vec![0.0; n * meta_dim],
        act_types: vec![0; n],
        phases: vec![0; n],
        ally_gb: dual_global_ban.then(|| vec![0.0; n * h]),
        enemy_gb: dual_global_ban.then(|| vec![0.0; n * h]),
    };
    for (row, inp) in inputs.iter().enumerate() {
        let base = row * h;
        set(&mut b.ally_picks, base, &inp.ally_picks, 1.0);
        set(&mut b.enemy_picks, base, &inp.enemy_picks, 1.0);
        set(&mut b.ally_bans, base, &inp.ally_bans, 1.0);
        set(&mut b.enemy_bans, base, &inp.enemy_bans, 1.0);
        let on_board: Vec<i64> = [&inp.ally_picks, &inp.enemy_picks, &inp.ally_bans, &inp.enemy_bans]
            .into_iter()
            .flatten()
            .copied()
            .collect();
        for &id in on_board.iter().chain(&inp.global_bans) {
            b.unavailable[base + to_index(id)] = true;
        }
        if let (Some(agb), Some(egb)) = (b.ally_gb.as_mut(), b.enemy_gb.as_mut()) {
            set(agb, base, &inp.ally_global_bans, 1.0);
            set(egb, base, &inp.enemy_global_bans, 1.0);
            set(agb, base, &on_board, 0.0);
            set(egb, base, &on_board, 0.0);
        }
        let events = sequence_events(inp);
        for (k, &(hero, ttype, step)) in events.iter().take(MAX_HISTORY_LEN).enumerate() {
            let i = row * MAX_HISTORY_LEN + k;
            b.tok_heroes[i] = hero;
            b.tok_types[i] = ttype;
            b.tok_steps[i] = step;
            b.tok_pad[i] = false;
        }
        for (j, &m) in inp.meta.iter().enumerate() {
            b.meta[row * meta_dim + j] = m as f32;
        }
        b.act_types[row] = inp.act_type;
        b.phases[row] = inp.phase;
    }
    b
}
