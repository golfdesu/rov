"""Unit tests for the unified post-ingestion refresh pipeline and incremental lineup preservation."""

from __future__ import annotations

from scripts.extract_pro_lineups_2026 import merge_incremental_lineups
from scripts.refresh_draft_artifacts import build_plan


def test_refresh_plan_default_order_includes_pro_pools_excel_and_audits():
    steps = build_plan(python_exe="python")
    ids = [s.id for s in steps]
    assert ids == [
        "training_dataset",
        "draft_stats",
        "macro_knowledge",
        "pro_lineups",
        "pro_pools",
        "export_commercial",
        "copy_seo_csvs",
        "export_sample",
        "sync_metadata",
        "verify_metadata",
        "sync_skills",
        "audit_data",
        "pytest_data",
    ]
    # Training dataset must run before draft stats (which reads matches_training.json).
    assert ids.index("training_dataset") < ids.index("draft_stats")
    # Commercial Excel export must run before copying SEO CSVs and syncing metadata.
    assert ids.index("export_commercial") < ids.index("copy_seo_csvs") < ids.index("sync_metadata")
    # Incremental flag must be passed so previously verified lineups are never overwritten.
    pro_lineups_step = next(s for s in steps if s.id == "pro_lineups")
    assert "--incremental" in (pro_lineups_step.cmd or [])


def test_refresh_plan_optional_flags():
    steps = build_plan(
        scrape=True,
        skip_excel=True,
        skip_pro_pools=True,
        with_matchups=True,
        update_snapshots=True,
        python_exe="python",
    )
    ids = [s.id for s in steps]
    assert ids[0] == "scrape"
    assert "mechanical_matchups" in ids
    assert "pro_lineups" not in ids
    assert "pro_pools" not in ids
    assert "export_commercial" not in ids
    assert "copy_seo_csvs" not in ids
    assert "export_sample" not in ids
    assert ids[-2:] == ["update_snapshots", "regression_guard"]


def test_merge_incremental_lineups_preserves_existing_verified_entries():
    prev_doc = {
        "season": 2026,
        "source": "broadcast_draft_screenshots_2026",
        "games": {
            "S1#g1": {
                "tournament_id": "aic-2026",
                "blue_team": "ANK",
                "red_team": "TEN",
                "screenshot": "2026_aic/playoffs/g1.png",
                "blue_players": ["weit", "liting", "long", "guoguy", "tao-taiwanese-player"],
                "blue_verified": True,
                "red_players": ["sry", "pogpog", "fakeplayz", "erez", "difoxn"],
                "red_verified": True,
            }
        },
    }
    records = [
        {
            "gkey": "S1#g1",
            "tid": "aic-2026",
            "lkey": "aic-2026",
            "blue_team": "ANK",
            "red_team": "TEN",
            "shot_path": None,
            "rel_shot": "2026_aic/playoffs/g1.png",
        }
    ]
    out_doc, added, warnings = merge_incremental_lineups(prev_doc, records, {}, workers=1)
    assert added == 0
    assert warnings == []
    assert out_doc["verified_sides"] == 2
    assert out_doc["total_sides"] == 2
    assert out_doc["games"]["S1#g1"] == prev_doc["games"]["S1#g1"]
