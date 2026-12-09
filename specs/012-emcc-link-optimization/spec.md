# Feature Specification: Emscripten Link Optimization Level

**Feature Branch**: `dev/doti/emcc-link-optimization-level`
**Created**: 2026-12-05
**Status**: Implemented
**Input**: Bug fix: `WasmShellEmccLinkOptimizationLevel` and `WasmShellEmccLinkOptimization` had no effect on the emcc link step.

## Overview

When an application builds natively (AOT, static linking, or `WasmBuildNative`), the .NET SDK links `dotnet.native.wasm` with emcc. The bootstrapper exposes two properties to control the optimization level of that step:

- `WasmShellEmccLinkOptimizationLevel`: `None`, `Level1`, `Level2`, `Level3`, `Maximum`, or a raw emcc flag.
- `WasmShellEmccLinkOptimization`: `false` forces `-O0`.

The bootstrapper used to translate both into `WasmLinkOptimizationFlag`. The SDK's `_PrepareForBrowserWasmBuildNative` target later assigns `WasmLinkOptimizationFlag` from `EmccLinkOptimizationFlag` unconditionally, so the bootstrapper value was always discarded and every `Release` build linked with the SDK default of `-O2`. Separately, the `Level1` value was compared against the misspelled `Leve1`, and raw values were documented as passed through but were not.

This specification routes both properties through `EmccLinkOptimizationFlag`, which the SDK honors when it is already set.

## Functional Requirements

**FR-1**: `WasmShellEmccLinkOptimizationLevel` SHALL map `None`, `Level1`, `Level2`, `Level3` and `Maximum` to `-O0`, `-O1`, `-O2`, `-O3` and `-Oz` respectively.

**FR-2**: Any other non-empty value of `WasmShellEmccLinkOptimizationLevel` SHALL be passed to emcc unchanged.

**FR-3**: `WasmShellEmccLinkOptimization=false` SHALL produce `-O0`, taking precedence over `WasmShellEmccLinkOptimizationLevel`.

**FR-4**: The resulting flag SHALL be assigned to `EmccLinkOptimizationFlag`, so that the SDK uses it for the emcc link step.

**FR-5**: A project that sets `EmccLinkOptimizationFlag` itself SHALL keep its value.

**FR-6**: When neither bootstrapper property is set, the bootstrapper SHALL NOT set `EmccLinkOptimizationFlag`, leaving the SDK default in place.

## Non-Goals

- Changing the default link optimization level. Unset properties keep the SDK default (`-O2` in `Release`).
- Setting `WasmShellEmccLinkOptimization=false` automatically for `Debug` builds.
- Controlling the emcc compile optimization level (`EmccCompileOptimizationFlag`).

## Edge Cases

- Projects that set `WasmShellEmccLinkOptimizationLevel` were previously linked at `-O2` regardless of the value. After this change they get the level they asked for, which can change link time and binary size.
- The SDK also uses `WasmLinkOptimizationFlag`, derived from `EmccLinkOptimizationFlag`, when compiling AOT bitcode. The configured level therefore applies to that step as well, as the SDK intends.
- Applications that do not build natively never run the emcc link step, and the properties have no effect.
- Publishing again with another level produces a different `dotnet.<hash>.js`. For a WebWorker project, the host's publish removes the worker's files of the earlier publish so that only the current `dotnet.<hash>.js` is copied (see `specs/003-webworker-mode`, FR-8a).

## Validation

Publish a `net11.0` application that imports the bootstrapper targets with `WasmBuildNative=true` in `Release`, and check the SDK's `Linking with emcc with <flag>` message:

| Properties | Expected flag |
|---|---|
| none | `-O2` |
| `WasmShellEmccLinkOptimizationLevel=Maximum` | `-Oz` |
| `WasmShellEmccLinkOptimizationLevel=Level1` | `-O1` |
| `WasmShellEmccLinkOptimizationLevel=Level3` | `-O3` |
| `WasmShellEmccLinkOptimizationLevel=-Os` | `-Os` |
| `WasmShellEmccLinkOptimization=false` | `-O0` |
| `WasmShellEmccLinkOptimizationLevel=Maximum` and `EmccLinkOptimizationFlag=-O1` | `-O1` |
