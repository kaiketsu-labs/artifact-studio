"""Coordinate short-lived local slide work without sharing session identifiers."""

import sqlite3
import time
from typing import cast

from .deck_presence import AGENT_ACTIVITY_TTL, DeckViewer
from .storage import ConflictError, Store, digest

CLAIM_TTL = 600


def mark_saved(db: sqlite3.Connection, deck: str, slide: str, session: str) -> None:
    """Finish only the writing session's live claims, inside the revision transaction."""
    key = digest(session)
    _ = db.execute(
        "UPDATE slide_activity SET done=1, expires=0 WHERE deck=? AND slide=? "
        "AND session=? AND event>0 AND expires>?",
        (deck, slide, key, time.time()),
    )
    _ = db.execute(
        "DELETE FROM slide_activity WHERE deck=? AND slide=? AND session=? AND event=0",
        (deck, slide, key),
    )


def set_activity(
    store: Store,
    deck: str,
    slide: str,
    active: bool,
    session: str,
    name: str,
    *,
    event: int = 0,
) -> dict[str, object]:
    """Claim a released comment or mark a slide as being worked on without editing it."""
    if len(session) > 200 or not 1 <= len(name.strip()) <= 60:
        raise ValueError("Use a short agent name and a stable session ID.")
    key = digest(session)
    with store.editing(deck) as db:
        now = time.time()
        _ = db.execute("DELETE FROM slide_activity WHERE done=0 AND expires<=?", (now,))
        if event:
            if event < 1 or len(session.strip()) < 8:
                raise ValueError(
                    "Use a released event and a stable session ID of 8–200 characters."
                )
            row = db.execute(
                "SELECT slide FROM feedback WHERE id=? AND deck=? AND released=1 "
                "AND author='user' AND slide<>''",
                (event, deck),
            ).fetchone()
            if not row:
                raise ValueError("Choose a released slide comment in this presentation.")
            slide = cast(str, row[0])
            existing = db.execute(
                "SELECT session,done FROM slide_activity WHERE deck=? AND event=?", (deck, event)
            ).fetchone()
            if existing:
                if existing[1]:
                    return {"completed": True}
                if existing[0] != key:
                    raise ConflictError("Another session is working on this request.")
        if not active:
            _ = db.execute(
                "DELETE FROM slide_activity WHERE deck=? AND slide=? AND session=? AND done=0",
                (deck, slide, key),
            )
            return {"expires_in": 0}
        _ = store.locate(store.read(deck), slide)
        ttl = CLAIM_TTL if event else AGENT_ACTIVITY_TTL
        _ = db.execute(
            "INSERT INTO slide_activity(deck,slide,session,event,name,started,expires) "
            "VALUES (?,?,?,?,?,?,?) ON CONFLICT(deck,slide,session,event) DO UPDATE SET "
            "name=excluded.name,expires=excluded.expires",
            (deck, slide, key, event, name.strip(), now, now + ttl),
        )
        result: dict[str, object] = {"expires_in": ttl, "slide_id": slide}
        if event:
            result["event_id"] = event
        if db.execute(
            "SELECT 1 FROM slide_activity WHERE deck=? AND slide=? AND session<>? AND done=0",
            (deck, slide, key),
        ).fetchone():
            result["warning"] = "Another agent is working on this slide. Re-read before saving."
        return result


def activity_snapshot(store: Store, deck: str) -> list[DeckViewer]:
    """Read live markers and completed comment IDs without exposing claim keys."""
    with store.connect() as db:
        rows = db.execute(
            "SELECT slide, name, started, event, done FROM slide_activity a WHERE deck=? "
            "AND (done=1 OR expires>?) AND (event>0 OR NOT EXISTS "
            "(SELECT 1 FROM slide_activity b WHERE b.deck=a.deck AND b.slide=a.slide "
            "AND b.session=a.session AND b.event>0 AND b.expires>?)) ORDER BY started",
            (deck, time.time(), time.time()),
        ).fetchall()
    if not rows:
        return []
    slides = {slide.id for slide in store.read(deck).slides}
    return [
        DeckViewer(
            name=row["name"],
            slide_id=row["slide"],
            agent=True,
            started=row["started"],
            event_id=row["event"],
            done=bool(row["done"]),
        )
        for row in rows
        if row["slide"] in slides
    ]
