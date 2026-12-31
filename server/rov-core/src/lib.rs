//! Draft prediction, combat and analytics core for minidraft.app (no HTTP or database code).

pub mod analytics;
pub mod catalog;
pub mod combat;
pub mod dates;
pub mod draft_room;
pub mod draft_steps;
pub mod encoding;
pub mod game_plan;
pub mod league;
pub mod matchup_reasons;
pub mod meta;
pub mod model;
pub mod npz;
pub mod predictor;
pub mod pro_pools;
pub mod pyfloat;
pub mod pyjson;
pub mod ranked;
pub mod seo;

/// Build a CSV reader over UTF-8 text, stripping a leading UTF-8 BOM if present.
pub fn csv_reader_without_bom(text: &str) -> csv::Reader<&[u8]> {
    csv::Reader::from_reader(text.trim_start_matches('\u{feff}').as_bytes())
}
