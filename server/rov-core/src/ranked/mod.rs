//! Ranked Assistant.

pub mod predict;
pub mod scorer;
pub mod tips;
pub mod types;

pub(super) fn clip(x: f64, lo: f64, hi: f64) -> f64 {
    x.max(lo).min(hi)
}

pub(super) fn b2f(b: bool) -> f64 {
    if b { 1.0 } else { 0.0 }
}
