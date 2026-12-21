"""Verify that permanent deletion also clears offline slide recovery copies."""

from pathlib import Path
from typing import Literal, cast

import pytest

from artifact_studio.authentication import Principal
from artifact_studio.library_trash import Removal, listing, move, purge
from artifact_studio.multiplayer_access import Scope, Sharing
from artifact_studio.offline_delivery import OfflineDelivery, OfflineReceiptInput
from artifact_studio.storage import Store
from tests.design_factory import TEMPLATE_ID, make_design


@pytest.mark.parametrize("version", [1, 2])
def test_purge_pending_edits_by_workspace_and_deck(tmp_path: Path, version: Literal[1, 2]) -> None:
    """Keep edits on sibling decks and the same deck ID in another workspace."""
    store = Store(tmp_path / "collection", tmp_path / "state/review.sqlite3")
    sharing = Sharing(tmp_path / "sharing", store, "owner@example.test")
    owner = sharing.human(Principal("owner", "owner@example.test"))
    other = sharing.create_workspace(owner, "Other")
    delivery = OfflineDelivery(sharing)
    deck = "2026-11-15-offline"
    for collection in (store, sharing.store(other)):
        make_design(collection.root / TEMPLATE_ID)

    def pending(workspace: str, deck_id: str) -> str:
        """Retain a recovery copy when a static slide edit fails validation."""
        collection = sharing.store(workspace)
        _ = collection.create(deck_id, "Fictional", "test-brand")
        slide = collection.view(deck_id).slides[0]
        scope = Scope(workspace, "artifact", deck_id)
        request = OfflineReceiptInput(
            slide_id=slide.id, content_hash=slide.content_hash, expected_hash=slide.expected_hash
        )
        snapshot = delivery.issue_snapshot(
            owner, scope, "fictional", [request], receipt_version=version
        )
        receipt = cast(dict[str, str], snapshot["receipts"])[slide.id]
        request_id = f"pending-{workspace}-{deck_id}"
        with pytest.raises(ValueError, match="interactive_html"):
            _ = delivery.edit(
                owner, scope, "fictional", receipt, request_id, "<button/>", base_html=slide.html
            )
        return sharing.request_id(owner, request_id)

    removed = pending("default", deck)
    retained = {pending("default", deck + "-other"), pending(other, deck)}
    with sharing.connect() as db:
        if version == 1:
            # Simulate a pending operation recorded before per-edit scope tracking.
            _ = db.execute("DELETE FROM offline_edit_scopes WHERE operation=?", (removed,))
        pending_count = db.execute(
            "SELECT COUNT(*) FROM offline_edits WHERE before_source!=''"
        ).fetchone()
        assert pending_count[0] == 3
    move(store, Removal(kind="presentation", id=deck))
    with store.connect() as db:
        expected = str(listing(db)["content_hash"])
    purge(store, expected, sharing, "default")
    with sharing.connect() as db:
        for table in ("offline_edits", "offline_edit_owners", "offline_edit_scopes"):
            assert {row[0] for row in db.execute(f"SELECT operation FROM {table}")} == retained
