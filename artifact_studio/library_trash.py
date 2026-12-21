"""Owner-only, recoverable removal for the artifact library."""

import json
import shutil
import sqlite3
import tempfile
import uuid
from collections.abc import Callable
from contextlib import AbstractContextManager, ExitStack
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Request
from pydantic import Field

from .artifact_models import ArtifactManifest
from .artifacts import LEGACY_PROJECT, ArtifactStore
from .models import StrictModel
from .multiplayer_access import Sharing
from .project_tree import ProjectTree, TreeDocument
from .storage import SAFE_ID, ConflictError, Store, digest, replace_text


class Removal(StrictModel):
    """Choose one visible item or a complete branch of the project tree."""

    kind: Literal["artifact", "presentation", "folder", "project"]
    id: str = Field(pattern=r"^[a-z0-9][a-z0-9-]{0,99}$")
    expected_hash: str = Field(default="", pattern=r"^(?:[a-f0-9]{64})?$")


class Restore(StrictModel):
    """Restore the exact batch selected by the owner."""

    batch: str = Field(pattern=r"^[a-f0-9]{32}$")


class Empty(StrictModel):
    """Confirm only the items that appeared in the open Trash dialog."""

    expected_hash: str = Field(pattern=r"^[a-f0-9]{64}$")
    confirm: Literal["empty-trash"]


def listing(db: sqlite3.Connection) -> dict[str, object]:
    """Expose titles and opaque restore handles, without source or credential data."""
    batches: dict[str, list[dict[str, object]]] = {}
    for row in db.execute(
        "SELECT batch,kind,item,title,removed,is_root FROM library_trash "
        "ORDER BY removed DESC,batch,is_root DESC,kind,item"
    ):
        batches.setdefault(str(row["batch"]), []).append(dict(row))
    items: list[dict[str, object]] = []
    for group in batches.values():
        root, *children = group
        if root["is_root"] != 1 or any(entry["is_root"] != 0 for entry in children):
            raise ConflictError("Trash has an incomplete group. Check the workspace backup.")
        items.append({**root, "count": len(group), "children": children})
    return {"items": items, "content_hash": digest(json.dumps(items, sort_keys=True))}


def move(store: Store, body: Removal) -> None:
    """Hide a complete current subtree in one transaction, retaining its original placement."""
    registry = ArtifactStore(store)
    with store.connect() as db:
        _ = db.execute("BEGIN IMMEDIATE")
        if db.execute(
            "SELECT 1 FROM library_trash WHERE kind=? AND item=?", (body.kind, body.id)
        ).fetchone():
            return
        rows: list[tuple[str, str, str]] = []
        if body.kind in {"folder", "project"}:
            projects = {p.id: p.title for p in registry.list_projects()}
            tree = ProjectTree(store).view(list(projects))
            if tree.content_hash != body.expected_hash:
                raise ConflictError("The project tree changed. Reload the library and try again.")
            if not any(n.id == body.id and n.kind == body.kind for n in tree.nodes):
                raise FileNotFoundError("Project or folder not found.")
            branch = {body.id}
            while descendants := {n.id for n in tree.nodes if n.parent_id in branch} - branch:
                branch.update(descendants)
            if LEGACY_PROJECT in branch:
                raise ValueError("Move the built-in Presentations group out of this folder first.")
            for node in tree.nodes:
                if node.id in branch:
                    rows.append((node.kind, node.id, projects.get(node.id, node.title)))
            for row in db.execute(
                "SELECT id,project_id,json_extract(document,'$.title') FROM artifact_items "
                "WHERE id NOT IN (SELECT item FROM library_trash WHERE kind='artifact')"
            ):
                if row[1] in branch:
                    rows.append(("artifact", str(row[0]), str(row[2])))
            bindings = {
                r[0]: r[1]
                for r in db.execute("SELECT artifact_id,project_id FROM artifact_legacy_projects")
            }
            for deck in [*registry.presentation_summaries(), *store.list_decks(archived=True)]:
                if bindings.get(deck["id"]) in branch:
                    rows.append(("presentation", deck["id"], deck["title"]))
        else:
            if (store.root / body.id / "design.json").exists() or (
                store.root / body.id / "design-context.json"
            ).exists():
                raise ValueError("Manage design packs in Designs.")
            if body.kind == "presentation" and body.id == "projects":
                raise ValueError("Reserved collection directory.")
            # A normal get_artifact takes a write lock for external edits. Read only the
            # identity and title here so the whole operation can use the current lock.
            row = db.execute(
                "SELECT json_extract(document,'$.title') FROM artifact_items WHERE id=?", (body.id,)
            ).fetchone()
            if body.kind == "artifact":
                if not row:
                    raise FileNotFoundError("Artifact not found.")
                rows.append((body.kind, body.id, str(row[0])))
            else:
                if row:
                    raise FileNotFoundError("Presentation not found.")
                deck = store.read(body.id)
                rows.append((body.kind, body.id, deck.title))
        batch = uuid.uuid4().hex
        now = datetime.now(UTC).isoformat()
        _ = db.executemany(
            "INSERT INTO library_trash VALUES (?,?,?,?,?,?)",
            [
                (kind, item, title, batch, int(kind == body.kind and item == body.id), now)
                for kind, item, title in rows
            ],
        )
        _ = db.execute(
            "UPDATE review_sessions SET enabled=0,expires_at=0 WHERE deck IN "
            "(SELECT item FROM library_trash WHERE batch=? AND kind IN "
            "('presentation','artifact'))",
            (batch,),
        )


def restore(store: Store, batch: str) -> None:
    """Reject orphaned restores until the parent is visible again."""
    with store.connect() as db:
        _ = db.execute("BEGIN IMMEDIATE")
        parent = db.execute(
            "SELECT 1 FROM library_trash t JOIN library_trash p ON p.kind='project' "
            "AND p.batch<>t.batch AND p.item IN (SELECT project_id FROM artifact_items "
            "WHERE id=t.item UNION SELECT project_id FROM artifact_legacy_projects "
            "WHERE artifact_id=t.item) WHERE t.batch=?",
            (batch,),
        ).fetchone()
        if parent:
            raise ConflictError("Restore the parent project or folder first.")
        tree = ProjectTree(store).path
        if tree.is_symlink():
            raise ValueError("Project navigation cannot be a linked file.")
        if tree.exists():
            hidden = {
                r[0]: r[1]
                for r in db.execute(
                    "SELECT item,batch FROM library_trash WHERE kind IN ('folder','project')"
                )
            }
            for node in TreeDocument.model_validate_json(tree.read_text()).nodes:
                if (
                    hidden.get(node.id) == batch
                    and node.parent_id
                    and hidden.get(node.parent_id, batch) != batch
                ):
                    raise ConflictError("Restore the parent folder first.")
        if not db.execute("DELETE FROM library_trash WHERE batch=?", (batch,)).rowcount:
            raise ConflictError("This item has already left Trash. Reopen Trash to refresh.")


def trash_routes(
    access: Callable[[Request], AbstractContextManager[Store]],
    sharing: Sharing | None = None,
    workspace: Callable[[Request], str] = lambda _: "default",
) -> APIRouter:
    """Serve the same library actions through local and authenticated owner routes."""
    router = APIRouter(prefix="/api/hub/trash")

    @router.get("")
    def entries(request: Request) -> dict[str, object]:
        with access(request) as store, store.connect() as db:
            return listing(db)

    @router.post("/move")
    def remove(request: Request, body: Removal) -> dict[str, bool]:
        with access(request) as store:
            move(store, body)
        return {"ok": True}

    @router.post("/restore")
    def recover(request: Request, body: Restore) -> dict[str, bool]:
        with access(request) as store:
            restore(store, body.batch)
        return {"ok": True}

    @router.post("/empty")
    def empty(request: Request, body: Empty) -> dict[str, bool]:
        with access(request) as store:
            hub = sharing or getattr(request.state, "collaboration_sharing", None)
            purge(
                store,
                body.expected_hash,
                hub if isinstance(hub, Sharing) else None,
                workspace(request),
            )
        return {"ok": True}

    return router


def _purge_shared(db: sqlite3.Connection, workspace: str) -> None:
    """Discard only grants and conversations belonging to the selected workspace."""
    tables = {
        row[0] for row in db.execute("SELECT name FROM shared.sqlite_master WHERE type='table'")
    }
    for table in ("agents", "invitations", "grants"):
        _ = db.execute(
            f"DELETE FROM shared.{table} WHERE workspace=? AND "
            "((kind='artifact' AND resource IN trash_ids) OR "
            "(kind='project' AND resource IN trash_projects))",
            (workspace,),
        )
    if "conversations" in tables:
        for table in ("chat_mentions", "chat_delivery", "chat_attachments"):
            _ = db.execute(
                f"DELETE FROM shared.{table} WHERE message IN "
                "(SELECT id FROM shared.conversations WHERE workspace=? AND artifact IN trash_ids)",
                (workspace,),
            )
        _ = db.execute(
            "DELETE FROM shared.conversations WHERE workspace=? AND artifact IN trash_ids",
            (workspace,),
        )
        _ = db.execute(
            "UPDATE shared.chat_attachment_usage SET bytes=(SELECT "
            "COALESCE(SUM(length(a.content)),0) "
            "FROM shared.chat_attachments a JOIN shared.conversations c ON a.message=c.id "
            "WHERE c.workspace=?) WHERE workspace=?",
            (workspace, workspace),
        )
    for table in (
        "preview_tickets",
        "opened_revisions",
        "agent_shared_history",
        "agent_collaborator_requests",
        "structure_proposals",
        "multiplayer_hooks",
    ):
        if table in tables:
            _ = db.execute(
                f"DELETE FROM shared.{table} WHERE workspace=? AND artifact IN trash_ids",
                (workspace,),
            )
    if "project_github_sync" in tables:
        _ = db.execute(
            "DELETE FROM shared.project_github_sync WHERE workspace=? AND project IN "
            "trash_projects",
            (workspace,),
        )
    from .offline_delivery import purge_offline_edits

    purge_offline_edits(db, workspace)
    if "offline_receipt_sources" in tables:
        _ = db.execute(
            "DELETE FROM shared.offline_receipt_tokens WHERE source_id IN "
            "(SELECT id FROM shared.offline_receipt_sources WHERE workspace=? AND deck IN "
            "trash_ids)",
            (workspace,),
        )
        _ = db.execute(
            "DELETE FROM shared.offline_receipt_sources WHERE workspace=? AND deck IN trash_ids",
            (workspace,),
        )


def _purge_registry(db: sqlite3.Connection) -> None:
    """Erase retained revisions, feedback, and delivery state for the removed identities."""
    for prefix in ("", "artifact_"):
        column = "artifact_id" if prefix else "deck"
        _ = db.execute(
            f"DELETE FROM {prefix}delivery WHERE event_id IN "
            f"(SELECT id FROM {prefix}feedback WHERE {column} IN trash_ids)"
        )
    _ = db.execute(
        "DELETE FROM element_alternative_previews WHERE option_id IN "
        "(SELECT id FROM element_alternative_options WHERE set_id IN "
        "(SELECT id FROM element_alternative_sets WHERE deck IN trash_ids))"
    )
    for prefix in ("slide_design", "element_alternative"):
        _ = db.execute(
            f"DELETE FROM {prefix}_options WHERE set_id IN "
            f"(SELECT id FROM {prefix}_sets WHERE deck IN trash_ids)"
        )
    tables = {r[0] for r in db.execute("SELECT name FROM main.sqlite_master WHERE type='table'")}
    for column, targets in {
        "deck": (
            "archived_decks",
            "review_sessions",
            "delivery_reviews",
            "delivery_personal_reviews",
            "delivery_personal_receipts",
            "design_self_revisions",
            "design_self_review_starts",
            "approvals",
            "slide_views",
            "feedback",
            "operations",
            "creation_receipts",
            "powerpoint_sources",
            "workflow",
            "revisions",
            "presentation_sync_journal",
            "presentation_sync_files",
            "slide_actions",
            "slide_version_metadata",
            "slide_design_sets",
            "slide_design_decisions",
            "element_alternative_sets",
            "element_alternative_decisions",
            "slide_activity",
        ),
        "artifact_id": (
            "artifact_feedback",
            "artifact_version_metadata",
            "artifact_revisions",
            "artifact_operations",
            "artifact_legacy_projects",
        ),
        "artifact": ("favorites",),
        "target": ("review_pauses", "review_control_requests"),
        "deck_id": ("pinned_slides",),
        "id": ("artifact_items",),
    }.items():
        for table in targets:
            if table in tables:
                _ = db.execute(f"DELETE FROM main.{table} WHERE {column} IN trash_ids")
    if "artifact_context_receipts" in tables:
        _ = db.execute(
            "DELETE FROM artifact_context_receipts WHERE scope IN trash_ids OR scope IN "
            "trash_projects"
        )
    _ = db.execute("DELETE FROM artifact_projects WHERE id IN trash_projects")
    _ = db.execute("DELETE FROM library_trash")


def _sources(store: Store, db: sqlite3.Connection) -> list[tuple[Path, Path]]:
    """Remove only Studio-owned paths, preserving external files and moved-out bundles."""
    sources: list[tuple[Path, Path]] = []
    for kind, item in db.execute("SELECT kind,item FROM library_trash"):
        if not SAFE_ID.fullmatch(item) or item in {"projects", LEGACY_PROJECT}:
            raise ValueError("Invalid Trash destination.")
        if kind == "artifact":
            row = db.execute("SELECT document FROM artifact_items WHERE id=?", (item,)).fetchone()
            if row is None:
                raise ConflictError("The item has changed. Reopen Trash.")
            data = ArtifactManifest.model_validate_json(row[0])
            project = data.storage_project_id or data.project_id
            if not SAFE_ID.fullmatch(project) or data.id != item:
                raise ValueError("Invalid storage identity.")
            sources.extend(
                [
                    (store.root, Path("projects") / project / "artifacts" / item),
                    (store.root, Path(".state") / "artifact-feedback" / item),
                ]
            )
        elif kind == "presentation":
            folder = store.root / item
            if (folder / "design.json").exists() or (folder / "design-context.json").exists():
                raise ValueError("A design cannot be deleted with a presentation.")
            if (
                folder.is_symlink()
                or (folder / "index.html").is_symlink()
                or not (folder / "index.html").is_file()
                or Store.parse_deck((folder / "index.html").read_text()).id != item
            ):
                raise ConflictError("The presentation source changed. Check its folder first.")
            sources.extend(
                [(store.root, Path(item)), (store.database.parent, Path("feedback-files") / item)]
            )
        elif kind == "project":
            # A moved-out artifact may still be physically stored under this project.
            sources.extend(
                (store.root, Path("projects") / item / name)
                for name in ("README.md", "project.json")
            )
        if kind in {"artifact", "presentation"}:
            cache = store.database.parent / "artifact-previews"
            if cache.is_dir() and not cache.is_symlink():
                for cover in cache.glob(f"{item}-*.png"):
                    token = cover.stem.removeprefix(item + "-")
                    if len(token) == 64 and all(char in "0123456789abcdef" for char in token):
                        sources.append((cache, Path(cover.name)))
                sources.append((cache, Path(f"last-{item}.json")))
    for root, relative in sources:
        current = root
        for part in relative.parts:
            current = current / part
            if current.is_symlink():
                raise ValueError("Refusing to delete through a symbolic link.")
    return sources


def _undo_move(staged: Path, source: Path) -> None:
    """Preserve both copies if another writer recreated the source during rollback."""
    if source.is_symlink() or source.exists():
        raise FileExistsError("Recovery path occupied. The original is retained in staging.")
    staged.rename(source)
    staged.parent.rmdir()


def purge(store: Store, expected: str, sharing: Sharing | None, workspace: str) -> None:
    """Stage filesystem removals until the registry and any attached access DB commit."""
    _ = ArtifactStore(store)
    staged_sources: list[Path] = []
    with ExitStack() as rollback, store.connect() as db:
        if sharing:
            _ = db.execute("ATTACH DATABASE ? AS shared", (str(sharing.database),))
        _ = db.execute("BEGIN IMMEDIATE")
        if expected != listing(db)["content_hash"]:
            raise ConflictError("Trash changed. Check its contents before emptying it.")
        _ = db.execute(
            "CREATE TEMP VIEW trash_ids AS SELECT item FROM main.library_trash "
            "WHERE kind IN ('presentation','artifact')"
        )
        _ = db.execute(
            "CREATE TEMP VIEW trash_projects AS SELECT item FROM main.library_trash WHERE "
            "kind='project'"
        )
        sources = _sources(store, db)
        tree_path = ProjectTree(store).path
        if tree_path.is_symlink():
            raise ValueError("Project navigation cannot be a linked file.")
        if tree_path.is_file():
            original = tree_path.read_text()
            tree = TreeDocument.model_validate_json(original)
            hidden = {
                r[0]
                for r in db.execute(
                    "SELECT item FROM library_trash WHERE kind IN ('project','folder')"
                )
            }
            kept = [node for node in tree.nodes if node.id not in hidden]
            if len(kept) != len(tree.nodes):
                updated = TreeDocument(nodes=kept)
                rollback.callback(replace_text, tree_path, original)
                replace_text(tree_path, updated.model_dump_json(indent=2) + "\n")
        for root, relative in sources:
            source = root / relative
            if source.exists():
                staged = Path(tempfile.mkdtemp(prefix=".studio-removal-", dir=root))
                staged_sources.append(staged)
                moved = staged / "removed"
                try:
                    source.rename(moved)
                except OSError:
                    staged.rmdir()
                    raise
                rollback.callback(_undo_move, moved, source)
        if sharing:
            _purge_shared(db, workspace)
        _purge_registry(db)
        db.commit()
        _ = rollback.pop_all()
    for staged in staged_sources:
        shutil.rmtree(staged)
