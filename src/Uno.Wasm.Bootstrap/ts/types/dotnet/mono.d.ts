// Based on https://github.com/dotnet/runtime/blob/ca82565a60380bf4220255c65e493deb44314346/src/mono/wasm/runtime/dotnet.d.ts

declare type AOTProfilerOptions = {
	writeAt?: string;
	sendTo?: string;
};
declare type LogProfilerOptions = {
	configuration?: string, //  log profiler options string"
	takeHeapshot?: string;
}
declare type BrowserProfilerOptions = {
	sampleIntervalMs?: number;
};
