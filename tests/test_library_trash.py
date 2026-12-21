"""Owner-only library deletion, recovery and revision safeguards."""

from pathlib import Path

import pytest

from artifact_studio.artifacts import ArtifactStore
from artifact_studio.library_trash import Removal, listing, move, purge, restore
from artifact_studio.project_tree import ProjectTree
from artifact_studio.storage import ConflictError, Store
from tests.design_factory import TEMPLATE_ID, make_design
from tests.integration.multiplayer_fixture import running_multiplayer_app
from tests.test_multiplayer_server import human


def test_nested_trash_roundtrip_and_purge(tmp_path: Path) -> None:
    """Preserve unrelated projects, external sources and moved-out bundles."""
    store = Store(tmp_path / "collection", tmp_path / "review.sqlite3")
    make_design(store.root / TEMPLATE_ID)
    service = ArtifactStore(store)
    project = service.create_project("Research")
    other = service.create_project("Remaining")
    deck = store.create("2026-07-07-demo", "Demo", "test-brand", project_id=project.id)
    source = tmp_path / "demo.md"
    _ = source.write_text("Test")
    item = service.register_artifact(project.id, "Report", source, source.name)
    keep = service.register_artifact(project.id, "Other", source, source.name)
    _ = service.set_artifact_project(keep.id, other.id)
    tree = ProjectTree(store)
    folder = str(tree.create_folder("Parent", tree.view().content_hash)["id"])
    _ = tree.move_project(project.id, tree.view().content_hash, folder)
    remove = Removal(kind="folder", id=folder, expected_hash=tree.view().content_hash)
    move(store, remove)
    assert [i.id for i in service.list_projects()] == [other.id]
    assert [i.id for i in service.list_artifacts()] == [keep.id]
    assert not any(node.id == folder for node in tree.view().nodes)
    with pytest.raises(FileNotFoundError):
        _ = service.get_artifact(item.id)
    with pytest.raises(FileNotFoundError):
        _ = service.verified_revision_file(item.id, 1, source.name)
    with pytest.raises(FileNotFoundError):
        _ = store.read(deck.id)
    with store.connect() as db:
        batch = str(db.execute("SELECT batch FROM library_trash WHERE is_root=1").fetchone()[0])
        token = str(listing(db)["content_hash"])
    restore(store, batch)
    assert store.read(deck.id).title == "Demo"
    assert service.get_artifact(item.id).title == "Report"
    assert tree.view().content_hash == remove.expected_hash
    move(store, remove)
    with pytest.raises(ConflictError):
        purge(store, token, None, "default")
    with store.connect() as db:
        token = str(listing(db)["content_hash"])
    purge(store, token, None, "default")
    assert not (store.root / deck.id).exists()
    assert not (store.root / "projects" / project.id / "artifacts" / item.id).exists()
    assert source.read_text() == "Test"
    assert service.get_artifact(keep.id).title == "Other"
    original = service.get_artifact_revision(keep.id, 1)
    assert original.project_id == other.id and original.storage_project_id == project.id
    assert service.verified_revision_file(keep.id, 1, source.name) == b"Test"
    with store.connect() as db:
        assert not listing(db)["items"]
        assert not db.execute("SELECT 1 FROM revisions WHERE deck=?", (deck.id,)).fetchone()


def test_hosted_library_trash(tmp_path: Path) -> None:
    """Guests cannot list, trash, restore or purge a workspace owner's files."""
    with (
        running_multiplayer_app(tmp_path / "app", tmp_path / "server.log", unified=True) as app,
        human(app, "owner") as owner,
        human(app, "alice") as guest,
    ):
        url = "/api/hub/trash"
        assert guest.get(url).status_code in (403, 404)
        item = {"kind": "presentation", "id": app.deck_id}
        assert guest.post(url + "/move", json=item).status_code in (403, 404)
        _ = owner.post(url + "/move", json=item).raise_for_status()
        trash = owner.get(url).raise_for_status().json()
        batch = {"batch": trash["items"][0]["batch"]}
        assert guest.post(url + "/restore", json=batch).status_code in (403, 404)
        confirm = {"expected_hash": trash["content_hash"], "confirm": "empty-trash"}
        assert guest.post(url + "/empty", json=confirm).status_code in (403, 404)
        assert owner.post(url + "/empty", json={}).status_code in (400, 422)
        _ = owner.post(url + "/empty", json=confirm).raise_for_status()
        assert owner.get(url).json()["items"] == []


def test_recover_current_trash(tmp_path: Path) -> None:
    """A portable snapshot restores Trash items without surfacing them in the library."""
    from artifact_studio.workspace_recovery import WorkspaceRecovery
    from tests.test_workspace_recovery import populate, snapshot, workspace

    store = workspace(tmp_path / "original")
    _, project_id, item_id = populate(store, tmp_path)
    move(
        store,
        Removal(
            kind="project", id=project_id, expected_hash=ProjectTree(store).view().content_hash
        ),
    )
    source = snapshot(store, tmp_path / "source")
    destination = workspace(tmp_path / "restored")
    recovery = WorkspaceRecovery(destination)
    preview = recovery.preview(source)
    assert recovery.restore(source, preview.content_hash).restored
    registry = ArtifactStore(destination)
    assert not registry.list_artifacts()
    with destination.connect() as db:
        batch = str(db.execute("SELECT batch FROM library_trash WHERE is_root=1").fetchone()[0])
    restore(destination, batch)
    assert registry.get_artifact(item_id).project_id == project_id


def test_shared_attachment_hidden_restored_and_purged(tmp_path: Path) -> None:
    """Verify that Trash gates an active share and removes attachments and grants on purge."""
    import sqlite3
    from contextlib import closing

    from tests.test_multiplayer_server import accept, agent, grant

    root = tmp_path / "app"
    with (
        running_multiplayer_app(root, tmp_path / "server.log", unified=True) as app,
        human(app, "owner") as owner,
        human(app, "alice") as guest,
    ):
        accept(guest, grant(owner, "alice", app.artifact_id))
        _ = agent(guest, app.artifact_id)
        chat = f"/api/workspaces/default/artifacts/{app.artifact_id}/chat"
        response = (
            guest.post(
                chat,
                json={
                    "message": "Test",
                    "request_id": "fixture-trash-attachment",
                    "released": True,
                    "files": [{"name": "test.txt", "data_base64": "VGVzdA=="}],
                },
            )
            .raise_for_status()
            .json()
        )
        download = response["files"][0]["download_url"]
        assert guest.get(download).content == b"Test"
        url = "/api/hub/trash"
        item = {"kind": "artifact", "id": app.artifact_id}
        for recover in [True, False]:
            _ = owner.post(url + "/move", json=item).raise_for_status()
            assert guest.get(download).status_code == 404
            trash = owner.get(url).raise_for_status().json()
            if recover:
                _ = owner.post(
                    url + "/restore", json={"batch": trash["items"][0]["batch"]}
                ).raise_for_status()
                assert guest.get(download).content == b"Test"
            else:
                _ = owner.post(
                    url + "/empty",
                    json={"confirm": "empty-trash", "expected_hash": trash["content_hash"]},
                ).raise_for_status()
        assert guest.get(download).status_code == 404
        with closing(sqlite3.connect(root / "sharing" / "sharing.sqlite3")) as db:
            assert not db.execute(
                "SELECT 1 FROM grants WHERE resource=?", (app.artifact_id,)
            ).fetchone()
            assert not db.execute(
                "SELECT 1 FROM agents WHERE resource=?", (app.artifact_id,)
            ).fetchone()
            assert not db.execute(
                "SELECT 1 FROM chat_attachments WHERE message=?", (response["id"],)
            ).fetchone()


def test_failed_purge_preserves_the_original_on_path_collision(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A competing writer cannot cause the staged original to be recursively erased."""
    import sqlite3

    from artifact_studio import library_trash

    store = Store(tmp_path / "collection", tmp_path / "review.sqlite3")
    service = ArtifactStore(store)
    project = service.create_project("Example")
    source = tmp_path / "notes.md"
    _ = source.write_text("Original")
    item = service.register_artifact(project.id, "Notes", source, source.name)
    move(store, Removal(kind="artifact", id=item.id))
    with store.connect() as db:
        token = str(listing(db)["content_hash"])

    def collide(_db: sqlite3.Connection) -> None:
        occupied = Path(item.source_path)
        occupied.mkdir(parents=True)
        _ = (occupied / source.name).write_text("Concurrent")
        raise sqlite3.OperationalError("simulated write failure")

    monkeypatch.setattr(library_trash, "_purge_registry", collide)
    with pytest.raises(OSError):
        purge(store, token, None, "default")
    assert (Path(item.source_path) / source.name).read_text() == "Concurrent"
    staged = list(store.root.glob(".studio-removal-*/removed/files/notes.md"))
    assert len(staged) == 1 and staged[0].read_text() == "Original"
    with store.connect() as db:
        assert listing(db)["content_hash"] == token


def test_unlisted_batch_cannot_be_purged(tmp_path: Path) -> None:
    """Refuse an archive missing its visible restore handle."""
    store = Store(tmp_path / "collection", tmp_path / "review.sqlite3")
    registry = ArtifactStore(store)
    project = registry.create_project("Original")
    with store.connect() as db:
        token = str(listing(db)["content_hash"])
        _ = db.execute(
            "INSERT INTO library_trash VALUES ('project',?,?,'missing',0,'today',NULL)",
            (project.id, project.title),
        )
    with pytest.raises(ConflictError):
        purge(store, token, None, "default")
    assert (store.root / "projects" / project.id / "project.json").is_file()


def test_recreated_project_file_survives_rollback(tmp_path: Path) -> None:
    """A recreated file must never be replaced with a staged version."""
    from artifact_studio import library_trash

    brief = tmp_path / "README.md"
    _ = brief.write_text("Concurrent update")
    staged = tmp_path / "removed"
    _ = staged.write_text("Original")
    with pytest.raises(FileExistsError):
        library_trash._undo_move(staged, brief)  # pyright: ignore[reportPrivateUsage]
    assert brief.read_text() == "Concurrent update"
    assert staged.read_text() == "Original"


def test_trash_location_snapshot_and_nested_dependencies(tmp_path: Path) -> None:
    """Capture original names and enforce current ancestors in separate restore batches."""
    from artifact_studio.project_tree import TreeChange

    store = Store(tmp_path / "collection", tmp_path / "review.sqlite3")
    registry = ArtifactStore(store)
    project = registry.create_project("Research")
    source = tmp_path / "Moon.md"
    _ = source.write_text("# Moon")
    item = registry.register_artifact(project.id, "Moon", source, source.name)
    tree = ProjectTree(store)
    folder = str(tree.create_folder("Original", tree.view().content_hash)["id"])
    _ = tree.move_project(project.id, tree.view().content_hash, folder)
    move(store, Removal(kind="artifact", id=item.id))
    _ = tree.change(
        TreeChange(
            action="rename", id=folder, title="New name", expected_hash=tree.view().content_hash
        )
    )
    move(store, Removal(kind="project", id=project.id, expected_hash=tree.view().content_hash))
    move(store, Removal(kind="folder", id=folder, expected_hash=tree.view().content_hash))
    with store.connect() as db:
        batches = {
            str(row[0]): str(row[1]) for row in db.execute("SELECT item,batch FROM library_trash")
        }
        original = db.execute(
            "SELECT original_path FROM library_trash WHERE item=?", (item.id,)
        ).fetchone()
        assert original[0] == "Library / Original / Research"
    with pytest.raises(ConflictError, match="New name"):
        restore(store, batches[item.id])
    restore(store, batches[folder])
    with pytest.raises(ConflictError, match="Research"):
        restore(store, batches[item.id])
    restore(store, batches[project.id])
    restore(store, batches[item.id])
    assert registry.get_artifact(item.id).project_id == project.id
