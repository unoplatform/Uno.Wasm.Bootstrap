var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
const puppeteer = require('puppeteer');
const assert = require("assert").strict;
function delay(time) {
    return new Promise(function (resolve) {
        setTimeout(resolve, time);
    });
}
(() => __awaiter(this, void 0, void 0, function* () {
    const browser = yield puppeteer.launch({
        "headless": true,
        args: ['--no-sandbox', '--disable-setuid-sandbox'],
        "defaultViewport": { "width": 1280, "height": 1024 }
    });
    const page = yield browser.newPage();
    let mainThread;
    let workerThread;
    const callbackThreads = [];
    page.on('console', msg => {
        const text = msg.text();
        console.log('BROWSER LOG:', text);
        const main = /^TID: (\d+)$/.exec(text);
        const worker = /^Starting thread \[tid:(\d+)\]$/.exec(text);
        const callback = /^\[tid:(\d+)\]: MainThreadCallback$/.exec(text);
        if (main) {
            mainThread = main[1];
        }
        if (worker) {
            workerThread = worker[1];
        }
        if (callback) {
            callbackThreads.push(callback[1]);
        }
    });
    page.on('requestfailed', err => console.error('BROWSER-REQUEST-FAILED:', err));
    yield page.goto(process.env.BOOTSTRAP_TEST_RUNNER_URL || "http://localhost:8000/");
    let value = null;
    console.log(`Init puppeteer`);
    let counter = 10;
    while (value === null && counter-- > 0) {
        yield delay(2000);
        try {
            value = (yield page.$eval('#results', a => a.textContent));
            console.log(`got value= ${value}`);
            if (value.indexOf('results') === -1) {
                value = null;
            }
        }
        catch (e) {
            console.log(`Waiting for results... (${e})`);
        }
    }
    yield page.screenshot({ path: 'threads-tests.png' });
    yield browser.close();
    if (!value) {
        console.log(`Failed to read the results`);
        process.exit(1);
    }
    else {
        console.log(`Results: ${value}`);
    }
    const expected = "StartupDone 10000 results (_mainThreadInvoked:True)";
    if (value !== expected) {
        console.log(`Invalid results got ${value}, expected ${expected}`);
        process.exit(1);
    }
    assert.ok(mainThread && workerThread && mainThread !== workerThread, "Expected distinct main and background threads");
    assert.deepEqual(callbackThreads, Array(6).fill(mainThread), "Expected all six callbacks on the main thread");
}))();
//# sourceMappingURL=app.js.map