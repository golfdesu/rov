//! Encoding and model outputs on the golden boards.
//! Snapshot first recorded from the Python backend; `UPDATE_SNAPSHOTS=1` rewrites it (see `common/mod.rs`).

use rov_core::encoding::{ModelInput, encode_batch, sequence_events};
use rov_core::model::DraftModel;
use serde::Deserialize;
use serde_json::json;

mod common;
use common::{read_fixture, repo, updating, write_fixture};

#[derive(Deserialize)]
struct In {
    ally_picks: Vec<i64>,
    enemy_picks: Vec<i64>,
    ally_bans: Vec<i64>,
    enemy_bans: Vec<i64>,
    global_bans: Vec<i64>,
    meta: Vec<f64>,
    act_type: i64,
    phase: i64,
    ally_global_bans: Vec<i64>,
    enemy_global_bans: Vec<i64>,
}

#[derive(Deserialize)]
struct Record {
    input: In,
    dual_global_ban: bool,
    tok_heroes: Vec<i64>,
    tok_types: Vec<i64>,
    tok_steps: Vec<i64>,
    probs: Vec<f32>,
    win: Vec<f32>,
}

#[test]
fn golden_model_io_matches_snapshot() {
    let mut raw = read_fixture("model_io.json");
    let records: Vec<Record> = serde_json::from_value(raw.clone()).unwrap();
    let model = DraftModel::load(&repo().join("models/sota_draft_gnn_transformer.onnx"), 1).unwrap();
    let (mut max_p, mut max_w) = (0f32, 0f32);
    for (i, r) in records.iter().enumerate() {
        let x = &r.input;
        let inp = ModelInput {
            ally_picks: x.ally_picks.clone(),
            enemy_picks: x.enemy_picks.clone(),
            ally_bans: x.ally_bans.clone(),
            enemy_bans: x.enemy_bans.clone(),
            global_bans: x.global_bans.clone(),
            meta: x.meta.clone(),
            act_type: x.act_type,
            phase: x.phase,
            ally_global_bans: x.ally_global_bans.clone(),
            enemy_global_bans: x.enemy_global_bans.clone(),
        };
        assert!(sequence_events(&inp).len() <= 17 || r.tok_heroes.len() == 17);
        let b = encode_batch(std::slice::from_ref(&inp), model.num_heroes(), r.dual_global_ban);
        if !updating() {
            assert_eq!(b.tok_heroes, r.tok_heroes, "row {i} tok_heroes");
            assert_eq!(b.tok_types, r.tok_types, "row {i} tok_types");
            assert_eq!(b.tok_steps, r.tok_steps, "row {i} tok_steps");
        }
        let out = model.run(&b).unwrap();
        if updating() {
            let row = &mut raw[i];
            row["tok_heroes"] = json!(b.tok_heroes);
            row["tok_types"] = json!(b.tok_types);
            row["tok_steps"] = json!(b.tok_steps);
            row["probs"] = json!(out.probs);
            row["win"] = json!(out.win);
            continue;
        }
        for (a, e) in out.probs.iter().zip(&r.probs) {
            max_p = max_p.max((a - e).abs());
        }
        for (a, e) in out.win.iter().zip(&r.win) {
            max_w = max_w.max((a - e).abs());
        }
    }
    if updating() {
        write_fixture("model_io.json", &raw);
        return;
    }
    eprintln!("rows={} max |dprob|={max_p:e} max |dwin|={max_w:e}", records.len());
    assert!(max_p < 1e-5 && max_w < 1e-5, "probs {max_p:e} win {max_w:e}");
}
