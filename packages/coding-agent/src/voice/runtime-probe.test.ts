import { describe, expect, it } from "bun:test";
import {
	buildVoiceRuntimeStatus,
	classifyGpuAdapter,
	parseWindowsGpus,
	recommendDmlDeviceId,
	resolveSherpaNumThreads,
	resolveSherpaProviderOrder,
} from "./runtime-probe";

describe("voice runtime probe helpers", () => {
	it("classifies integrated vs discrete GPUs accurately", () => {
		expect(classifyGpuAdapter("Intel(R) Arc(TM) Graphics")).toEqual({ vendor: "intel", discrete: false });
		expect(classifyGpuAdapter("Intel(R) Arc(TM) A770 Graphics")).toEqual({ vendor: "intel", discrete: true });
		expect(classifyGpuAdapter("NVIDIA GeForce RTX 4060 Laptop GPU")).toEqual({ vendor: "nvidia", discrete: true });
		expect(classifyGpuAdapter("AMD Radeon(TM) Graphics")).toEqual({ vendor: "amd", discrete: false });
		expect(classifyGpuAdapter("AMD Radeon RX 7800 XT")).toEqual({ vendor: "amd", discrete: true });
	});

	it("parses Windows multi-GPU CIM output, skips virtual adapters, sorts display-first, and merges nvidia-smi VRAM", () => {
		const cim = JSON.stringify([
			{ Name: "Parsec Virtual Display Adapter", AdapterRAM: 0, DriverVersion: "1.0" },
			{ Name: "NVIDIA GeForce RTX 4060 Laptop GPU", AdapterRAM: 4_293_918_720, DriverVersion: "32.0" },
			{
				Name: "Intel(R) Arc(TM) Graphics",
				AdapterRAM: 2_147_483_648,
				DriverVersion: "32.0",
				CurrentHorizontalResolution: 2560,
			},
		]);
		const smi = "NVIDIA GeForce RTX 4060 Laptop GPU, 8188, 621.47";
		const gpus = parseWindowsGpus(cim, smi);
		expect(gpus.length).toBe(2);
		expect(gpus[0]).toMatchObject({ name: "Intel(R) Arc(TM) Graphics", discrete: false, dmlDeviceId: 0 });
		expect(gpus[1]).toMatchObject({
			name: "NVIDIA GeForce RTX 4060 Laptop GPU",
			discrete: true,
			vramMb: 8188,
			driverVersion: "621.47",
			dmlDeviceId: 1,
		});
		expect(recommendDmlDeviceId(gpus)).toBe(1);
	});

	it("enforces at least 2 threads on multi-core hosts for Sherpa stability", () => {
		expect(resolveSherpaNumThreads(undefined, 18)).toBe(4);
		expect(resolveSherpaNumThreads(0, 18)).toBe(4);
		expect(resolveSherpaNumThreads(1, 18)).toBe(2);
		expect(resolveSherpaNumThreads("6", 18)).toBe(6);
		expect(resolveSherpaNumThreads("64", 8)).toBe(8);
		expect(resolveSherpaNumThreads(undefined, 1)).toBe(1);
	});

	it("only attempts GPU providers compiled into Sherpa and always falls back to cpu", () => {
		expect(resolveSherpaProviderOrder("cuda", ["cpu"], "win32")).toEqual(["cpu"]);
		expect(resolveSherpaProviderOrder("cuda", ["cpu", "cuda"], "win32")).toEqual(["cuda", "cpu"]);
		expect(resolveSherpaProviderOrder("dml", ["cpu", "directml"], "win32")).toEqual(["directml", "cpu"]);
		expect(resolveSherpaProviderOrder("gpu", ["cpu", "cuda", "directml"], "win32")).toEqual([
			"cuda",
			"directml",
			"cpu",
		]);
		expect(resolveSherpaProviderOrder("cpu", ["cpu", "cuda"], "win32")).toEqual(["cpu"]);
	});

	it("reports honest fallback reason when discrete GPU exists but bundled sherpa is CPU-only", () => {
		const status = buildVoiceRuntimeStatus({
			hardware: {
				platform: "win32",
				arch: "x64",
				cpu: { model: "Core Ultra 5 125H", logicalCores: 18 },
				gpus: [
					{ name: "Intel(R) Arc(TM) Graphics", vendor: "intel", discrete: false, dmlDeviceId: 0 },
					{
						name: "NVIDIA GeForce RTX 4060 Laptop GPU",
						vendor: "nvidia",
						discrete: true,
						vramMb: 8188,
						dmlDeviceId: 1,
					},
				],
				cuda: { detected: false },
				onnxCompiledProviders: ["cpu", "dml", "webgpu"],
			},
			sherpaRuntimeSource: "bundled",
			sherpaCompiledProviders: ["cpu"],
			settings: { device: "dml", cpuThreads: 0, dmlDeviceId: -1, sherpaRuntimeDir: "" },
			geminiConfigured: false,
		});
		expect(status.sherpa.activeProvider).toBe("cpu");
		expect(status.sherpa.fallbackReason).toBe("bundled_cpu_only_no_cuda");
		expect(status.onnx.activeProvider).toBe("dml");
		expect(status.onnx.recommendedDmlDeviceId).toBe(1);
		expect(status.onnx.selectedDmlDeviceId).toBe(1);
	});
});
