import test from "node:test";
import assert from "node:assert/strict";
import { estimateFitAndSpeed, type HardwareLike } from "../src/lib/server/hardware-estimator";

const dense7b = {
  id: "dense-7b-q4",
  model_family: "dense",
  display_name: "Dense 7B Q4",
  total_params_b: 7,
  active_params_b: 7,
  is_moe: 0,
  quant_format: "Q4_K_M",
  weight_size_gib: 4.5,
  max_context: 4096,
  is_abliterated: 0,
  tags_json: "[]",
  recommended_engine_slug: "llama-cpp",
};

const profiles: Array<{ name: string; hardware: HardwareLike; expectedDecode: [number, number] }> = [
  {
    name: "RTX 3060 12 GB",
    hardware: { slug: "rtx-3060", arch: "sm_86", vram_gib: 12, bandwidth_gbps: 360, fp16_tflops: 12.7 },
    expectedDecode: [25.41, 35.18],
  },
  {
    name: "RTX 4090 24 GB",
    hardware: { slug: "rtx-4090", arch: "sm_89", vram_gib: 24, bandwidth_gbps: 1008, fp16_tflops: 82.6 },
    expectedDecode: [76.75, 106.27],
  },
  {
    name: "Tesla P40 24 GB",
    hardware: { slug: "tesla-p40", arch: "sm_61", vram_gib: 24, bandwidth_gbps: 346, fp16_tflops: 22.6 },
    expectedDecode: [16.71, 23.13],
  },
  {
    name: "Radeon AI PRO R9700 32 GB",
    hardware: { slug: "r9700", arch: "gfx1201", vram_gib: 32, bandwidth_gbps: 640, fp16_tflops: 48 },
    expectedDecode: [41.6, 57.6],
  },
  {
    name: "Apple M3 Max 64 GB",
    hardware: { slug: "m3-max", arch: "apple", vram_gib: 64, bandwidth_gbps: 400, fp16_tflops: 14.2 },
    expectedDecode: [28.23, 39.09],
  },
];

test("compute-bound prefill is at least decode for GPU profiles with known compute", () => {
  for (const profile of profiles) {
    const estimate = estimateFitAndSpeed(profile.hardware, dense7b, { contextTokens: 2048 });
    assert.equal(estimate.fit, "full_vram", profile.name);
    assert.ok(estimate.prefillTpsRange, `${profile.name} should have a compute-based prefill range`);
    assert.ok(estimate.prefillTpsRange[0] > 0, profile.name);
    assert.ok(estimate.prefillTpsRange[1] >= estimate.prefillTpsRange[0], profile.name);
    assert.ok(estimate.prefillTpsRange[0] >= estimate.decodeTpsRange[1], `${profile.name} prefill should not be slower than decode`);
  }
});

test("prefill is null when FP16 compute is unknown and decode is unchanged", () => {
  for (const profile of profiles) {
    const hardware = { ...profile.hardware };
    delete hardware.fp16_tflops;
    const estimate = estimateFitAndSpeed(hardware, dense7b, { contextTokens: 2048 });
    assert.equal(estimate.prefillTpsRange, null, `${profile.name} without compute must not invent prefill`);
    assert.deepEqual(estimate.decodeTpsRange, profile.expectedDecode, `${profile.name} decode must not change`);
  }
});

test("decode numbers are unchanged for five cards with known compute", () => {
  for (const profile of profiles) {
    const estimate = estimateFitAndSpeed(profile.hardware, dense7b, { contextTokens: 2048 });
    assert.deepEqual(estimate.decodeTpsRange, profile.expectedDecode, profile.name);
  }
});

test("RAM offload lowers prefill while CPU stays slow", () => {
  const moe = {
    ...dense7b,
    total_params_b: 35,
    active_params_b: 5,
    is_moe: 1,
  };
  const hardware = { slug: "rtx-3060", arch: "sm_86", vram_gib: 12, bandwidth_gbps: 360, fp16_tflops: 12.7 };
  const full = estimateFitAndSpeed(hardware, { ...moe, weight_size_gib: 8 }, { contextTokens: 512, systemRamGib: 32 });
  const offload = estimateFitAndSpeed(hardware, { ...moe, weight_size_gib: 20 }, { contextTokens: 512, systemRamGib: 32 });
  assert.equal(full.fit, "full_vram");
  assert.equal(offload.fit, "moe_ram_offload");
  assert.ok(full.prefillTpsRange && offload.prefillTpsRange);
  assert.ok(offload.prefillTpsRange[0] < full.prefillTpsRange[0]);
  assert.ok(offload.prefillTpsRange[1] < full.prefillTpsRange[1]);

  const cpu = estimateFitAndSpeed(
    { slug: "server-cpu", arch: "x86_64", vram_gib: 64, bandwidth_gbps: 460, fp16_tflops: 20 },
    dense7b,
    { contextTokens: 2048 },
  );
  assert.ok(cpu.prefillTpsRange);
  assert.ok(cpu.prefillTpsRange[1] <= cpu.decodeTpsRange[1], "CPU prefill stays slow rather than scaling like a datacentre GPU");
});
