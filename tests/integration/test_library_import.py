"""Owner imports using fictional documents and a local test workspace."""

import os
from pathlib import Path

import pytest
from playwright.sync_api import Browser, Page, expect

from artifact_studio.artifacts import ArtifactStore
from tests.integration.support import RunningApp

pytestmark = [
    pytest.mark.browser,
    pytest.mark.skipif(
        os.environ.get("ARTIFACT_STUDIO_BROWSER_TESTS") != "1", reason="Opt-in browser journeys"
    ),
]


def test_title_replacement_and_import_layout(
    live_app: RunningApp, page: Page, tmp_path: Path, artifacts: Path
) -> None:
    """Replace suggestions, keep custom titles and import both bundles and individual files."""
    registry = ArtifactStore(live_app.store)
    project = registry.create_project("Orbit")
    files = [tmp_path / f"{title}.md" for title in ("Moon", "Saturn", "Mars")]
    for source in files:
        _ = source.write_text(f"# {source.stem}")
    page.goto(f"{live_app.url}/?project={project.id}")
    launch = page.get_by_role("button", name="Import", exact=True)
    launch.click()
    dialog = page.get_by_role("dialog", name="Import artifact")
    picker = dialog.locator("#hub-import-files")
    title = dialog.get_by_label("Title", exact=True)
    picker.set_input_files(files[0])
    expect(title).to_have_value("Moon")
    picker.set_input_files(files[1])
    expect(title).to_have_value("Saturn")
    title.fill("Atlas")
    picker.set_input_files(files)
    expect(title).to_have_value("Atlas")
    layout = dialog.get_by_role("combobox", name="Import as", exact=True)
    expect(layout).to_have_value("bundle")
    dialog.get_by_role("combobox", name="Open first", exact=True).select_option("Saturn.md")
    dialog.get_by_role("button", name="Import 1 artifact").click()
    expect(page.locator(".hub-edit-heading h1")).to_have_text("Atlas")
    expect(page.locator("#hub-markdown h1")).to_have_text("Saturn")
    assert len(registry.list_artifacts(project.id)[0].files) == 3
    page.get_by_role("button", name="Back to library").click()
    page.set_viewport_size({"width": 390, "height": 844})
    launch.click()
    picker.set_input_files(files)
    layout.select_option("separate")
    expect(title).to_be_hidden()
    expect(dialog.locator("#hub-import-list strong")).to_have_text(["Moon", "Saturn", "Mars"])
    assert dialog.evaluate("node => node.scrollWidth <= node.clientWidth")
    _ = page.screenshot(path=artifacts / "import-separate.png")
    dialog.get_by_role("button", name="Import 3 artifacts").click()
    expect(page.get_by_text("Imported 3 artifacts.")).to_be_visible()
    items = registry.list_artifacts(project.id)
    assert sorted((item.title, len(item.files)) for item in items) == [
        ("Atlas", 3),
        ("Mars", 1),
        ("Moon", 1),
        ("Saturn", 1),
    ]


def test_separate_import_failure_leaves_only_unfinished_files(
    live_app: RunningApp, browser: Browser, tmp_path: Path
) -> None:
    """Keep earlier successes out of a retry when a later document is rejected."""
    registry = ArtifactStore(live_app.store)
    project = registry.create_project("Fictional moons")
    files = [tmp_path / name for name in ("Europa.md", "Broken.pptx", "Io.md")]
    for source in files:
        _ = source.write_text(f"# {source.stem}")
    page = browser.new_page()
    page.goto(f"{live_app.url}/?project={project.id}")
    page.get_by_role("button", name="Import", exact=True).click()
    dialog = page.get_by_role("dialog", name="Import artifact")
    dialog.locator("#hub-import-files").set_input_files(files)
    dialog.get_by_role("combobox", name="Import as").select_option("separate")
    dialog.get_by_role("button", name="Import 3 artifacts").click()
    expect(dialog.get_by_role("alert")).to_contain_text("Imported 1. Stopped at Broken.pptx.")
    expect(dialog.locator("#hub-import-list strong")).to_have_text(["Broken", "Io"])
    expect(dialog.get_by_role("button", name="Import 2 artifacts")).to_be_enabled()
    dialog.locator("#hub-import-files").set_input_files(files[-1])
    expect(dialog.get_by_label("Title", exact=True)).to_have_value("Io")
    dialog.get_by_role("button", name="Import artifact").click()
    expect(page.locator(".hub-edit-heading h1")).to_have_text("Io")
    assert sorted(item.title for item in registry.list_artifacts(project.id)) == ["Europa", "Io"]
    page.close()
