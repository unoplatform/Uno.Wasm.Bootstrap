# Feature Specification: Optional Loader Markup

**Created**: 2026-12-11
**Status**: Implemented
**Input**: Bug fix: a custom `index.html` without the `.uno-loader` markup made the bootstrapper throw at startup.

## Overview

The default `index.html` template contains a loader inside `#uno-body`: a `.uno-loader` element holding a logo `<img>`, a `<progress>` bar and an alert `<span>`. The bootstrapper shows download progress in it, styles it from `UnoAppManifest`, and removes it once the app has started.

A custom `index.html` (`WasmShellIndexHtmlPath`, or a host page the app doesn't control) may leave all or part of this markup out. The bootstrapper treats every part as optional and starts the app without the loading UI the page doesn't have.

## Functional Requirements

**FR-1**: When the page has no `#uno-body` element, or no `.uno-loader` element inside it, the bootstrapper SHALL start the app without throwing, and SHALL NOT create the loader.

**FR-2**: When the loader has no `<progress>` element, the bootstrapper SHALL skip the progress updates and keep the other loader behaviors (the `loading` id, the `uno-persistent-loader` class, the styling from `UnoAppManifest`, and the removal once the app has started).

**FR-3**: When the loader has no `<img>` element, the logo SHALL be left alone (unchanged from earlier versions).

**FR-4**: A page with the complete loader markup SHALL behave as before.

## Non-Goals

- Creating the loader markup when the page leaves it out.
- Making `#uno-body` itself optional for the app: what the app does with the page once it runs is outside the bootstrapper. Uno Platform apps still add their own elements to `#uno-body`.

## Edge Cases

- `UnoAppManifest` is still loaded when the page has no loader; only the styling it would apply to the loader is skipped.
- The progress estimation runs only when there is a `<progress>` element to show it in, so without one its `debugLevel` logs (`specs/001-download-workaround`, FR-8) are not written either.

## Validation

`src/Uno.Wasm.Tests.LoaderMarkup` serves the published RayTracer sample with edited copies of its `index.html` and checks, with Puppeteer, that the app starts (fills `#results`) without a page error for:

- the page as published, with and without an `UnoAppManifest`;
- no `.uno-loader` element, with and without an `UnoAppManifest`;
- a loader without its `<progress>` element;
- no `#uno-body` element.
