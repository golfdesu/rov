//! Combat engine (port of the `combat_*` modules).

pub mod build;
pub mod data;
pub mod duel;
pub mod engine;
pub mod presets;
pub mod runes;
pub mod side;
pub mod sim;
pub mod sim_damage;
pub mod sim_effects;
pub mod skill_damage;
pub mod skill_mechanics;
pub mod terrain;

pub use build::Build;
pub use engine::CombatEngine;
