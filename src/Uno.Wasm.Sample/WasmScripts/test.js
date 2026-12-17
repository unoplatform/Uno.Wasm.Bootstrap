define(() => {
    var txt = document.createTextNode("'test' dependency loaded successfully. Open F12 console to see output.");
    var parent = document.getElementById('uno-body');
    parent.append(txt);
});

// Needs to be initialized early
async function initializeExports() {
    if (Module.getAssemblyExports !== undefined) {
        try {
            globalThis.samplesNetExports = await Module.getAssemblyExports("Uno.Wasm.SampleNet7");
        }
        catch (e) {
            console.error(e);
        }
    }
}

initializeExports();

function isIDBFSDefined() {
    return typeof IDBFS !== 'undefined';
}

function isRequireAvailable() {
    return typeof require.config !== 'undefined';
}

function testCallback() {

    return samplesNetExports.Uno.Wasm.Sample.Exports.MyExportedMethod1();
}
