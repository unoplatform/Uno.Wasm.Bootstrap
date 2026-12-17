# Project script overrides

An application can replace a JavaScript resource from a referenced assembly by
embedding a file with the same deployed path under `WasmScripts`. The project
file wins even though its source path differs from the extracted assembly
resource.

Bootstrap passes only the replacement for that path to the SDK's static web
assets pipeline. The comparison uses the full deployed path, including the
package folder, so an asset with the same filename at another URL is not
replaced. Existing source-path deduplication remains in effect. The same rule
applies to project stylesheets under `WasmCSS`, which use the same override
mechanism.

This does not change library-versus-library precedence or the package layout.

## Validation

The fingerprint test project publishes with both a project and a referenced
assembly embedding `script-override.js`. Publish must succeed and the hashed
package must contain exactly one copy of the script, with the project content.
