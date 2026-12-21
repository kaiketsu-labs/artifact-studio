"""Review precise static build steps and retain feedback anchors."""

import os
from pathlib import Path
from typing import cast

import pytest
from playwright.sync_api import Page, expect

from tests.integration.support import DECK_ID, RunningApp
from tests.integration.test_browser import open_editor

pytestmark = [
    pytest.mark.browser,
    pytest.mark.skipif(
        os.environ.get("ARTIFACT_STUDIO_BROWSER_TESTS") != "1", reason="Opt-in browser journeys"
    ),
]


def test_review_step_and_feedback_reopen(page: Page, live_app: RunningApp, artifacts: Path) -> None:
    """Reopen the original click after an agent reads the saved feedback."""
    slide = live_app.call("get_slide", deck_id=DECK_ID, slide_id="cover")
    live_app.call(
        "revise_slide",
        deck_id=DECK_ID,
        slide_id="cover",
        expected_hash=slide["expected_hash"],
        request_id="fixture-build-review",
        patch={
            "html": '<article class="slide"><h1>Review together</h1>'
            '<p id="one" data-build="1">First</p><p id="two" data-build="2">Second</p></article>'
        },
    )
    open_editor(page, live_app)
    previous = page.get_by_role("button", name="Previous animation step")
    expect(previous).to_be_visible()
    previous.click()
    expect(page.locator("#step-review-label")).to_have_text("Click 1")
    expect(page.frame_locator("#preview").locator("#two")).to_have_class("unrevealed")
    composer = page.locator("#feedback-text")
    composer.fill("Move the label at this step")
    composer.press("Enter")
    thread = page.locator("#feedback-list")
    comment = thread.locator("article").filter(has_text="Move the label at this step")
    expect(comment.get_by_role("button", name="↖ Slide · Click 1")).to_be_visible()
    feedback = live_app.call("read_feedback", deck_id=DECK_ID)
    events = cast(list[dict[str, object]], feedback["events"])
    target = cast(dict[str, object], events[-1]["target"])
    assert target["step"] == 1
    page.get_by_role("button", name="Next animation step").click()
    expect(page.locator("#step-review-label")).to_have_text("Click 2")
    comment.get_by_role("button", name="↖ Slide · Click 1").click()
    expect(page.locator("#step-review-label")).to_have_text("Click 1")
    page.screenshot(path=str(artifacts / "step-review.png"))


def test_review_interactive_step(page: Page, live_app: RunningApp, artifacts: Path) -> None:
    """Seek a custom slide and send its actual selected step as feedback."""
    slide = live_app.call("get_slide", deck_id=DECK_ID, slide_id="cover")
    live_app.call(
        "revise_slide",
        deck_id=DECK_ID,
        slide_id="cover",
        expected_hash=slide["expected_hash"],
        request_id="fixture-interactive-review",
        patch={
            "interactive_html": (
                '<main data-steps="2"><h1 id="state">Start</h1></main>'
                "<script>window.artifactStudioSetState=s=>"
                'document.querySelector("#state").textContent="Step "+s.step;</script>'
            )
        },
    )
    open_editor(page, live_app)
    page.get_by_role("button", name="Previous animation step").click()
    custom = page.frame_locator(".animation-preview > iframe").frame_locator("iframe")
    expect(custom.locator("#state")).to_have_text("Step 1")
    page.get_by_role("button", name="Select a point for feedback").click(
        position={"x": 100, "y": 120}
    )
    expect(page.locator(".step-review-point")).to_be_visible()
    composer = page.locator("#feedback-text")
    composer.fill("Review the custom state")
    composer.press("Enter")
    feedback = live_app.call("read_feedback", deck_id=DECK_ID)
    events = cast(list[dict[str, object]], feedback["events"])
    target = cast(dict[str, object], events[-1]["target"])
    assert target["step"] == 1
    assert 0 < float(cast(float, target["x"])) < 1
    assert 0 < float(cast(float, target["y"])) < 1
    page.screenshot(path=str(artifacts / "interactive-step-review.png"))
    page.get_by_role("button", name="Return to full slide").click()
    expect(page.locator(".step-review-point")).to_have_count(0)
    page.locator("#feedback-list").get_by_role("button", name="↖ Slide · Click 1").click()
    expect(page.locator(".step-review-point")).to_be_visible()
    expect(custom.locator("#state")).to_have_text("Step 1")
    page.get_by_role("button", name="Replay step").click()
    expect(custom.locator("#state")).to_have_text("Step 1")


def test_presenter_and_audience_seek_the_same_click(page: Page, live_app: RunningApp) -> None:
    """Route commands from both windows through one authoritative interactive slide."""
    deck = live_app.store.read(DECK_ID)
    deck.slides[0].interactive_html = (
        '<main data-steps="2"><h1 id="step">0</h1></main>'
        '<script>window.artifactStudioSetState=s=>document.querySelector("#step").textContent='
        "String(s.step)</script>"
    )
    live_app.store.write(DECK_ID, deck)
    page.goto(f"{live_app.url}/decks/{DECK_ID}/index.html?present=1#cover")
    with page.expect_popup() as popup:
        page.get_by_role("button", name="Presenter view", exact=True).click()
    audience = popup.value
    private = page.frame_locator("#presenter-current iframe").frame_locator("iframe")
    public = audience.frame_locator("#stage iframe").frame_locator("iframe")
    expect(public.locator("#step")).to_have_text("0")
    expect(page.locator(".presenter-reveal-cue")).to_have_text("Reveal 1 of 2")
    page.locator("#presenter-next-button").click()
    expect(private.locator("#step")).to_have_text("1")
    expect(public.locator("#step")).to_have_text("1")
    expect(page.locator(".presenter-reveal-cue")).to_have_text("Reveal 2 of 2")
    public.locator("#step").click()
    expect(private.locator("#step")).to_have_text("2")
    expect(public.locator("#step")).to_have_text("2")
    expect(page.locator(".presenter-reveal-cue")).to_be_hidden()
    audience.keyboard.press("Backspace")
    expect(private.locator("#step")).to_have_text("1")
    expect(public.locator("#step")).to_have_text("1")
    audience.close()


def test_step_review_dark_keyboard_and_saved_draft(page: Page, live_app: RunningApp) -> None:
    """Restore a Start anchor and its unsent draft after a reload on a narrow device."""
    deck = live_app.store.read(DECK_ID)
    deck.slides[0].html = (
        '<article class="slide"><h1>Review together</h1>'
        '<p id="one" data-build="1">First</p><p id="two" data-build="2">Second</p></article>'
    )
    live_app.store.write(DECK_ID, deck)
    page.emulate_media(color_scheme="dark")
    page.set_viewport_size({"width": 390, "height": 844})
    open_editor(page, live_app)
    slider = page.get_by_role("slider", name="Animation step")
    slider.press("Home")
    expect(page.locator("#step-review-label")).to_have_text("Start")
    expect(page.frame_locator("#preview").locator("#one")).to_have_class("unrevealed")
    expect(page.locator("#target-label")).to_have_text("Slide · Start")
    page.get_by_role("button", name="Open chat", exact=True).click()
    page.locator("#feedback-text").fill("Revisit the opening")
    page.get_by_role("button", name="Close chat", exact=True).click()
    page.reload(wait_until="networkidle")
    expect(slider).to_have_value("0")
    expect(page.locator("#feedback-text")).to_have_value("Revisit the opening")
    slider.press("ArrowRight")
    expect(page.locator("#step-review-label")).to_have_text("Click 1")
    page.get_by_role("button", name="Replay step").click()
    expect(page.frame_locator("#preview").locator("#one")).not_to_have_class("unrevealed")
    page.get_by_role("button", name="Return to full slide").click()
    expect(page.locator("#target-label")).to_have_text("")
    expect(page.frame_locator("#preview").locator("#two")).not_to_have_class("unrevealed")
