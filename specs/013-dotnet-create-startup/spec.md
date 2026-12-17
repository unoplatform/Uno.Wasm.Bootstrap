# Browser and worker startup with `dotnet.create()`

Both entry points use the named `dotnet` builder instead of the legacy factory. They pass values from Uno's `WasmShellMonoEnvironment` item through `withEnvironmentVariables`. Applications can still use the SDK's `WasmEnvironmentVariable` item on .NET 10 and later.

Browser startup uses the public builder methods to register config-loaded and download-progress callbacks when available. It supplies only the missing callbacks through `withModuleConfig` on older loaders. Config loading handles both dictionary and array boot resource groups when estimating progress, detecting debugger symbols, and finding runtime modules to preload. If a runtime module's first request fails, its retry URL is passed to the runtime import.

After `create()` resolves, both entry points publish `Module` and its assembly export accessor before loading Uno JavaScript dependencies or starting managed `Main`. The worker posts `uno-worker-ready` before running managed `Main`. Mono retains its existing runtime options, profiler hooks, debugger and legacy Hot Reload behavior. VFS assembly loading still prepares `/managed` in the early `preRun` hook.

Changing who owns Hot Reload, enabling CoreCLR-specific startup behavior, and changing static asset precedence are out of scope.

The threaded sample resolves its assembly exports when its script loads and schedules JavaScript calls one at a time through the managed main thread's task scheduler. JavaScript calls back through a `Task`-returning assembly export because threaded Mono disallows synchronous exports on the browser UI thread. The sample waits for each callback before continuing the workload.

## Validation

- Publish and run the [WebWorker fixture](../../src/Uno.Wasm.Tests.WebWorker.App) and a browser fixture on .NET 9, 10, and 11 Mono. Verify that `uno-worker-ready` precedes `dotnet-ready` and that managed code reads the Uno environment variables.
- Run the [resilient loading harness](../../src/Uno.Wasm.Tests.ResilientLoading/run-test.sh) against the published browser fixture. Verify that a runtime module that receives a 503 is fetched successfully under a retry URL and the app starts.
- Confirm that a Debug Mono browser app initializes the existing Hot Reload bridge and that an app with VFS assembly loading enabled reaches managed `Main`.
- Run the threaded interpreter sample in a cross-origin isolated browser on .NET 9, 10, and 11 Mono. Check that the background thread completes 10,000 iterations and that all six callbacks run on the managed main thread.
