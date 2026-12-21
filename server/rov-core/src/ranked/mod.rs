//! Ranked Assistant.

pub mod predict;
pub mod scorer;
pub mod tips;
pub mod types;

pub(super) fn clip(x: f64, lo: f64, hi: f64) -> f64 {
    x.max(lo).min(hi)
}
