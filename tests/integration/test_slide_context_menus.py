"""Slide menus stay contextual, usable on small screens and separate from native typing."""

import io
import os
import re
from pathlib import Path
from typing import Literal

import pytest
from PIL import Image
from playwright.sync_api import Browser, Locator, Page, expect

from artifact_studio.models import SlidePatch
from artifact_studio.storage import digest
from tests.integration.multiplayer_fixture import (
    WORKSPACE,
    routed_multiplayer_context,
    running_multiplayer_app,
)
from tests.integration.support import DECK_ID, PRIVATE_NOTE, RunningApp
from tests.integration.test_browser import open_editor, open_notes
from tests.test_multiplayer_server import accept, grant, human

pytestmark = [
    pytest.mark.browser,
    pytest.mark.skipif(
        os.environ.get("ARTIFACT_STUDIO_BROWSER_TESTS") != "1", reason="Opt-in browser journeys"
    ),
]


def open_background_menu(page: Page, background: Locator) -> Locator:
    """Right-click the actual empty corner of a canvas or slide rail."""
    bounds = background.bounding_box()
    assert bounds is not None
    page.mouse.click(
        bounds["x"] + bounds["width"] - 12,
        bounds["y"] + bounds["height"] - 12,
        button="right",
    )
    menu = page.get_by_role("menu", name="Slide workspace", exact=True)
    expect(menu).to_be_visible()
    return menu


def test_blank_slide_corner_opens_its_workspace_history(page: Page, live_app: RunningApp) -> None:
    """The slide article's empty area opens workspace actions instead of an object editor."""
    open_editor(page, live_app)
    slide = page.frame_locator("#preview").locator(".slide")
    menu = open_background_menu(page, slide)
    expect(page.get_by_role("menu", name="Object actions", exact=True)).not_to_be_visible()
    menu.get_by_role("menuitem", name="Version history", exact=True).click()
    history = page.get_by_role("dialog", name="Version history", exact=True)
    expect(history).to_be_visible()
    expect(history.locator(".version-subtitle")).to_have_text("CI workflow")
    expect(history.locator("iframe")).to_have_attribute(
        "src", re.compile(re.escape(f"/api/decks/{DECK_ID}/slides/cover/history/preview"))
    )
    page.get_by_role("button", name="Close version history", exact=True).click()
    assert live_app.store.comments(DECK_ID) == []
    assert live_app.store.read(DECK_ID).slides[0].notes == PRIVATE_NOTE


def test_blank_rail_menu_selects_all_and_creates_a_slide(page: Page, live_app: RunningApp) -> None:
    """Empty rail space exposes working selection and insertion commands."""
    open_editor(page, live_app)
    rail = page.locator("#slides")
    menu = open_background_menu(page, rail)
    menu.get_by_role("menuitem", name="Select all slides", exact=True).click()
    expect(rail.locator('[data-id][aria-pressed="true"]')).to_have_count(2)
    menu = open_background_menu(page, rail)
    menu.get_by_role("menuitem", name="New slide", exact=True).click()
    expect(rail.locator("[data-id]")).to_have_count(3)
    deck = live_app.store.read(DECK_ID)
    assert len(deck.slides) == 3
    assert deck.slides[0].notes == PRIVATE_NOTE
    assert live_app.store.comments(DECK_ID) == []


def test_thumbnail_comment_history_and_selection_target_the_clicked_slide(
    page: Page, live_app: RunningApp
) -> None:
    """Thumbnail commands use the right-clicked slide while preserving its unsent draft."""
    open_editor(page, live_app)
    thumbnail = page.locator('#slides [data-id="next"]')
    thumbnail.click(button="right")
    menu = page.get_by_role("menu", name="Slide options", exact=True)
    expect(menu).to_be_visible()
    menu.get_by_role("menuitem", name="New comment", exact=True).click()
    feedback = page.get_by_role("textbox", name="Your feedback", exact=True)
    expect(feedback).to_be_focused()
    feedback.fill("Private draft about the second slide")
    thumbnail.click(button="right")
    menu.get_by_role("menuitem", name="Version history", exact=True).click()
    history = page.get_by_role("dialog", name="Version history", exact=True)
    expect(history.locator(".version-subtitle")).to_have_text("Next steps")
    expect(history.locator("iframe")).to_have_attribute(
        "src", re.compile(re.escape(f"/api/decks/{DECK_ID}/slides/next/history/preview"))
    )
    page.get_by_role("button", name="Close version history", exact=True).click()
    expect(feedback).to_have_value("Private draft about the second slide")
    thumbnail.click(button="right")
    menu.get_by_role("menuitem", name="Organize", exact=True).click()
    menu.get_by_role("menuitem", name="Select all slides", exact=True).click()
    expect(page.locator('#slides [data-id][aria-pressed="true"]')).to_have_count(2)
    assert live_app.store.comments(DECK_ID) == []


@pytest.mark.parametrize("multiple", [False, True])
def test_sorter_comment_opens_clicked_slide_and_composer(
    page: Page, live_app: RunningApp, multiple: bool
) -> None:
    """Return to the requested slide, even with a closed panel and multiple slides selected."""
    open_editor(page, live_app)
    feedback = page.locator("#feedback-text")
    feedback.fill("Keep this draft on the first slide")
    page.get_by_role("button", name="Close chat", exact=True).click()
    page.locator("#sorter-view").click()
    thumbnail = page.locator('#slides [data-id="next"]')
    if multiple:
        page.locator('#slides [data-id="cover"]').click()
        thumbnail.click(modifiers=["Shift"])
        expect(page.locator('#slides [aria-pressed="true"][data-id]')).to_have_count(2)
    thumbnail.click(button="right")
    label = "New comment on slide 2" if multiple else "New comment"
    page.get_by_role("menuitem", name=label, exact=True).click(timeout=3000)
    expect(page.locator("#edit-view")).to_have_attribute("aria-pressed", "true")
    expect(page.locator("#chat-slide-number")).to_have_text("02")
    expect(feedback).to_be_focused()
    expect(feedback).to_have_value("")
    page.locator('#slides [data-id="cover"]').click()
    expect(feedback).to_have_value("Keep this draft on the first slide")


def test_thumbnail_menu_survives_scroll_in_the_chat_panel(page: Page, live_app: RunningApp) -> None:
    """A scroll elsewhere keeps the menu open while its thumbnail stays in place."""
    open_editor(page, live_app)
    thumbnail = page.locator('#slides [data-id="cover"]')
    thumbnail.click(button="right")
    menu = page.get_by_role("menu", name="Slide options", exact=True)
    expect(menu).to_be_visible()
    before = thumbnail.bounding_box()
    _ = page.locator("#feedback-list").evaluate(
        "element => element.dispatchEvent(new Event('scroll'))"
    )
    assert thumbnail.bounding_box() == before
    expect(menu).to_be_visible()
    page.keyboard.press("Escape")
    expect(menu).to_be_hidden()
    expect(thumbnail).to_be_focused()


@pytest.mark.parametrize("theme", ["light", "dark"])
def test_thumbnail_copies_the_invoked_slide_as_a_real_png(
    page: Page, live_app: RunningApp, artifacts: Path, theme: Literal["light", "dark"]
) -> None:
    """Read actual clipboard pixels after right-clicking a slide other than the active one."""
    before = live_app.store.read(DECK_ID)
    item = live_app.store.locate(before, "next")
    _ = live_app.store.revise(
        DECK_ID,
        item.id,
        digest(item.model_dump_json()),
        "clipboard-image-fixture",
        SlidePatch(
            html='<article class="slide" style="background:#315bea;color:white">'
            "<h1>Fictional launch plan</h1></article>"
        ),
    )
    expected = live_app.store.read(DECK_ID)
    page.context.grant_permissions(["clipboard-read", "clipboard-write"], origin=live_app.url)
    page.emulate_media(color_scheme=theme)
    open_editor(page, live_app)
    expect(page.locator("html")).to_have_attribute("data-theme", theme)
    feedback = page.get_by_role("textbox", name="Your feedback", exact=True)
    feedback.fill("Keep this unsent draft on the first slide.")
    page.locator('#slides [data-id="next"]').click(button="right")
    menu = page.get_by_role("menu", name="Slide options", exact=True)
    expect(menu).to_be_visible()
    _ = page.screenshot(path=str(artifacts / f"copy-slide-image-{theme}.png"))
    page.evaluate("""() => {
        const original = window.fetch;
        const gate = new Promise(resolve => {window.releaseSlideImage = resolve;});
        window.fetch = async (...args) => {
            const response = await original(...args);
            if (String(args[0]).endsWith('/image')) await gate;
            return response;
        };
    }""")
    menu.get_by_role("menuitem", name="Copy", exact=True).click()
    menu.get_by_role("menuitem", name="Copy as image", exact=True).click()
    page.locator('#slides [data-id="cover"]').click(button="right")
    menu.get_by_role("menuitem", name="Copy", exact=True).click()
    expect(menu.get_by_role("menuitem", name="Copy as image", exact=True)).to_be_disabled()
    page.evaluate("window.releaseSlideImage()")
    expect(page.locator("#toast")).to_have_text("Slide image copied.", timeout=30_000)
    expect(menu.get_by_role("menuitem", name="Copy as image", exact=True)).to_be_enabled()
    data = page.evaluate("""async () => {
        const items = await navigator.clipboard.read();
        const item = items.find(item => item.types.includes('image/png'));
        const image = await item.getType('image/png');
        return Array.from(new Uint8Array(await image.arrayBuffer()));
    }""")
    with Image.open(io.BytesIO(bytes(data))) as image:
        assert image.size == (1600, 900)
        assert image.convert("RGB").getpixel((1500, 800)) == (49, 91, 234)
    page.locator('#slides [data-id="cover"]').click()
    expect(feedback).to_have_value("Keep this unsent draft on the first slide.")
    page.locator('#slides [data-id="cover"]').click(button="right")
    menu.get_by_role("menuitem", name="Organize", exact=True).click()
    menu.get_by_role("menuitem", name="Select all slides", exact=True).click()
    page.locator('#slides [data-id="cover"]').click(button="right")
    menu.get_by_role("menuitem", name="Copy", exact=True).click()
    expect(menu.get_by_role("menuitem", name="Copy as image", exact=True)).to_be_disabled()
    assert live_app.store.read(DECK_ID) == expected
    assert live_app.store.comments(DECK_ID) == []


@pytest.mark.parametrize("width,height", [(800, 600), (1280, 800)])
def test_thumbnail_menu_fits_the_viewport_and_reaches_its_last_action(
    page: Page, live_app: RunningApp, artifacts: Path, width: int, height: int
) -> None:
    """Long menus stay inside the viewport and scroll to keyboard-focused commands."""
    page.set_viewport_size({"width": width, "height": height})
    open_editor(page, live_app)
    page.locator('#slides [data-id="cover"]').click(button="right")
    menu = page.get_by_role("menu", name="Slide options", exact=True)
    expect(menu).to_be_visible()
    bounds = menu.bounding_box()
    assert bounds is not None
    assert bounds["x"] >= 0 and bounds["x"] + bounds["width"] <= width
    assert bounds["y"] >= 0 and bounds["y"] + bounds["height"] <= height
    page.keyboard.press("End")
    last = menu.get_by_role("menuitem", name="Delete slide", exact=True)
    expect(last).to_be_focused()
    last_bounds = last.bounding_box()
    assert last_bounds is not None
    assert bounds["y"] <= last_bounds["y"]
    assert last_bounds["y"] + last_bounds["height"] <= bounds["y"] + bounds["height"]
    _ = page.screenshot(path=str(artifacts / "slide-menu-in-viewport.png"))
    page.keyboard.press("Escape")
    expect(page.locator('#slides [data-id="cover"]')).to_be_focused()


def test_slide_submenus_keep_keyboard_navigation_in_the_current_level(
    page: Page, live_app: RunningApp
) -> None:
    """Open children with Right, return with Left/Escape and reach the separate Delete action."""
    open_editor(page, live_app)
    thumbnail = page.locator('#slides [data-id="cover"]')
    thumbnail.focus()
    page.keyboard.press("Shift+F10")
    menu = page.get_by_role("menu", name="Slide options", exact=True)
    page.keyboard.press("ArrowDown")
    page.keyboard.press("ArrowDown")
    copy = menu.get_by_role("menuitem", name="Copy", exact=True)
    expect(copy).to_be_focused()
    page.keyboard.press("ArrowRight")
    expect(menu.get_by_role("menuitem", name="Copy as image", exact=True)).to_be_focused()
    page.keyboard.press("End")
    expect(menu.get_by_role("menuitem", name="Copy slide link", exact=True)).to_be_focused()
    page.keyboard.press("ArrowLeft")
    expect(copy).to_be_focused()
    expect(copy).to_have_attribute("aria-expanded", "false")
    page.keyboard.press("ArrowDown")
    page.keyboard.press("ArrowRight")
    expect(menu.get_by_role("menuitem", name="HTML", exact=True)).to_be_focused()
    page.keyboard.press("ArrowLeft")
    page.keyboard.press("ArrowDown")
    page.keyboard.press("ArrowRight")
    expect(menu.get_by_role("menuitem", name="Move down", exact=True)).to_be_focused()
    page.keyboard.press("Escape")
    expect(menu.get_by_role("menuitem", name="Organize", exact=True)).to_be_focused()
    page.keyboard.press("End")
    expect(menu.get_by_role("menuitem", name="Delete slide", exact=True)).to_be_focused()
    page.keyboard.press("Escape")
    expect(menu).not_to_be_visible()
    expect(thumbnail).to_be_focused()


def test_slide_submenu_hover_and_copy_link_close_every_panel(
    page: Page, live_app: RunningApp
) -> None:
    """Follow the actual pointer into a flyout and copy the invoked slide's link."""
    page.context.grant_permissions(["clipboard-read", "clipboard-write"], origin=live_app.url)
    open_editor(page, live_app)
    page.locator('#slides [data-id="next"]').click(button="right")
    menu = page.get_by_role("menu", name="Slide options", exact=True)
    copy = menu.get_by_role("menuitem", name="Copy", exact=True)
    copy.hover()
    child = menu.get_by_role("menu", name="Copy slide", exact=True)
    expect(child).to_be_visible()
    copy.click()
    expect(child).to_be_visible()
    child.get_by_role("menuitem", name="Copy slide link", exact=True).hover()
    expect(child).to_be_visible()
    child.get_by_role("menuitem", name="Copy slide link", exact=True).click()
    expect(page.locator("#toast")).to_have_text("Slide link copied.")
    assert page.evaluate("navigator.clipboard.readText()") == f"{live_app.url}/?deck={DECK_ID}#next"
    expect(menu).not_to_be_visible()
    expect(child).not_to_be_visible()
    page.locator('#slides [data-id="next"]').click(button="right")
    copy.hover()
    expect(child).to_be_visible()
    menu.get_by_role("menuitem", name="New slide", exact=True).hover()
    expect(child).not_to_be_visible()
    page.mouse.click(1100, 100)
    expect(menu).not_to_be_visible()
    expect(child).not_to_be_visible()


def test_organize_move_uses_the_invoked_slide_and_preserves_drafts(
    page: Page, live_app: RunningApp
) -> None:
    """A command in the flyout reaches the existing reorder controller with its original context."""
    open_editor(page, live_app)
    feedback = page.get_by_role("textbox", name="Your feedback", exact=True)
    feedback.fill("Keep the first slide's unsent draft.")
    page.locator('#slides [data-id="next"]').click(button="right")
    menu = page.get_by_role("menu", name="Slide options", exact=True)
    menu.get_by_role("menuitem", name="Organize", exact=True).click()
    menu.get_by_role("menuitem", name="Move to beginning", exact=True).click()
    expect(page.locator("#slides [data-id]").first).to_have_attribute("data-id", "next")
    assert live_app.store.read(DECK_ID).slides[0].id == "next"
    page.locator('#slides [data-id="cover"]').click()
    expect(feedback).to_have_value("Keep the first slide's unsent draft.")
    assert live_app.store.locate(live_app.store.read(DECK_ID), "cover").notes == PRIVATE_NOTE
    assert live_app.store.comments(DECK_ID) == []


@pytest.mark.parametrize("width,height", [(390, 720), (800, 400)])
def test_organize_submenu_fits_short_and_narrow_sorter_windows(
    page: Page, live_app: RunningApp, artifacts: Path, width: int, height: int
) -> None:
    """Expand inline when necessary and scroll focused submenu actions into the menu."""
    page.set_viewport_size({"width": width, "height": height})
    open_editor(page, live_app)
    page.get_by_role("button", name="Slide sorter", exact=True).click()
    thumbnail = page.locator('#slides [data-id="cover"]')
    bounds = thumbnail.bounding_box()
    assert bounds is not None
    page.mouse.click(
        bounds["x"] + bounds["width"] / 2, bounds["y"] + bounds["height"] / 2, button="right"
    )
    menu = page.get_by_role("menu", name="Slide options", exact=True)
    menu.get_by_role("menuitem", name="Organize", exact=True).click()
    child = menu.get_by_role("menu", name="Organize slides", exact=True)
    expect(child).to_be_visible()
    if width == 390:
        expect(child).to_have_class(re.compile(r"\bis-inline\b"))
    bounds = child.bounding_box()
    assert bounds is not None
    assert bounds["x"] >= 0 and bounds["x"] + bounds["width"] <= width
    page.keyboard.press("End")
    last = child.get_by_role("menuitem", name="Select all slides", exact=True)
    expect(last).to_be_focused()
    expect(last).to_be_in_viewport()
    _ = page.screenshot(path=str(artifacts / "organized-slide-submenu.png"))
    last.click()
    expect(page.locator('#slides [data-id][aria-pressed="true"]')).to_have_count(2)
    expect(menu).not_to_be_visible()
    expect(child).not_to_be_visible()


def test_user_text_fields_keep_native_context_menus(page: Page, live_app: RunningApp) -> None:
    """Feedback and speaker notes keep native menus and do not open workspace actions."""
    open_editor(page, live_app)
    open_notes(page)
    for field in [
        page.get_by_role("textbox", name="Your feedback", exact=True),
        page.get_by_role("textbox", name="Speaker notes", exact=True),
    ]:
        field.evaluate(
            "node => node.addEventListener('contextmenu', event => "
            "setTimeout(() => node.dataset.prevented=String(event.defaultPrevented)))"
        )
        field.click(button="right")
        expect(field).to_have_attribute("data-prevented", "false")
        expect(page.get_by_role("menu", name="Slide workspace", exact=True)).not_to_be_visible()
        expect(page.get_by_role("menu", name="Slide options", exact=True)).not_to_be_visible()
    assert live_app.store.comments(DECK_ID) == []
    assert live_app.store.read(DECK_ID).slides[0].notes == PRIVATE_NOTE


def test_object_menu_scrolls_in_a_short_window(page: Page, live_app: RunningApp) -> None:
    """Keep the last object action reachable in short landscape windows."""
    page.set_viewport_size({"width": 800, "height": 400})
    open_editor(page, live_app)
    page.frame_locator("#preview").get_by_role("heading", level=1).click(button="right")
    menu = page.get_by_role("menu", name="Object actions", exact=True)
    expect(menu).to_be_visible()
    bounds = menu.bounding_box()
    assert bounds is not None and bounds["y"] >= 0
    assert bounds["y"] + bounds["height"] <= 400
    page.keyboard.press("End")
    last = menu.get_by_role("menuitem", name="Clear selection", exact=True)
    expect(last).to_be_focused()
    expect(last).to_be_in_viewport()


def open_reference_pin(page: Page, slide_id: str, *, keyboard: bool = False) -> Locator:
    thumbnail = page.locator(f'#slides [data-id="{slide_id}"]')
    if keyboard:
        thumbnail.focus()
        page.keyboard.press("Shift+F10")
        command = page.get_by_role("menuitem", name="Design reference…", exact=True)
        # Traverse the real menu, including disabled and hidden items.
        for _ in range(20):
            if command.evaluate("item => item === document.activeElement"):
                break
            page.keyboard.press("ArrowDown")
        expect(command).to_be_focused()
        page.keyboard.press("Enter")
    else:
        thumbnail.click(button="right")
        page.get_by_role("menuitem", name="Design reference…", exact=True).click()
    return page.get_by_role("dialog", name="Design reference", exact=True)


def test_pin_update_replace_and_remove_slide_references(
    page: Page, live_app: RunningApp, artifacts: Path
) -> None:
    """Pin saved versions at either scope and keep the reference distinct from favorites."""
    open_editor(page, live_app)
    dialog = open_reference_pin(page, "next", keyboard=True)
    presentation = dialog.get_by_role("group", name="This presentation")
    project = dialog.get_by_role("group", name="This project")
    presentation.get_by_role("button", name="Pin presentation reference").click()
    expect(presentation.get_by_role("button", name="Remove presentation reference")).to_be_enabled()
    _ = page.screenshot(path=str(artifacts / "pinned-slide-reference.png"))
    page.keyboard.press("Escape")
    expect(page.locator('#slides [data-id="next"]')).to_be_focused()
    open_reference_pin(page, "next")
    desktop = page.viewport_size
    assert desktop
    page.set_viewport_size({"width": 390, "height": 844})
    expect(page.locator('#slides [data-id="next"]')).not_to_be_in_viewport()
    page.keyboard.press("Escape")
    expect(page.get_by_role("button", name="Menu", exact=True)).to_be_focused()
    page.set_viewport_size(desktop)
    open_reference_pin(page, "cover")
    project.get_by_role("button", name="Pin project reference").click()
    expect(project.get_by_role("button", name="Remove project reference")).to_be_enabled()
    presentation.get_by_role("button", name="Replace presentation reference").click()
    expect(presentation.get_by_role("button", name="Replace presentation reference")).to_have_count(
        0
    )
    page.keyboard.press("Escape")
    cover = live_app.store.read(DECK_ID).slides[0]
    live_app.store.revise(
        DECK_ID,
        cover.id,
        digest(cover.model_dump_json()),
        "reference-edit",
        SlidePatch(title="New plan"),
    )
    page.reload()
    open_reference_pin(page, "cover")
    expect(project).to_contain_text("earlier version")
    project.get_by_role("button", name="Update project reference").click()
    expect(project).to_contain_text("Pinned · New plan")
    presentation.get_by_role("button", name="Remove presentation reference").click()
    expect(presentation).to_contain_text("No slide pinned")
    project.get_by_role("button", name="Remove project reference").click()
    expect(project).to_contain_text("No slide pinned")
    page.keyboard.press("Escape")
    page.locator('#slides [data-id="cover"]').click(button="right")
    page.get_by_role("menuitem", name="Organize", exact=True).click()
    page.get_by_role("menuitem", name="Select all slides", exact=True).click()
    page.locator('#slides [data-id="cover"]').click(button="right")
    expect(page.get_by_role("menuitem", name="Design reference…", exact=True)).to_be_disabled()


def test_shared_reference_controls_follow_artifact_and_project_grants(
    browser: Browser, tmp_path: Path, artifacts: Path
) -> None:
    """An editor can pin for the shared deck; viewers and other project pins stay restricted."""
    with (
        running_multiplayer_app(tmp_path / "app", artifacts / "hosted.log", unified=True) as app,
        human(app, "owner") as owner,
        human(app, "alice") as alice,
        human(app, "bob") as bob,
    ):
        accept(alice, grant(owner, "alice", app.deck_id))
        accept(bob, grant(owner, "bob", app.deck_id, role="view"))
        with routed_multiplayer_context(browser, app, "alice") as context:
            page = context.new_page()
            page.set_viewport_size({"width": 390, "height": 844})
            page.add_init_script("document.documentElement.dataset.theme='dark';")
            page.emulate_media(color_scheme="dark")
            page.goto(f"{WORKSPACE}/?deck={app.deck_id}")
            page.get_by_role("button", name="Slide sorter", exact=True).click()
            dialog = open_reference_pin(page, "next")
            expect(dialog.get_by_role("group", name="This project")).to_have_count(0)
            save = dialog.get_by_role("button", name="Pin presentation reference")
            expect(save).to_be_in_viewport()
            save.click()
            expect(dialog.get_by_role("status")).to_have_text("Reference saved.")
            _ = page.screenshot(path=str(artifacts / "shared-reference-mobile.png"))
        with routed_multiplayer_context(browser, app, "bob") as context:
            page = context.new_page()
            page.goto(f"{WORKSPACE}/?deck={app.deck_id}")
            page.locator('#slides [data-id="next"]').click(button="right")
            expect(page.get_by_role("menu", name="Slide options", exact=True)).to_be_visible()
            expect(
                page.get_by_role("menuitem", name="Design reference…", exact=True)
            ).to_have_count(0)
