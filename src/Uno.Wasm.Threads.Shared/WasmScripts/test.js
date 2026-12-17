define(() => {
    document.body.innerHTML = "<div id='results' />";
});

var Interop = {
    appendResult: function (str) {
        var txt = document.createTextNode(str);
        var parent = document.getElementById('results');
        parent.appendChild(txt, parent.lastChild);
    }
};

let threadExports;
var DotNet = {
    invokeOnMainThread: function () {
        threadExports ??= Module.getAssemblyExports("Uno.Wasm.Threads");
        threadExports.then(exports => exports.Uno.Wasm.Sample.Program.MainThreadCallback())
            .catch(error => console.error("Could not invoke the managed main thread callback.", error));
    }
};
