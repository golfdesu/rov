//! The 18 tournament draft steps and step matching (port of `src/shared/draft_mcts.py`).

/// One draft step: `(step_idx, phase, action, side)`. Action 0 = ban, 1 = pick. Side 0 = blue, 1 = red.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DraftStep {
    pub idx: usize,
    pub phase: u8,
    pub action: u8,
    pub side: u8,
}

const fn s(idx: usize, phase: u8, action: u8, side: u8) -> DraftStep {
    DraftStep { idx, phase, action, side }
}

pub const DRAFT_STEPS: [DraftStep; 18] = [
    s(0, 1, 0, 0),  // Blue Ban 1
    s(1, 1, 0, 1),  // Red Ban 1
    s(2, 1, 0, 0),  // Blue Ban 2
    s(3, 1, 0, 1),  // Red Ban 2
    s(4, 1, 1, 0),  // Blue Pick 1
    s(5, 1, 1, 1),  // Red Pick 1
    s(6, 1, 1, 1),  // Red Pick 2
    s(7, 1, 1, 0),  // Blue Pick 2
    s(8, 1, 1, 0),  // Blue Pick 3
    s(9, 1, 1, 1),  // Red Pick 3
    s(10, 2, 0, 1), // Red Ban 3
    s(11, 2, 0, 0), // Blue Ban 3
    s(12, 2, 0, 1), // Red Ban 4
    s(13, 2, 0, 0), // Blue Ban 4
    s(14, 2, 1, 1), // Red Pick 4
    s(15, 2, 1, 0), // Blue Pick 4
    s(16, 2, 1, 0), // Blue Pick 5
    s(17, 2, 1, 1), // Red Pick 5
];

pub const MAX_HISTORY_LEN: usize = 17;

impl DraftStep {
    /// Which board list this step adds to, in `(blue picks, red picks, blue bans, red bans)` order.
    pub const fn list_slot(&self) -> usize {
        match (self.side, self.action) {
            (0, 1) => 0,
            (1, 1) => 1,
            (0, _) => 2,
            _ => 3,
        }
    }
}

/// Per step: the counts done before it, `(blue picks, red picks, blue bans, red bans)`.
fn step_counts() -> [(DraftStep, [usize; 4]); 18] {
    let mut done = [[0usize; 2]; 2]; // [side][action]
    let mut out = [(DRAFT_STEPS[0], [0; 4]); 18];
    for (i, st) in DRAFT_STEPS.iter().enumerate() {
        out[i] = (*st, [done[0][1], done[1][1], done[0][0], done[1][0]]);
        done[st.side as usize][st.action as usize] += 1;
    }
    out
}

/// Find the step index for a draft position, also when bans are missing or out of order.
pub fn find_matching_step(
    side: u8,
    action: u8,
    phase: u8,
    b_picks: usize,
    r_picks: usize,
    b_bans: usize,
    r_bans: usize,
) -> usize {
    let rows = step_counts();
    let wanted = [b_picks, r_picks, b_bans, r_bans];
    // Exact lookup: first step with this descriptor (Python's dict.setdefault keeps the first).
    if let Some((st, _)) =
        rows.iter().find(|(st, c)| st.phase == phase && st.action == action && st.side == side && *c == wanted)
    {
        return st.idx;
    }
    let mut cands: Vec<&(DraftStep, [usize; 4])> =
        rows.iter().filter(|(st, _)| st.phase == phase && st.action == action && st.side == side).collect();
    if cands.is_empty() {
        cands = rows.iter().filter(|(st, _)| st.action == action && st.side == side).collect();
    }
    if cands.is_empty() {
        return (b_picks + r_picks + b_bans + r_bans).min(17);
    }
    let dist = |(st, c): &(DraftStep, [usize; 4])| {
        let pick_diff = c[0].abs_diff(b_picks) + c[1].abs_diff(r_picks);
        let ban_diff = c[2].abs_diff(b_bans) + c[3].abs_diff(r_bans);
        if action == 1 { (pick_diff, ban_diff, st.idx) } else { (ban_diff, pick_diff, st.idx) }
    };
    cands.into_iter().min_by_key(|r| dist(r)).map(|(st, _)| st.idx).unwrap_or(0)
}

/// The step that put the last hero on a board with these counts; `None` for an empty board.
/// A board in tournament order gets its exact step. On other boards (bans left out, replaced slots) the
/// step whose before-counts are nearest wins, among the lists that hold a hero; ties go to the later step.
pub fn last_action(b_picks: usize, r_picks: usize, b_bans: usize, r_bans: usize) -> Option<DraftStep> {
    let counts = [b_picks, r_picks, b_bans, r_bans];
    step_counts()
        .into_iter()
        .filter(|(st, _)| counts[st.list_slot()] > 0)
        .min_by_key(|(st, c)| {
            let mut before = counts;
            before[st.list_slot()] -= 1;
            let pick_diff = c[0].abs_diff(before[0]) + c[1].abs_diff(before[1]);
            let ban_diff = c[2].abs_diff(before[2]) + c[3].abs_diff(before[3]);
            (pick_diff + ban_diff, pick_diff, std::cmp::Reverse(st.idx))
        })
        .map(|(st, _)| st)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_steps_round_trip() {
        for (st, c) in step_counts() {
            assert_eq!(find_matching_step(st.side, st.action, st.phase, c[0], c[1], c[2], c[3]), st.idx);
        }
    }

    #[test]
    fn partial_ban_pick_query_never_lands_on_a_ban_step() {
        // Blue Pick 1 with no bans entered (mirrors test_partial_ban_find_matching_step).
        assert_eq!(find_matching_step(0, 1, 1, 0, 0, 0, 0), 4);
    }

    #[test]
    fn last_action_replays_every_tournament_step() {
        assert_eq!(last_action(0, 0, 0, 0), None);
        for (st, c) in step_counts() {
            let mut after = c;
            after[st.list_slot()] += 1;
            assert_eq!(last_action(after[0], after[1], after[2], after[3]), Some(st));
        }
    }

    #[test]
    fn last_action_without_bans_follows_the_pick_order() {
        let idx = |b, r| last_action(b, r, 0, 0).map(|st| st.idx);
        assert_eq!(idx(1, 0), Some(4)); // Blue Pick 1
        assert_eq!(idx(1, 1), Some(5)); // Red Pick 1
        assert_eq!(idx(1, 2), Some(6)); // Red Pick 2
        assert_eq!(idx(2, 2), Some(7)); // Blue Pick 2
        assert_eq!(idx(5, 5), Some(17)); // Red Pick 5
    }
}
