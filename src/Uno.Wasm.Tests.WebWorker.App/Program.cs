using System;

namespace Uno.Wasm.Tests.WebWorker.App;

public static partial class Program
{
	static void Main()
	{
		Console.WriteLine("WebWorker: .NET runtime initialized successfully.");

		var overrideValue = Environment.GetEnvironmentVariable("UNO_TEST_ENV_OVERRIDE");
		if (overrideValue != "worker-uno")
		{
			throw new InvalidOperationException($"Expected worker Uno environment value 'worker-uno', got '{overrideValue}'.");
		}

		var sdkOnlyValue = Environment.GetEnvironmentVariable("UNO_TEST_ENV_SDK_ONLY");
		if (sdkOnlyValue != "sdk-only")
		{
			throw new InvalidOperationException($"Expected SDK-only environment value 'sdk-only', got '{sdkOnlyValue}'.");
		}

		// Post a message back to the host page to confirm the worker is running.
		WebAssembly.Runtime.InvokeJS(
			"self.postMessage({ type: 'dotnet-ready', message: 'Hello from .NET WebWorker' })");

		Console.WriteLine("WebWorker: Posted ready message.");
	}
}
