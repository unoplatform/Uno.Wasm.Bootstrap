// ******************************************************************
// Copyright � 2015-2022 Uno Platform inc. All rights reserved.
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//      http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.
//
// ******************************************************************
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.JavaScript;
using System.Runtime.Versioning;
using System.Threading;
using System.Threading.Tasks;
using WebAssembly;

namespace Uno.Wasm.Sample
{ 
    [SupportedOSPlatform("browser")]
    public static partial class Program
    {
		private static int _mainThreadId;
		private static bool _mainThreadInvoked;

		static async Task Main()
		{
			var runtimeMode = Environment.GetEnvironmentVariable("UNO_BOOTSTRAP_MONO_RUNTIME_MODE");
			Console.WriteLine($"Runtime Version: " + RuntimeInformation.FrameworkDescription);
			Console.WriteLine($"Runtime Mode: " + runtimeMode);
			_mainThreadId = Environment.CurrentManagedThreadId;
			Console.WriteLine($"TID: {_mainThreadId}");

			Runtime.InvokeJS("Interop.appendResult('Startup')");

			var mainThreadScheduler = TaskScheduler.FromCurrentSynchronizationContext();
			var count = await Task.Run(() => Run(mainThreadScheduler));
			var result = $"Done {count} results (_mainThreadInvoked:{_mainThreadInvoked})";
			Runtime.InvokeJS($"Interop.appendResult('{result}')");
			Console.WriteLine($"[tid:{Environment.CurrentManagedThreadId}]: {result}");
		}

		[JSImport("globalThis.DotNet.invokeOnMainThread")]
		private static partial Task InvokeOnMainThreadAsync();

		[JSExport]
		public static Task MainThreadCallback()
		{
			if (Environment.CurrentManagedThreadId != _mainThreadId)
			{
				throw new InvalidOperationException("The callback did not run on the managed main thread.");
			}

			Console.WriteLine($"[tid:{Environment.CurrentManagedThreadId}]: MainThreadCallback");
			_mainThreadInvoked = true;
			return Task.CompletedTask;
		}

		private static async Task<int> Run(TaskScheduler mainThreadScheduler)
		{
			var workerThreadId = Environment.CurrentManagedThreadId;
			Console.WriteLine($"Starting thread [tid:{workerThreadId}]");

			Task RequestCallback()
			{
				return Task.Factory.StartNew(InvokeOnMainThreadAsync, CancellationToken.None,
					TaskCreationOptions.None, mainThreadScheduler).Unwrap();
			}

			var messages = new List<string>();
			await RequestCallback();
			for (int i = 0; i < 10_000; i++)
			{
				messages.Add($"[tid:{workerThreadId}]: {i + 1} / thread1: {i}");
				if (i % 2_000 == 0)
				{
					await RequestCallback();
				}
			}

			Console.WriteLine($"Stopping thread [tid:{workerThreadId}]");
			return messages.Count;
		}
	}
}
