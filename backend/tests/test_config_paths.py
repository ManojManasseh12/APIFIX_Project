"""Runtime data paths share one DATA_DIR, with a one-time legacy migration."""

from app.core import config


def test_default_paths_live_under_one_data_dir():
    assert config.settings.chroma_dir.parent == config.DATA_DIR
    assert config.settings.runs_db.parent == config.DATA_DIR
    assert config.settings.upload_dir.parent == config.DATA_DIR
    assert config.settings.seed_kb_file.parent == config.DATA_DIR


def test_migration_moves_legacy_artifacts_once(monkeypatch, tmp_path):
    backend = tmp_path / "backend"
    data = tmp_path / "repo" / "data"
    legacy_uploads = backend / "uploads"
    legacy_uploads.mkdir(parents=True)
    (legacy_uploads / "a.txt").write_text("uploaded", encoding="utf-8")

    monkeypatch.setattr(config, "BACKEND_DIR", backend)
    monkeypatch.setattr(config, "DATA_DIR", data)

    config.migrate_legacy_data_paths()
    assert (data / "uploads" / "a.txt").read_text(encoding="utf-8") == "uploaded"
    assert not legacy_uploads.exists()

    # A second run must not clobber the already-migrated directory.
    (data / "uploads" / "b.txt").write_text("keep", encoding="utf-8")
    config.migrate_legacy_data_paths()
    assert (data / "uploads" / "b.txt").read_text(encoding="utf-8") == "keep"
