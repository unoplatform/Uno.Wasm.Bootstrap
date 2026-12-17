let threadExports;

define(() => {
    document.body.innerHTML = "<div id='results' />";
    threadExports = Module.getAssemblyExports("Uno.Wasm.Threads");
    threadExports.catch(error => console.error("Could not load the threaded sample's assembly exports.", error));
});

var Interop = {
    appendResult: function (str) {
        var txt = document.createTextNode(str);
        var parent = document.getElementById('results');
        parent.appendChild(txt, parent.lastChild);
    }
};

var DotNet = {
    invokeOnMainThread: async function () {
        const exports = await threadExports;
        await exports.Uno.Wasm.Sample.Program.MainThreadCallback();
    }
};
