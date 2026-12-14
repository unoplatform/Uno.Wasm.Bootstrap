# Feature Specification: Fluent Loading Screen

**Status**: Implemented
**Input**: Specification for the loading screen (`.uno-loader`) driven by `LoaderView`, including app-provided loaders.

## Overview

The bootstrapper shows a themed splash screen while the .NET runtime and the app download and start. `LoaderView` (`ts/Uno/WebAssembly/LoaderView.ts`) turns bootstrapper events into a phase and a network state, exposed as the `data-phase` and `data-state` attributes that `uno-bootstrap.css` styles. Apps can replace the loader entirely (`data-uno-loader="custom"`); the bootstrapper then only publishes the state.

## Phases

| Phase | Meaning | Progress representation |
|-------|---------|-------------------------|
| `connect` | Waiting for the first download progress | Indeterminate |
| `download` | Resources are downloading | Determinate, 0-100 |
| `starting` | Download done, managed startup running | Indeterminate |
| `failed` | Runtime initialization or managed startup failed | Reload button shown |

## Network states

- `ok`: normal.
- `slow`: more than 15 seconds spent in `connect` or `download`.
- `retry`: the resource loader retried or stalled a download in the last 8 seconds, during `connect` or `download`.
- `offline`: `navigator.onLine` is `false`.
- `failed`: see phases.

## Requirements

### Layout

- The logo is centred in the viewport at all sizes, at most `min(90vw, 620px)` wide and `min(90vh, 300px)` tall: where Uno.Toolkit's `ExtendedSplashScreen` draws it, so the hand-off doesn't move it. The bar and text hang below the logo (gap `clamp(32px, 8vh, 96px)`) and don't move it on screens tall enough for everything.
- On screens too short to centre the logo above everything below it (landscape phones), all visible content stays on screen. With the default layout and with only a progress value, the logo stays centred and shrinks so the bar and value fit (room below: gap + 24 px, or gap + 48 px with a value). When text is shown (status text on, `retry`, `offline`, `failed`), the logo moves up, at most to 16 px from the top, and shrinks only as much as the text and Reload button need. Status text on keeps the same position in every phase, so it doesn't move between phases.
- With `loading-position="top"` on the loader (custom `index.html`), the bar is a full-width 4 px strip along the top edge of the window; the logo and text keep their places.
- The native `<progress>` element is the accessible representation: it has a value only during `download`, and no value (indeterminate) in every other phase.
- The progress label is configurable through `uno_loader_progress_format` (`none` by default, `percent` or `size`; MSBuild `WasmShellLoaderProgressFormat`). With the defaults the loader is just the logo and the bar.
- Phase labels and the slow hint are shown only when `uno_loader_status_text` is `true` (MSBuild `WasmShellLoaderStatusText`, default `false`), so a normal load has no text to translate. The `retry`, `offline` and `failed` states always show their label and hint.
- On screens tall enough for everything, showing or hiding text never moves the logo or the bar. With status text on, the status, meta and hint lines keep their height and the Reload button sits outside the layout. With it off, only the progress value takes space (8 px below the bar; none at all with format `none`); problem text and the Reload button overflow below it.
- In the `failed` state the bar and the progress value are removed and the failure text moves up to 24 px below the logo, with no line reserved for the hint. The Reload button sits the same 24 px below the text, so the group is evenly spaced. The logo still doesn't move.
- The status label and its icon use the secondary text color, the same as the progress value and the hint. The `warning` and `error` icons are Fluent System Icons Warning and Error Circle, 16 regular (outlined), each drawn from a single path in `currentColor`.
- The logo breathes (scales to 1.04 and back) unless `uno_loader_logo_animation` is `false` (MSBuild `WasmShellLoaderLogoAnimation`, default `true`); its entrance and exit stay.

### Colors

- All text and icons (status, value, hint, warning and error icons) are drawn in one color, like WinUI's `MonochromaticOverlayPresenter`: the app's foreground color for the theme (`--foreground-color`, `--dark-theme-foreground-color`), used as is.
- Without one, the color is derived from the loader background's WCAG relative luminance with CSS relative colors: on backgrounds lighter than 0.179 it keeps a 5.93:1 contrast, on darker ones 9.44:1, turning black or white near that point, so it is at least 4.5:1 on any background. The focus ring (15.7:1 / white) and the progress track (16% black / 22% white) follow the same switch, and the Reload label is black or white from the accent's luminance.
- With the default colors the derived values equal the default palette (#5D5D5D / #C5C5C5 text, #1A1A1A / #FFFFFF focus ring, white / black Reload label).
- Browsers without relative colors (`@supports (color: color(from red xyz-d65 x y z))` fails) use the default palette for each theme; an app foreground color still applies.

### First paint

- `uno-bootstrap.css` is inlined in `index.html` when no Content-Security-Policy is set. Other stylesheets load as `media="print"` and are enabled by the bootstrapper, so a slow stylesheet never delays the loader or the scripts.
- `data-status-text`, `data-progress-format` and `data-logo-animation` are written into `index.html` at build time.
- The project's `AppManifest.js` is parsed at build time and its colors (`lightThemeBackgroundColor`, `darkThemeBackgroundColor`, `splashScreenColor`, `accentColor`, `lightThemeAccentColor`, `darkThemeAccentColor`, `foregroundColor`, `lightThemeForegroundColor`, `darkThemeForegroundColor`) and logo (`splashScreenImage`, `splashScreenImageDark` as a `<picture>` source for `prefers-color-scheme: dark`, each replaced by its `splashScreenVectorImage` counterpart when set) are written into the loader markup, marked `data-manifest="baked"`, so the first paint is right. A `style` attribute already on the loader is merged with, not duplicated. Baking is only a first-paint optimization: the bootstrapper still applies the manifest at runtime, which stays the source of truth (it covers values the build can't read, such as non-literal strings, and the cases where the baked attributes are blocked by a Content-Security-Policy).
- Build and runtime use the same precedence: a key counts as set when its value is a non-empty string. Per-theme background colors take precedence over `splashScreenColor`, which sets both theme backgrounds unless it is `transparent`. `lightThemeForegroundColor` takes precedence over `foregroundColor`, like the accent colors. `splashScreenImageDark` applies without `splashScreenImage`, over index.html's own logo or the default one. `splashScreenVectorImage` and `splashScreenVectorImageDark` take precedence over the image of their theme.
- The build accepts hex colors, named colors and CSS color functions (`rgb()`, `oklch()`, `color-mix()`, `var()`...) without `;`, braces, quotes or angle brackets; it accepts `http(s)` and `data:image/` logos and package-relative paths. Anything else is left to the runtime.
- At runtime a dark logo is a `<picture>` `<source>` for `prefers-color-scheme: dark`, as in the baked markup, so the logo follows theme changes during the load.
- The custom loader attribute (`data-uno-loader="custom"`) and the `class` of the loader, its `.logo` and its `.bar` are recognized double-quoted, single-quoted or unquoted, matching the runtime's `getAttribute`. Current markup in any of these forms is not reported as `UNOWA0014`, and its logo is baked.

### Lifecycle

- A failure thrown during runtime initialization (including before the loader view exists), during `mainInit`, or by the promise returned from `runMain` moves the loader to `failed` and keeps it visible. A loader that was leaving, or that the bootstrapper had removed, is brought back, unless the app dismissed it with `Bootstrapper.dismissLoader()` (its first frame is showing).
- When the app removes the loader element itself (Uno Platform does on its first frame), the loader is put back before the next paint and fades out like any dismissal. A later failure then doesn't bring it back over the running app, when the loader was marked `uno-keep-loader` (managed by the app).
- Leaving the loader, or reaching `failed`, unregisters its network listeners, interval and `PerformanceObserver`. Leaving also stops the removal watcher, which observes only the loader's ancestors (no subtree), so building the app's tree doesn't run it.
- The `runMain` promise is not awaited, so the loader is still dismissed as before when `Main` stays running.
- The failed copy does not assume a network cause: "Could not load app" / "Reload the page to try again."

### App-provided loader

- A `.uno-loader` element with `data-uno-loader="custom"` is the app's: the build doesn't inline `uno-bootstrap.css` or bake the manifest, and the bootstrapper doesn't change its content or attributes beyond `data-phase`, `data-state` and the `--uno-loader-progress` custom property (0 to 1).
- `uno-loader-phase`, `uno-loader-state` and `uno-loader-progress` events (detail `phase`, `state`, `progress` 0-100) are dispatched on the loader and bubble, for built-in and custom loaders alike.
- Dismissing a custom loader adds `uno-leaving` and removes it once its transitions or animations end (capped at 2 s), or immediately without any.
- On failure a custom loader only gets `data-phase="failed"`; it isn't re-inserted and no UI is injected.
- The `uno-loader` class stays required: Uno Platform keeps the loader up through it (`uno-keep-loader`, `uno-persistent-loader`).

### Older index.html files

- Loader markup without the `.bar` element (the earlier template) keeps a progress bar at the bottom of the page, and the build reports `UNOWA0014` pointing to the current template or to `data-uno-loader="custom"`. It is a high-importance message, not a warning, so builds that treat warnings as errors keep working.
- An app `uno-bootstrap.css` written for the earlier loader, used with the current markup, never shows the Reload button outside the failed state: the template marks it `hidden`.

### Compatibility

- The page background and `color-scheme` only apply while the loader is in the page (`html:has(.uno-loader)`), so pages and renderers that style `html`/`body` themselves are unaffected once the app is up. The template has no page-wide `<meta name="color-scheme">`: it would keep applying after the loader is gone and turn the browser defaults (canvas, text, form controls, scrollbars) dark for existing apps.
- When a Content-Security-Policy sent by the server blocks the inlined stylesheet, the bootstrapper loads `uno-bootstrap.css` as a file (from the inline style's `data-href`). The manifest is applied from script either way, through `style.setProperty`, which the policy doesn't block, so the colors also survive a blocked baked `style` attribute on a linked stylesheet.
- An app `uno-bootstrap.css` with relative `url()` or `@import` references is linked instead of inlined, so those references keep resolving against the stylesheet.

## Non-goals

- Re-rendering the loader when the OS theme changes mid-load (the `<picture>` source and CSS follow it, the runtime fallback doesn't).
- Generating the manifest keys: that's `Uno.Resizetizer` (`BackgroundColor`, `DarkBackgroundColor` and `DarkFile` on `UnoSplashScreen`) and the Uno.Sdk (`UnoSplashScreenBackgroundColor`, `UnoSplashScreenDarkBackgroundColor`, `UnoSplashScreenDarkFile`; no default color on WebAssembly, so the loader follows the browser theme).

## Edge cases

- Progress never goes backwards while the estimated total grows.
- `failed` is terminal for the page lifetime.
- A first resource that hangs before any progress callback still reaches `slow`.
- `prefers-reduced-motion: reduce` removes the loader without the fade.

## Validation

Unit tests (`Given_LoaderMarkup`): relative URL detection in stylesheets, manifest parsing (Resizetizer output, quoted keys, single quotes, comments, garbage), baking colors (including foreground colors, `splashScreenColor` through both theme variables and CSS color functions) and logos (including a dark-only logo and `data:` images), precedence (empty values count as unset), rejected colors and script URLs, attribute encoding, merging into an existing `style` attribute, custom loaders left untouched (with any attribute quoting), legacy markup detection (with any attribute quoting, and without matching similar class names), logos baked with any attribute quoting.

`src/Uno.Wasm.Tests.Loader` drives the published RayTracer sample (which has an `AppManifest.js` with per-theme colors). It serves files only from inside the published root.

- Normal start: the stylesheet is inlined and the manifest baked (light background on the first paint); `download` with no text and nothing taking space below the bar; the logo centred in the viewport; with `loading-position="top"` the bar along the top edge of the window; readable text on a dark custom background in light mode and on a light one in dark mode, and an app foreground color winning; then `starting`, then removal. A dark-scheme page gets the dark background.
- Uno Platform hand-off (`keep` mode): the loader stays while marked `uno-keep-loader`; removing the element directly makes it fade out, then it's removed.
- Custom loader (`custom` mode): content and attributes untouched, phase events received, and the loader's own exit transition runs before removal.
- Slow start (`slow` mode, the native wasm held for 20 s): `slow` without a hint, then `offline` with its label and warning icon while the browser is offline (its text on screen on a 667×375 window), then back to `slow`.
- Failed start (`failwasm` mode): `failed` with its label (in the same color as the progress value) and the Reload button; the bar is removed, the failure text starts above where it was with the same space above it as below it (to the Reload button), and the logo doesn't move; on a 667×375 window the failure text and Reload button are on screen.

`retry` is not covered: it needs the resource loader's retry counters, which this repository does not provide yet.
