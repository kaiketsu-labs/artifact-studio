# Build animations

The shared runtime animates ordinary HTML and inline SVG without slide scripts. Use a numbered `data-build` group for each advance. Keep exact final values in the markup so editor previews, exports, print and reduced-motion presentation remain readable.

```html
<div data-build="1" data-animate-duration="1200">
  <div style="width:70%;height:3cqw;background:#2864db"
       data-animate-grow="x"></div>
  <span data-count-to="9568" data-count-prefix="$">$9,568</span>
</div>
<p data-build="1" data-animate-delay="1200">Result after the bar</p>
<p data-build="2" data-reveal="blur">The next figure</p>
```

The bar and counter start together when build 1 is revealed. The result appears after 1,200 ms. The last paragraph is a blurred, noninteractive teaser until build 2. Choose timing that serves the explanation. On a dense slide, reveal meaningful groups in the order of the explanation. Animate one notable chart element or result when it helps direct attention, keeping the rest stable. Avoid decorative motion, excessive clicks and animation on every slide.

| Attribute | Behavior |
| --- | --- |
| `data-build="N"` | Positive numbered reveal stage; enclosing stages must also be revealed. |
| `data-auto-reveal` | Reveal a group automatically on slide entry, using its `data-animate-delay`. Does not add a click step. Enclosing numbered builds still gate the group. |
| `data-animate-grow="x"` | Reveals a bar from left to right using clipping, preserving its size and transforms. Works on HTML and SVG. |
| `data-animate-grow="x-reverse"` | Reveals a bar from its right edge. Use this for negative bars extending left of zero. |
| `data-count-to="9568"` | Animates a text-only element from zero to the numeric target. Put the exact final display text inside it. |
| `data-count-from="0"` | Optional starting number. |
| `data-count-decimals="0"` | Optional decimal places, 0–20; otherwise inferred from the target. |
| `data-count-prefix="$"` / `data-count-suffix="%"` | Optional text around intermediate numbers. |
| `data-animate-duration="1200"` | Nonnegative milliseconds, inherited from the nearest ancestor; default 800. |
| `data-animate-delay="1200"` | Nonnegative milliseconds from this build's activation, inherited from the nearest ancestor; default zero. An animation also waits for any remaining delay of enclosing build groups. An already visible parent adds no new wait. Delays are not added together. |
| `data-reveal="blur"` | Keeps an unrevealed build visibly blurred instead of invisible. |

## Review a specific build

In the editor, use the slider beneath a slide with numbered builds. **Home** shows Start, the arrow keys move one click, and **End** shows the last click. **Replay step** plays the selected transition. **Return to full slide** clears the step selection.

Comments include the chosen click alongside their original revision. Select the step chip on a comment to reopen it. For custom slides, click the preview to mark a point. Use a slide’s [interactive state hooks](INTERACTIVE-HTML.md) to expose its steps. Agents can pass `target.step` from `read_feedback` as `stage` to `capture_slide`, including zero for Start.

## Entry and playback

For a brief entry sequence, mark each card with `data-auto-reveal` and use absolute delays from entry. Keep later audience-controlled content in numbered builds:

```html
<section data-auto-reveal data-animate-delay="250">First headline card</section>
<section data-auto-reveal data-animate-delay="850">Second headline card</section>
<section data-auto-reveal data-animate-delay="1450">Third headline card</section>
<div data-animate-delay="300" data-animate-duration="1000">
  <div data-animate-grow="x" class="bar"></div>
  <span data-count-to="80">80</span>
</div>
<div data-build="1" class="logo-row">Logos</div>
```

Bars and counters outside numbered builds already animate on entry; they do not need `data-auto-reveal`. The flag hides an ordinary group until its delay. All three cards run independently of the first click, which still reveals the logo row. Repeated renders or clicks do not restart an entry sequence. Returning to the slide replays it. Automatic groups use the same reduced-motion, static preview, print and accessibility behavior as numbered builds.

Counters accept text-only spans, SVG `text` or `tspan` elements. Intermediate numbers use the document language, falling back to English. Completion restores the authored text exactly, including its minus sign, spacing or notation. Do not nest markup inside a counter.

Growth preserves authored transforms. If a bar already has a clip path, put `data-animate-grow="x"` on an unclipped inner wrapper; the runtime skips growth on an already clipped element. SVG growth uses its fill box. A horizontal or vertical SVG line has zero fill area on one axis, so clipping can hide the entire stroke. Use a filled rectangle or path with nonzero width and height for a growing bar. Avoid applying growth to an entire chart if only the bar should move.

Backward navigation resets later builds; returning to a slide replays its animations. Repeated rendering of the same build does not restart it. Reduced motion shows final values without delays. Editor/all-visible previews and print show every build with exact final values. Printing temporarily finishes animations, then resumes their prior presentation state.

Unrevealed or delayed builds are hidden from assistive technology and keyboard focus, including blurred teasers. Authored accessibility attributes and filters are restored when revealed. Private notes and feedback never form part of this animation markup.

Visually review the initial view, each reveal at its start, intermediate motion, delayed boundaries, counter/bar synchronization and the completed slide at presentation size. Use the stage/time captures described in [visual review](VISUAL-REVIEW.md), plus permitted live playback for entry, continuity and replay. Check the final chart against its sources. A correct target number alone does not verify the rendered chart.

## Reduced motion during a presentation

Studio follows the system’s reduced-motion preference. Timed reveals, bar growth and counters show their final values immediately. Numbered builds still advance on click.

When reduced motion is active, the presenter sees **Reduced motion**. Select it to play Studio animations for this talk. On slide entry this replays the entry animation. After a numbered build, the choice applies to upcoming animations. Select **Animations on** to return to the system setting. A separate audience window follows the override and keeps the control on the presenter’s screen.

To start a presentation with Studio animations enabled, add `motion=1` to its URL, for example `index.html?present=1&motion=1#overview`. The choice is scoped to the presentation and does not change the browser or OS preference.
