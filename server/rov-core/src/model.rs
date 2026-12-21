//! ONNX draft model and its post-processing (mirrors `OnnxDraftModel`, `run_model`,
//! `_masked_softmax_np` and `_sigmoid_np` in `src/shared/draft_mcts.py`). Float32 math follows numpy's order so results match.

use crate::draft_steps::MAX_HISTORY_LEN;
use crate::encoding::EncodedBatch;
use crate::npz::{NpyArray, load_npz};
use anyhow::{Context, Result, anyhow};
use indexmap::IndexMap;
use ort::session::Session;
use ort::value::Tensor;
use serde::Deserialize;
use std::path::Path;
use std::sync::Mutex;

/// Metadata stored as JSON inside `<model>.meta.npz`.
#[derive(Debug, Clone, Deserialize)]
pub struct ModelMetadata {
    pub hero_names: Vec<String>,
    pub hero_to_id: IndexMap<String, usize>,
    #[serde(default = "default_arch")]
    pub architecture: String,
    #[serde(default)]
    pub val_loss: f64,
}

fn default_arch() -> String {
    "RoVDraftGNNTransformer".into()
}

/// Graph tables shipped with the model: `[130][5]` lane probabilities, `[130][130]` synergy and counter.
#[derive(Debug, Clone)]
pub struct ModelTables {
    pub lane_probs: Vec<f32>,
    pub synergy: Vec<f32>,
    pub counter: Vec<f32>,
}

pub struct DraftModel {
    _env: ort::environment::Environment,
    session: Mutex<Session>,
    pub use_dual_global_ban: bool,
    pub meta: ModelMetadata,
    pub tables: ModelTables,
}

/// Policy probabilities and acting-team win probabilities, both `n * num_heroes`, row-major.
pub struct ModelOutput {
    pub probs: Vec<f32>,
    pub win: Vec<f32>,
}

impl DraftModel {
    /// Load `<stem>.onnx` and `<stem>.meta.npz`.
    pub fn load(onnx_path: &Path, num_threads: usize) -> Result<Self> {
        let npz = load_npz(&onnx_path.with_extension("meta.npz"))?;
        let meta_json = match npz.get("metadata_json") {
            Some(NpyArray::Str(v)) if !v.is_empty() => v[0].clone(),
            _ => return Err(anyhow!("meta.npz has no metadata_json")),
        };
        let meta: ModelMetadata = serde_json::from_str(&meta_json)?;
        let table = |k: &str| -> Result<Vec<f32>> {
            Ok(npz.get(k).with_context(|| format!("meta.npz has no {k}"))?.f32()?.1.to_vec())
        };
        let tables = ModelTables {
            lane_probs: table("lane_probs")?,
            synergy: table("synergy_mat")?,
            counter: table("counter_mat")?,
        };
        let env = ort::init().with_name("rov").build().map_err(|e| anyhow!("onnx runtime: {e}"))?;
        let opt_err = |e: ort::Error<_>| anyhow!("onnx session options: {e}");
        let builder = Session::builder(&env).map_err(|e| anyhow!("onnx session: {e}"))?;
        let builder = builder.with_intra_threads(num_threads.max(1)).map_err(opt_err)?;
        let mut builder = builder.with_inter_threads(1).map_err(opt_err)?;
        let session = builder.commit_from_file(onnx_path).map_err(|e| anyhow!("load {}: {e}", onnx_path.display()))?;
        let use_dual_global_ban = session.inputs().iter().any(|i| i.name() == "ally_gb_vec");
        Ok(Self { _env: env, session: Mutex::new(session), use_dual_global_ban, meta, tables })
    }

    pub fn num_heroes(&self) -> usize {
        self.meta.hero_names.len()
    }

    /// Raw `(policy_logits, q_win_logits)`.
    pub fn run_logits(&self, b: &EncodedBatch) -> Result<(Vec<f32>, Vec<f32>)> {
        let (n, h, t) = (b.n, b.num_heroes, MAX_HISTORY_LEN);
        let f = |v: &Vec<f32>, w: usize| Tensor::from_array(([n, w], v.clone()));
        let i = |v: &Vec<i64>, w: usize| Tensor::from_array(([n, w], v.clone()));
        let bl = |v: &Vec<bool>, w: usize| Tensor::from_array(([n, w], v.clone()));
        let mut inputs = ort::inputs![
            "ally_picks_vec" => f(&b.ally_picks, h)?,
            "enemy_picks_vec" => f(&b.enemy_picks, h)?,
            "ally_bans_vec" => f(&b.ally_bans, h)?,
            "enemy_bans_vec" => f(&b.enemy_bans, h)?,
            "unavailable_mask" => bl(&b.unavailable, h)?,
            "tok_heroes" => i(&b.tok_heroes, t)?,
            "tok_types" => i(&b.tok_types, t)?,
            "tok_steps" => i(&b.tok_steps, t)?,
            "tok_pad_mask" => bl(&b.tok_pad, t)?,
            "meta_ctx" => f(&b.meta, b.meta_dim)?,
            "action_type" => Tensor::from_array(([n], b.act_types.clone()))?,
            "phase" => Tensor::from_array(([n], b.phases.clone()))?,
        ];
        if self.use_dual_global_ban {
            let zeros = vec![0.0f32; n * h];
            inputs.push(("ally_gb_vec".into(), f(b.ally_gb.as_ref().unwrap_or(&zeros), h)?.into()));
            inputs.push(("enemy_gb_vec".into(), f(b.enemy_gb.as_ref().unwrap_or(&zeros), h)?.into()));
        }
        let mut session = self.session.lock().map_err(|_| anyhow!("model lock poisoned"))?;
        let out = session.run(inputs)?;
        let logits = out["policy_logits"].try_extract_tensor::<f32>()?.1.to_vec();
        let win = out["q_win_logits"].try_extract_tensor::<f32>()?.1.to_vec();
        Ok((logits, win))
    }

    /// One batched forward pass: masked softmax policy and sigmoid win probabilities.
    pub fn run(&self, b: &EncodedBatch) -> Result<ModelOutput> {
        let (logits, win) = self.run_logits(b)?;
        Ok(ModelOutput { probs: masked_softmax(&logits, &b.unavailable, b.num_heroes), win: sigmoid(&win) })
    }
}

/// numpy's float32 pairwise summation (`FLOAT_pairwise_sum`), used by `arr.sum(axis=-1)`.
pub fn pairwise_sum(a: &[f32]) -> f32 {
    let n = a.len();
    if n < 8 {
        let mut r = 0.0f32;
        for &x in a {
            r += x;
        }
        r
    } else if n <= 128 {
        let mut r = [0.0f32; 8];
        r.copy_from_slice(&a[..8]);
        let mut i = 8;
        while i < n - (n % 8) {
            for j in 0..8 {
                r[j] += a[i + j];
            }
            i += 8;
        }
        let mut res = ((r[0] + r[1]) + (r[2] + r[3])) + ((r[4] + r[5]) + (r[6] + r[7]));
        for &x in &a[i..] {
            res += x;
        }
        res
    } else {
        let mut n2 = n / 2;
        n2 -= n2 % 8;
        pairwise_sum(&a[..n2]) + pairwise_sum(&a[n2..])
    }
}

/// `np.sum(row)` for a float32 row: the reduction starts from 0 and adds the pairwise sum.
pub fn np_sum(a: &[f32]) -> f32 {
    0.0f32 + pairwise_sum(a)
}

pub fn masked_softmax(logits: &[f32], unavail: &[bool], h: usize) -> Vec<f32> {
    let mut out = vec![0.0f32; logits.len()];
    for (row, (lr, ur)) in logits.chunks(h).zip(unavail.chunks(h)).enumerate() {
        let masked: Vec<f32> = lr.iter().zip(ur).map(|(&l, &u)| if u { -1e9f32 } else { l }).collect();
        let max = masked.iter().copied().fold(f32::NEG_INFINITY, f32::max);
        let exp: Vec<f32> =
            masked.iter().zip(ur).map(|(&m, &u)| if u { 0.0 } else { (m - max).clamp(-80.0, 0.0).exp() }).collect();
        let sum = np_sum(&exp);
        let o = &mut out[row * h..(row + 1) * h];
        for (dst, &e) in o.iter_mut().zip(&exp) {
            *dst = if sum > 0.0 { e / sum.max(1e-12) } else { 0.0 };
        }
    }
    out
}

pub fn sigmoid(x: &[f32]) -> Vec<f32> {
    x.iter().map(|&v| 1.0f32 / (1.0f32 + (-v.clamp(-60.0, 60.0)).exp())).collect()
}
