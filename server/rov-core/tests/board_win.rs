//! `board_win_rate_pct`: Blue's win chance for the board as it stands. 50 on an empty board; after each
//! action it equals the value that action's hero had as a recommendation one step earlier.

use rov_core::draft_steps::DRAFT_STEPS;
use rov_core::predictor::types::{DraftPredictionResponse, DraftStateRequest};
use rov_core::predictor::{Paths, Predictor};

#[allow(dead_code)]
mod common;
use common::repo;

/// `(blue picks, red picks, blue bans, red bans)`.
type Board = [Vec<String>; 4];

fn request(board: &Board, side_red: bool, pick: bool, phase: u8, league: &str) -> DraftStateRequest {
    let [bp, rp, bb, rb] = board.clone();
    let (ally_picks, enemy_picks, ally_bans, enemy_bans) = if side_red { (rp, bp, rb, bb) } else { (bp, rp, bb, rb) };
    DraftStateRequest {
        mode: if pick { "pick" } else { "ban" }.to_string(),
        side: if side_red { "red" } else { "blue" }.to_string(),
        phase,
        ally_picks,
        enemy_picks,
        ally_bans,
        enemy_bans,
        league: league.to_string(),
        ..DraftStateRequest::default()
    }
}

fn top(resp: &DraftPredictionResponse) -> (String, f64) {
    let rec = resp.recommendations.first().expect("a recommendation");
    (rec.hero_name.clone(), rec.predicted_win_rate_pct)
}

#[test]
fn empty_board_starts_even_in_every_league() {
    let p = Predictor::load(&Paths::under(&repo()), 1).unwrap();
    for league in ["GLOBAL", "RPL"] {
        let resp = p.predict(&request(&Board::default(), false, false, 1, league)).unwrap();
        assert_eq!(resp.board_win_rate_pct, 50.0, "{league}");
    }
}

#[test]
fn each_action_moves_the_bar_to_the_value_it_was_recommended_at() {
    let p = Predictor::load(&Paths::under(&repo()), 1).unwrap();
    for league in ["GLOBAL", "RPL"] {
        let mut board = Board::default();
        let mut expected_blue = 50.0;
        for st in DRAFT_STEPS {
            let (side_red, pick) = (st.side == 1, st.action == 1);
            let resp = p.predict(&request(&board, side_red, pick, st.phase, league)).unwrap();
            // Blue values round once; a Red value is 100 minus a rounded number, so allow one 0.01 step.
            let tol = if st.idx > 0 && DRAFT_STEPS[st.idx - 1].side == 1 { 0.0100001 } else { 0.0 };
            assert!(
                (resp.board_win_rate_pct - expected_blue).abs() <= tol,
                "{league} step {}: board {} vs expected {expected_blue}",
                st.idx,
                resp.board_win_rate_pct
            );
            let (hero, acting_pct) = top(&resp);
            expected_blue = if side_red { 100.0 - acting_pct } else { acting_pct };
            board[st.list_slot()].push(hero);
        }
        // 5v5: the final value, the same one Blue's recommendation reports.
        let blue = p.predict(&request(&board, false, true, 2, league)).unwrap();
        assert_eq!(blue.board_win_rate_pct, top(&blue).1, "{league} final, Blue asks");
        assert!((blue.board_win_rate_pct - expected_blue).abs() <= 0.0100001, "{league} final vs Red Pick 5");
        let red = p.predict(&request(&board, true, true, 2, league)).unwrap();
        assert_eq!(red.board_win_rate_pct, blue.board_win_rate_pct, "{league} final, Red asks");
    }
}

#[test]
fn boards_without_bans_still_read_the_last_pick() {
    let p = Predictor::load(&Paths::under(&repo()), 1).unwrap();
    let first = p.predict(&request(&Board::default(), false, true, 1, "GLOBAL")).unwrap();
    let (hero, pct) = top(&first);
    let board: Board = [vec![hero], vec![], vec![], vec![]];
    let next = p.predict(&request(&board, true, true, 1, "GLOBAL")).unwrap();
    assert_eq!(next.board_win_rate_pct, pct);
}
