import type { AskTracePayload, PublicCitation } from "../../ai/trace-model-gateway";
import {
  estimateFitAndSpeed,
  recommendForHardware,
  type HardwareLike,
  type HardwareRecommendation,
  type HardwareRecommendationPacket,
  type MeasuredBenchmark,
  type RecommendationSupportState,
} from "./hardware-estimator";
import {
  compatibilityReason,
  resolveBestEngine,
  stateLabel,
  stateRank,
  toEngineInfo,
  type CompatibilityRow,
  type EngineInfo,
} from "./hardware-compat";

export interface HardwareContext {
  gpuModel?: string | null;
  hardwareSlug?: string | null;
  gpuCount?: number;
  vramGib?: number | null;
  systemRamGib?: number | null;
  ramSpec?: string | null;
  cpu?: string | null;
  storageGib?: number | null;
  storageType?: string | null;
  os?: string | null;
  targetModel?: string | null;
  contextTokens?: number | null;
  kvQuant?: "fp16" | "q8" | "fp8";
  onlyAbliterated?: boolean;
  engineSlugs?: string[];
}

export interface MissingPrerequisite {
  field: "cpu" | "storage" | "os" | "ram" | "vram" | "psu_pcie";
  reason: string;
  question: string;
}

/** The deterministic, model-free portion of an Ask TRACE response. */
export interface HardwareEngramIntent {
  kind: "hardware" | "engine";
  workload: "llm" | "coding" | "audio" | "embedding" | "creative" | "vlm";
  gpuModel: string | null;
  hardwareSlug: string | null;
  gpuCount: number;
  vramGib: number | null;
  systemRamGib: number | null;
  ramSpec: string | null;
  cpu: string | null;
  storageGib: number | null;
  storageType: string | null;
  os: string | null;
  targetModel: string | null;
  unknownGpuModel?: string | null;
  onlyAbliterated: boolean;
  contextTokens: number | null;
  minContext: number;
  engineSlugs: string[];
  kvQuant: "fp16" | "q8" | "fp8";
}

export type DeterministicEngramAnswer = Omit<AskTracePayload, "requestId"> & {
  mode: "deterministic_engram";
  matchCount: number;
  intent: HardwareEngramIntent;
  hardware: HardwareLike | null;
  recommendations: HardwareRecommendation[];
  conditionalRecommendations?: HardwareRecommendation[];
  conditionalOffers?: HardwareRecommendation[];
  engines: Record<string, unknown>[];
  hardwareContext: HardwareContext;
  missingPrerequisites: MissingPrerequisite[];
};

type EngineRow = Record<string, unknown> & {
  id?: string;
  slug?: string;
  name?: string;
  supported_backends_json?: string;
  supported_formats_json?: string;
  setup_guide_slug?: string | null;
  notes?: string | null;
  updated_at?: string;
};

interface GpuAlias {
  slug: string;
  label: string;
  keys: string[];
  pattern: RegExp;
  arch?: string;
}

// Keep the aliases here, rather than relying on a particular database slug:
// catalogue imports have used both short names and marketing names.
export const GPU_ALIASES: GpuAlias[] = [
  // Workstation & Datacenter NVIDIA (specific multi-word names first!)
  { slug: "rtx-pro-6000-blackwell-96gb", label: "RTX PRO 6000 Blackwell 96 GB", keys: ["rtxpro6000blackwell96gb", "rtxpro6000", "pro6000"], pattern: /\brtx\s+pro\s+6000\b|\bpro\s+6000\s+blackwell\b/, arch: "sm_120" },
  { slug: "rtx-pro-5000-blackwell-48gb", label: "RTX PRO 5000 Blackwell 48 GB", keys: ["rtxpro5000blackwell48gb", "rtxpro5000", "pro5000"], pattern: /\brtx\s+pro\s+5000\b|\bpro\s+5000\s+blackwell\b/, arch: "sm_120" },
  { slug: "rtx-pro-4500-blackwell-32gb", label: "RTX PRO 4500 Blackwell 32 GB", keys: ["rtxpro4500blackwell32gb", "rtxpro4500", "pro4500"], pattern: /\brtx\s+pro\s+4500\b|\bpro\s+4500\b/, arch: "sm_120" },
  { slug: "rtx-6000-ada-48gb", label: "RTX 6000 Ada 48 GB", keys: ["rtx6000ada48gb", "rtx6000ada", "6000ada"], pattern: /\brtx\s+6000\s+ada\b|\b6000\s+ada\b/, arch: "sm_89" },
  { slug: "rtx-a6000-48gb", label: "RTX A6000 48 GB", keys: ["rtxa600048gb", "rtxa6000", "a6000"], pattern: /\b(?:rtx\s+)?a6000\b/, arch: "sm_86" },
  { slug: "rtx-a5000-24gb", label: "RTX A5000 24 GB", keys: ["rtxa500024gb", "rtxa5000", "a5000"], pattern: /\b(?:rtx\s+)?a5000\b/, arch: "sm_86" },
  { slug: "rtx-a4000-16gb", label: "RTX A4000 16 GB", keys: ["rtxa400016gb", "rtxa4000", "a4000"], pattern: /\b(?:rtx\s+)?a4000\b/, arch: "sm_86" },
  { slug: "rtx-a2000-12gb", label: "RTX A2000 12 GB", keys: ["rtxa200012gb", "rtxa2000", "a2000"], pattern: /\b(?:rtx\s+)?a2000\b/, arch: "sm_86" },
  { slug: "l40s-48gb", label: "NVIDIA L40S 48 GB", keys: ["l40s48gb", "l40s"], pattern: /\bl40s\b/, arch: "sm_89" },
  { slug: "a100-80gb", label: "NVIDIA A100 80 GB", keys: ["a10080gb", "a100"], pattern: /\ba100\b/, arch: "sm_80" },
  { slug: "h200-141gb", label: "NVIDIA H200 141 GB", keys: ["h200141gb", "h200"], pattern: /\bh200\b/, arch: "sm_90" },
  { slug: "h100-80gb", label: "NVIDIA H100 80 GB", keys: ["h10080gb", "h100"], pattern: /\bh100\b/, arch: "sm_90" },
  { slug: "b200-192gb", label: "NVIDIA B200 192 GB", keys: ["b200192gb", "b200"], pattern: /\bb200\b/, arch: "sm_100" },
  // Unified Memory Appliances & Apple Silicon
  { slug: "nvidia-dgx-spark-128gb", label: "NVIDIA DGX Spark (GB10 128 GB)", keys: ["nvidiadgxspark128gb", "dgxspark", "gb10"], pattern: /\bdgx\s+spark\b|\bgb10\b/, arch: "sm_121" },
  { slug: "nvidia-dgx-station-gb300-784gb", label: "NVIDIA DGX Station GB300 (784 GB)", keys: ["nvidiadgxstationgb300784gb", "dgxstation", "gb300"], pattern: /\bdgx\s+station\b|\bgb300\b/, arch: "sm_100" },
  { slug: "amd-strix-halo-128gb", label: "AMD Ryzen AI Max+ 395 Strix Halo 128 GB", keys: ["amdstrixhalo128gb", "strixhalo", "ryzenaimax395", "aimax395", "frameworkdesktop"], pattern: /\bstrix\s+halo\b|\bryzen\s+ai\s+max\+?\s*395\b|\bframework\s+desktop\b/, arch: "gfx1151" },
  { slug: "apple-m3-ultra-256gb", label: "Apple M3 Ultra", keys: ["applem3ultra256gb", "applem3ultra512gb", "m3ultra"], pattern: /\b(?:apple\s+)?m3\s+ultra\b/, arch: "apple" },
  { slug: "apple-m2-ultra-192gb", label: "Apple M2 Ultra", keys: ["applem2ultra192gb", "m2ultra"], pattern: /\b(?:apple\s+)?m2\s+ultra\b/, arch: "apple" },
  { slug: "apple-m1-ultra-128gb", label: "Apple M1 Ultra", keys: ["applem1ultra128gb", "m1ultra"], pattern: /\b(?:apple\s+)?m1\s+ultra\b/, arch: "apple" },
  { slug: "m3-max", label: "Apple M3 Max", keys: ["m3max", "applem3max"], pattern: /\b(?:apple\s+)?m3\s+max\b/, arch: "apple" },
  { slug: "m4-max", label: "Apple M4 Max", keys: ["m4max", "applem4max"], pattern: /\b(?:apple\s+)?m4\s+max\b/, arch: "apple" },
  // Consumer NVIDIA
  { slug: "gtx-1080-ti-11gb", label: "GTX 1080 Ti", keys: ["gtx1080ti11gb", "gtx1080ti", "1080ti"], pattern: /\b(?:gtx\s+)?1080\s*ti\b/, arch: "sm_61" },
  { slug: "gtx-1070-8gb", label: "GTX 1070", keys: ["gtx10708gb", "gtx1070"], pattern: /\bgtx\s+1070\b/, arch: "sm_61" },
  { slug: "gtx-1060-6gb", label: "GTX 1060", keys: ["gtx10606gb", "gtx1060"], pattern: /\bgtx\s+1060\b/, arch: "sm_61" },
  { slug: "titan-rtx-24gb", label: "TITAN RTX 24 GB", keys: ["titanrtx24gb", "titanrtx"], pattern: /\btitan\s+rtx\b/, arch: "sm_75" },
  { slug: "rtx-2080-ti-22gb-mod", label: "RTX 2080 Ti 22 GB Mod", keys: ["rtx2080ti22gbmod", "2080ti22gb"], pattern: /\b2080\s*ti\s+22\s*gb\b/, arch: "sm_75" },
  { slug: "rtx-2080-ti-11gb", label: "RTX 2080 Ti", keys: ["rtx2080ti11gb", "rtx2080ti", "2080ti"], pattern: /\b(?:rtx\s+)?2080\s*ti\b/, arch: "sm_75" },
  { slug: "rtx-2060-12gb", label: "RTX 2060 12 GB", keys: ["rtx206012gb", "rtx2060"], pattern: /\brtx\s+2060\b/, arch: "sm_75" },
  { slug: "rtx-3060", label: "RTX 3060", keys: ["rtx3060", "geforcertx3060", "3060"], pattern: /\b(?:geforce\s+)?rtx\s+3060\b|\b3060\b/, arch: "sm_86" },
  { slug: "rtx-3080-20gb-mod", label: "RTX 3080 20 GB Mod", keys: ["rtx308020gbmod", "308020gb"], pattern: /\b(?:rtx\s+)?3080\s+20\s*gb\b/, arch: "sm_86" },
  { slug: "rtx-3080-10gb", label: "RTX 3080", keys: ["rtx308010gb", "rtx3080"], pattern: /\brtx\s+3080\b/, arch: "sm_86" },
  { slug: "rtx-3070m-16gb-frankenstein", label: "RTX 3070M / 4090M Frankenstein", keys: ["rtx3070m16gbfrankenstein", "3070m", "4090m"], pattern: /\b(?:rtx\s+)?(?:3070m|4090m|frankenstein\s+gpu)\b/, arch: "sm_86" },
  { slug: "rtx-3070-16gb-mod", label: "RTX 3070 16 GB Mod", keys: ["rtx307016gbmod", "307016gb"], pattern: /\b(?:rtx\s+)?3070\s+16\s*gb\b/, arch: "sm_86" },
  { slug: "rtx-3090-48gb-mod", label: "RTX 3090 48 GB Mod", keys: ["rtx309048gbmod", "309048gb"], pattern: /\b(?:rtx\s+)?3090\s+48\s*gb\b/, arch: "sm_86" },
  { slug: "rtx-3090", label: "RTX 3090", keys: ["rtx3090", "3090"], pattern: /\b(?:rtx\s+)?3090\b/, arch: "sm_86" },
  { slug: "rtx-4060-ti", label: "RTX 4060 Ti", keys: ["rtx4060ti", "4060ti"], pattern: /\b(?:rtx\s+)?4060\s*ti\b/, arch: "sm_89" },
  { slug: "rtx-4070-ti-super-16gb", label: "RTX 4070 Ti Super", keys: ["rtx4070tisuper16gb", "4070tisuper"], pattern: /\b(?:rtx\s+)?4070\s*ti\s*super\b/, arch: "sm_89" },
  { slug: "rtx-4080-16gb", label: "RTX 4080", keys: ["rtx408016gb", "rtx4080"], pattern: /\brtx\s+4080\b/, arch: "sm_89" },
  { slug: "rtx-4090d-48gb-mod", label: "RTX 4090D 48 GB Mod", keys: ["rtx4090d48gbmod", "4090d48gb"], pattern: /\b4090d\s+48\s*gb\b/, arch: "sm_89" },
  { slug: "rtx-4090-48gb-mod", label: "RTX 4090 48 GB Mod", keys: ["rtx409048gbmod", "409048gb"], pattern: /\b4090\s+48\s*gb\b/, arch: "sm_89" },
  { slug: "rtx-4090", label: "RTX 4090", keys: ["rtx4090", "4090"], pattern: /\b(?:rtx\s+)?4090\b/, arch: "sm_89" },
  { slug: "rtx-5060-ti-16gb", label: "RTX 5060 Ti", keys: ["rtx5060ti16gb", "rtx5060ti", "5060ti"], pattern: /\b(?:rtx\s+)?5060\s*ti\b/, arch: "sm_120" },
  { slug: "rtx-5070-ti-16gb", label: "RTX 5070 Ti", keys: ["rtx5070ti16gb", "rtx5070ti", "5070ti"], pattern: /\b(?:rtx\s+)?5070\s*ti\b/, arch: "sm_120" },
  { slug: "rtx-5080-16gb", label: "RTX 5080", keys: ["rtx508016gb", "rtx5080"], pattern: /\brtx\s+5080\b/, arch: "sm_120" },
  { slug: "rtx-5090", label: "RTX 5090", keys: ["rtx5090", "5090"], pattern: /\b(?:rtx\s+)?5090\b/, arch: "sm_120" },
  // Legacy Server & Mining NVIDIA
  { slug: "tesla-k80-24gb", label: "Tesla K80", keys: ["teslak8024gb", "k80"], pattern: /\b(?:tesla\s+)?k80\b/, arch: "sm_37" },
  { slug: "tesla-m40-24gb", label: "Tesla M40", keys: ["teslam4024gb", "m40"], pattern: /\b(?:tesla\s+)?m40\b/, arch: "sm_52" },
  { slug: "tesla-p4-8gb", label: "Tesla P4", keys: ["teslap48gb", "teslap4"], pattern: /\btesla\s+p4\b/, arch: "sm_61" },
  { slug: "p40", label: "Tesla P40", keys: ["p40", "teslap40"], pattern: /\b(?:tesla\s+)?p40\b/, arch: "sm_61" },
  { slug: "p100", label: "Tesla P100", keys: ["p100", "teslap100"], pattern: /\b(?:tesla\s+)?p100\b/, arch: "sm_60" },
  { slug: "v100", label: "Tesla V100", keys: ["v100", "teslav100"], pattern: /\b(?:tesla\s+)?v100\b/, arch: "sm_70" },
  { slug: "tesla-t4-16gb", label: "Tesla T4", keys: ["teslat416gb", "teslat4"], pattern: /\btesla\s+t4\b/, arch: "sm_75" },
  { slug: "cmp-100hx-16gb", label: "CMP 100HX 16 GB", keys: ["cmp100hx16gb", "cmp100hx", "100hx"], pattern: /\bcmp\s*100\s*hx?\b|\b100hx\b/, arch: "sm_70" },
  { slug: "cmp-170hx-64gb-unlock", label: "CMP 170HX 64 GB (cmpunlocker)", keys: ["cmp170hx64gbunlock", "170hx64gb"], pattern: /\b(?:cmp\s*)?170\s*hx?(?:\s+unlock(?:ed)?)?\s*64\s*gb\b/, arch: "sm_80" },
  { slug: "cmp-170hx-40gb-unlock", label: "CMP 170HX 40 GB (cmpunlocker)", keys: ["cmp170hx40gbunlock", "170hx40gb"], pattern: /\b(?:cmp\s*)?170\s*hx?(?:\s+unlock(?:ed)?)?\s*40\s*gb\b/, arch: "sm_80" },
  { slug: "cmp-170hx-8gb", label: "CMP 170HX 8 GB (GA100 Mining)", keys: ["cmp170hx8gb", "cmp170hx", "170hx"], pattern: /\bcmp\s*170\s*hx?\b|\b170hx\b/, arch: "sm_80" },
  { slug: "cmp-40hx-50hx-90hx-mining", label: "CMP 40HX / 50HX / 90HX", keys: ["cmp40hx50hx90hxmining", "cmp40hx", "cmp50hx", "cmp90hx"], pattern: /\bcmp\s*(?:40|50|90)\s*hx?\b|\b(?:40|50|90)hx\b/, arch: "sm_86" },
  // AMD Consumer, Workstation & Instinct
  { slug: "amd-bc-250-16gb", label: "AMD BC-250 (PS5 APU Board)", keys: ["amdbc25016gb", "bc250"], pattern: /\bbc\s*250\b/, arch: "gfx1013" },
  { slug: "radeon-pro-w7900-48gb", label: "Radeon PRO W7900 48 GB", keys: ["radeonprow790048gb", "w7900"], pattern: /\b(?:radeon\s+pro\s+)?w7900\b/, arch: "gfx1100" },
  { slug: "radeon-pro-w6800-32gb", label: "Radeon PRO W6800 32 GB", keys: ["radeonprow680032gb", "w6800"], pattern: /\b(?:radeon\s+pro\s+)?w6800\b/, arch: "gfx1030" },
  { slug: "radeon-rx-9700", label: "Radeon RX 9700", keys: ["r9700", "rx9700", "radeonrx9700", "radeonaipror9700"], pattern: /\br\s*9700\b|\brx\s+9700\b|\bradeon\s+(?:ai\s+pro\s+|rx\s+)?r?9700\b/, arch: "gfx1201" },
  { slug: "rx-9070-xt-16gb", label: "RX 9070 XT", keys: ["rx9070xt16gb", "9070xt"], pattern: /\b(?:rx\s+)?9070\s*xt\b/, arch: "gfx1201" },
  { slug: "rx-7900-xtx-24gb", label: "RX 7900 XTX", keys: ["rx7900xtx24gb", "7900xtx"], pattern: /\b(?:rx\s+)?7900\s*xtx\b/, arch: "gfx1100" },
  { slug: "rx-7900-xt-20gb", label: "RX 7900 XT", keys: ["rx7900xt20gb", "7900xt"], pattern: /\b(?:rx\s+)?7900\s*xt\b/, arch: "gfx1100" },
  { slug: "radeon-6800-xt", label: "Radeon RX 6800 XT", keys: ["6800xt", "rx6800xt", "radeonrx6800xt"], pattern: /\b(?:rx\s+)?6800\s*xt\b/, arch: "gfx1030" },
  { slug: "rx-6700-xt-12gb", label: "RX 6700 XT", keys: ["rx6700xt12gb", "6700xt"], pattern: /\b(?:rx\s+)?6700\s*xt\b/, arch: "gfx1031" },
  { slug: "rx-580-8gb", label: "RX 580 8 GB", keys: ["rx5808gb", "rx580"], pattern: /\brx\s+580\b/, arch: "gfx803" },
  { slug: "radeon-vii", label: "Radeon VII", keys: ["radeonvii", "vii"], pattern: /\bradeon\s+vii\b/, arch: "gfx906" },
  { slug: "instinct-mi25-16gb", label: "Instinct MI25", keys: ["instinctmi2516gb", "mi25"], pattern: /\bmi\s*25\b/, arch: "gfx900" },
  { slug: "mi50", label: "Radeon Instinct MI50", keys: ["mi50", "instinctmi50", "radeoninstinctmi50"], pattern: /\bmi\s*50\b/, arch: "gfx906" },
  { slug: "instinct-mi60-32gb", label: "Instinct MI60", keys: ["instinctmi6032gb", "mi60"], pattern: /\bmi\s*60\b/, arch: "gfx906" },
  { slug: "instinct-mi100-32gb", label: "Instinct MI100", keys: ["instinctmi10032gb", "mi100"], pattern: /\bmi\s*100\b/, arch: "gfx908" },
  { slug: "instinct-mi210-64gb", label: "Instinct MI210", keys: ["instinctmi21064gb", "mi210"], pattern: /\bmi\s*210\b/, arch: "gfx90a" },
  { slug: "instinct-mi300x-192gb", label: "Instinct MI300X", keys: ["instinctmi300x192gb", "mi300x"], pattern: /\bmi\s*300x?\b/, arch: "gfx942" },
  // Intel Arc
  { slug: "intel-arc-a770-16gb", label: "Intel Arc A770", keys: ["intelarca77016gb", "arca770", "a770"], pattern: /\b(?:intel\s+)?(?:arc\s+)?a770\b/, arch: "xe-hpg" },
  { slug: "intel-arc-b580-12gb", label: "Intel Arc B580", keys: ["intelarcb58012gb", "arcb580", "b580"], pattern: /\b(?:intel\s+)?(?:arc\s+)?b580\b/, arch: "xe2" },
  { slug: "intel-arc-pro-b50-16gb", label: "Intel Arc Pro B50", keys: ["intelarcprob5016gb", "arcprob50", "arcb50"], pattern: /\b(?:intel\s+)?arc\s+(?:pro\s+)?b50\b/, arch: "xe2" },
  { slug: "intel-arc-pro-b60-24gb", label: "Intel Arc Pro B60", keys: ["intelarcprob6024gb", "arcprob60", "arcb60"], pattern: /\b(?:intel\s+)?arc\s+(?:pro\s+)?b60\b/, arch: "xe2" },
  // Edge, SBC, Handhelds, Consoles, NPUs & Weird Hardware
  { slug: "jetson-agx-thor-128gb", label: "Jetson AGX Thor 128 GB", keys: ["jetsonagxthor128gb", "jetsonthor", "agxthor"], pattern: /\bjetson\s+(?:agx\s+)?thor\b/, arch: "sm_110" },
  { slug: "jetson-agx-orin-64gb", label: "Jetson AGX Orin 64 GB", keys: ["jetsonagxorin64gb", "agxorin"], pattern: /\bjetson\s+agx\s+orin\b|\bagx\s+orin\b/, arch: "sm_87" },
  { slug: "jetson-orin-nano-8gb", label: "Jetson Orin Nano 8 GB", keys: ["jetsonorinnano8gb", "orinnano"], pattern: /\bjetson\s+orin\s+nano\b|\borin\s+nano\b/, arch: "sm_87" },
  { slug: "raspberry-pi-5-8gb", label: "Raspberry Pi 5", keys: ["raspberrypi58gb", "raspberrypi5", "rpi5"], pattern: /\braspberry\s+pi\s*5\b|\brpi\s*5\b|\bhailo\b/, arch: "arm64" },
  { slug: "steam-deck-16gb", label: "Valve Steam Deck", keys: ["steamdeck16gb", "steamdeck"], pattern: /\bsteam\s+deck\b/, arch: "gfx1033" },
  { slug: "rog-ally-x-24gb", label: "ASUS ROG Ally X", keys: ["rogallyx24gb", "rogally"], pattern: /\brog\s+ally(?:\s+x)?\b/, arch: "gfx1103" },
  { slug: "playstation-5-homebrew", label: "Sony PlayStation 5 / PS4", keys: ["playstation5homebrew", "playstation5", "ps5"], pattern: /\bplaystation\s*[45]?\b|\bps[45]\b/, arch: "gfx1030" },
  { slug: "snapdragon-x-elite-32gb", label: "Snapdragon X Elite", keys: ["snapdragonxelite32gb", "snapdragonxelite"], pattern: /\bsnapdragon\s+x\s+(?:elite|plus)\b/, arch: "arm64" },
  { slug: "rk3588-orange-pi-5-16gb", label: "RK3588 / Orange Pi 5", keys: ["rk3588orangepi516gb", "rk3588", "orangepi5"], pattern: /\brk3588\b|\borange\s+pi\s*5\b/, arch: "arm64" },
  { slug: "google-coral-edge-tpu", label: "Google Coral Edge TPU", keys: ["googlecoraledgetpu", "coraltpu", "coraledgetpu"], pattern: /\bcoral\s+(?:edge\s+)?tpu\b/, arch: "edgetpu" },
  { slug: "tenstorrent-wormhole-n300", label: "Tenstorrent Wormhole", keys: ["tenstorrentwormholen300", "tenstorrent", "wormhole"], pattern: /\btenstorrent\b|\bwormhole\s+n300\b/, arch: "wormhole" },
  { slug: "huawei-ascend-910b-64gb", label: "Huawei Ascend 910B 64 GB", keys: ["huaweiascend910b64gb", "ascend910b", "910b"], pattern: /\b(?:huawei\s+)?ascend\s*910b?\b|\b910b\b/, arch: "ascend910b" },
  { slug: "huawei-ascend-310p-24gb", label: "Huawei Ascend 310P 24 GB", keys: ["huaweiascend310p24gb", "ascend310p", "310p"], pattern: /\b(?:huawei\s+)?ascend\s*310p?\b/, arch: "ascend310p" },
  { slug: "apple-ipad-pro-m4-16gb-ipados", label: "Apple iPad Pro M4 (iPadOS)", keys: ["appleipadprom416gbipados", "ipadprom4", "ipad"], pattern: /\bipad(?:\s+pro)?\b/, arch: "apple" },
  { slug: "apple-iphone-16-pro-8gb-ios", label: "Apple iPhone (iOS)", keys: ["appleiphone16pro8gbios", "iphone16pro", "iphone"], pattern: /\biphone(?:\s+\d+(?:\s+pro)?)?\b/, arch: "apple" },
  { slug: "android-snapdragon-8-elite-16gb", label: "Android Flagship (Snapdragon)", keys: ["androidsnapdragon8elite16gb", "snapdragon8elite"], pattern: /\bsnapdragon\s+8\s+(?:elite|gen\s*[34])\b|\bandroid\s+(?:phone|tablet)\b/, arch: "arm64" },
  { slug: "dual-epyc-ddr5-12ch-cpu", label: "Dual EPYC / Xeon Server", keys: ["dualepycddr512chcpu", "dualepyc"], pattern: /\bdual\s+epyc\b|\bepyc\s+9\d{3}\b/, arch: "x86_64" },
];

const ENGINE_PATTERNS: Array<{ slug: string; pattern: RegExp; keys: string[] }> = [
  { slug: "ik-llama-cpp", pattern: /\bik\s+llama(?:\s+cpp)?\b/, keys: ["ikllamacpp", "ikllama"] },
  { slug: "llama.cpp", pattern: /\bllama(?:\s+cpp)?\b/, keys: ["llamacpp", "llama"] },
  { slug: "ktransformers", pattern: /\bktransformers\b/, keys: ["ktransformers"] },
  { slug: "sglang", pattern: /\bsglang\b/, keys: ["sglang"] },
  { slug: "radiance", pattern: /\bradiance\b/, keys: ["radiance"] },
  { slug: "strata", pattern: /\bstrata\b/, keys: ["strata"] },
  { slug: "basalt", pattern: /\bbasalt(?:\s+ada)?\b/, keys: ["basalt", "basaltada"] },
  { slug: "vllm", pattern: /\bv\s*llm\b/, keys: ["vllm"] },
  { slug: "ollama", pattern: /\bollama\b/, keys: ["ollama"] },
  { slug: "maya", pattern: /\b(?:project\s+)?maya\b/, keys: ["maya", "projectmaya"] },
  { slug: "koboldcpp", pattern: /\bkobold\s*cpp\b/, keys: ["koboldcpp"] },
  { slug: "exllamav3", pattern: /\bexllama(?:\s*v?[23])?\b|\btabby\s*api\b/, keys: ["exllamav3", "exllamav2", "tabbyapi"] },
  { slug: "mlx", pattern: /\bmlx(?:\s*(?:lm|vlm|audio|swift))?\b/, keys: ["mlx"] },
  { slug: "lm-studio", pattern: /\blm\s*studio\b/, keys: ["lmstudio"] },
  { slug: "open-webui", pattern: /\bopen\s*web\s*ui\b/, keys: ["openwebui"] },
  { slug: "comfyui", pattern: /\bcomfy\s*ui\b/, keys: ["comfyui"] },
  { slug: "sd-webui-forge", pattern: /\b(?:sd\s*webui\s*)?forge\b|\bautomatic1111\b|\ba1111\b|\binvoke\s*ai\b/, keys: ["sdwebuiforge", "forge", "invokeai"] },
  { slug: "blender-ai", pattern: /\bblender\b/, keys: ["blenderai", "blender"] },
  { slug: "faster-whisper-speaches", pattern: /\bfaster\s*whisper\b|\bspeaches\b|\bkokoro\s*fastapi\b/, keys: ["fasterwhisperspeaches", "fasterwhisper"] },
  { slug: "cuda-toolkit", pattern: /\bcuda(?:\s*\d+(?:\.\d+)?)?\b/, keys: ["cudatoolkit", "cuda"] },
  { slug: "rocm-hip", pattern: /\brocm(?:\s*\d+(?:\.\d+)?)?\b|\bhip\b/, keys: ["rocmhip", "rocm"] },
  { slug: "vulkan-compute", pattern: /\bvulkan\b/, keys: ["vulkancompute", "vulkan"] },
  { slug: "huawei-cann", pattern: /\bi?cann\b|\bmindie\b|\bascend\s+sdk\b/, keys: ["huaweicann", "cann"] },
  { slug: "zluda", pattern: /\bzluda\b/, keys: ["zluda"] },
  { slug: "intel-sycl-openvino", pattern: /\bsycl\b|\bopenvino\b|\boneapi\b|\bipex\b/, keys: ["intelsyclopenvino", "sycl", "openvino"] },
  { slug: "directml", pattern: /\bdirect\s*ml\b/, keys: ["directml"] },
];

function normalize(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\bllama\.cpp\b/g, "llama cpp")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function compact(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function numberValue(value: unknown, fallback = 0): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value.trim().replace(/,/g, ""));
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function textValue(value: unknown, fallback = ""): string {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function jsonArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string");
  if (typeof value !== "string" || !value.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return value.split(",").map((item) => item.trim()).filter(Boolean);
  }
}

function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return "0";
  return String(Math.round((value + Number.EPSILON) * 1000) / 1000);
}

function formatRange(range: [number, number]): string {
  return `${formatNumber(range[0])}–${formatNumber(range[1])}`;
}

function contextFromQuestion(question: string): number | null {
  const normalized = normalize(question);
  const shorthand = normalized.match(/\b(32|64|128|256|262)\s*k\b/);
  if (shorthand) {
    const value = Number(shorthand[1]);
    return value === 262 ? 262144 : value * 1024;
  }
  const explicit = normalized.match(/\b(32,?768|64,?000|65,?536|128,?000|131,?072|262,?144|262,?000)\b/);
  if (!explicit) return null;
  return Number(explicit[1].replace(/,/g, ""));
}

function parseGpuCount(normalized: string): number {
  const numeric = normalized.match(/\b([2-8])\s*x\s*(?:rtx|gtx|tesla|p40|p100|v100|mi\s*50|mi\s*60|mi\s*100|mi\s*210|mi\s*300|a100|h100|h200|b200|l40s|cmp|arc|radeon|rx\s*\d|3090|4090|5090|pro\s*6000|a6000)/);
  if (numeric) return Number(numeric[1]);
  if (/\b(?:dual|two)\s+(?:rtx|gtx|tesla|p40|p100|v100|mi\s*50|3090|4090|5090|pro\s*6000|a6000|gpus?)\b/.test(normalized)) return 2;
  if (/\b(?:quad|four)\s+(?:rtx|gtx|tesla|p40|p100|v100|mi\s*50|3090|4090|5090|pro\s*6000|a6000|gpus?)\b/.test(normalized)) return 4;
  return 1;
}

function parseRamSpec(normalized: string): string | null {
  const match = normalized.match(/\b((?:lp)?ddr\s*[345]x?(?:\s*\d{4})?)\b/);
  return match ? match[1].toUpperCase().replace(/\s+/g, " ") : null;
}

function parseCpu(question: string): string | null {
  const match = question.match(/\b((?:amd\s+)?(?:ryzen(?:\s+(?:threadripper(?:\s+pro)?|[3579]))?|epyc)\s+[a-z0-9-]+(?:\s+[a-z0-9-]+)?|(?:intel\s+)?(?:core\s+(?:ultra\s+\d+|i[3579])|xeon(?:\s+(?:gold|platinum|silver|w|e5))?)\s+[a-z0-9-]+(?:\s+[a-z0-9-]+)?)\b/i);
  if (match && !/ryzen\s+ai\s+max/i.test(match[1])) return match[1].trim();
  const generic = question.match(/\b(dual\s+xeon|dual\s+epyc|threadripper|xeon|epyc|i[3579]-\d{4,5}[a-z]*|ryzen\s+[3579]\s+\d{4}[a-z0-9]*)\b/i);
  return generic ? generic[1].trim() : null;
}

function parseStorage(normalized: string): { storageGib: number | null; storageType: string | null } {
  const match = normalized.match(/\b(\d+(?:\.\d+)?)\s*(tb|gb|gib)\s*(?:free\s+)?(nvme|ssd|hdd|m\.?2|storage|disk|drive)\b/)
    ?? normalized.match(/\b(nvme|ssd|hdd|storage|disk)\s*(?:of\s+)?(\d+(?:\.\d+)?)\s*(tb|gb|gib)\b/);
  if (!match) return { storageGib: null, storageType: null };
  const isTypeFirst = /^(nvme|ssd|hdd|storage|disk)$/.test(match[1]);
  const amount = Number(isTypeFirst ? match[2] : match[1]);
  const unit = isTypeFirst ? match[3] : match[2];
  const rawType = isTypeFirst ? match[1] : match[3];
  const gib = unit === "tb" ? Math.round(amount * 1024) : Math.round(amount);
  const storageType = /nvme|m\.?2/.test(rawType) ? "NVMe" : /ssd/.test(rawType) ? "SSD" : /hdd/.test(rawType) ? "HDD" : "disk";
  return { storageGib: Number.isFinite(gib) && gib > 0 ? gib : null, storageType };
}

function parseOs(normalized: string): string | null {
  if (/\b(?:ubuntu|debian|fedora|arch\s+linux|cachyos|endeavouros|manjaro|pop\s*os|linux\s+mint|nixos|opensuse|rocky\s+linux|alma\s+linux|proxmox|unraid|truenas|bazzite|steamos|armbian|openeuler|jetpack|dgx\s+os|linux|wsl2?)\b/.test(normalized)) {
    const specific = normalized.match(/\b(ubuntu(?:\s+\d+\.\d+)?|debian(?:\s+\d+)?|fedora(?:\s+\d+)?|arch\s+linux|cachyos|endeavouros|manjaro|pop\s*os|linux\s+mint|nixos|opensuse|rocky\s+linux|alma\s+linux|proxmox(?:\s+ve)?|unraid|truenas(?:\s+scale)?|bazzite|steamos|armbian|openeuler|jetpack|dgx\s+os|wsl2?|linux)\b/);
    return specific ? specific[1] : "linux";
  }
  if (/\bwindows(?:\s+(?:10|11|server|arm|on\s+arm))?\b/.test(normalized)) {
    const specific = normalized.match(/\b(windows(?:\s+(?:10|11|server(?:\s+\d{4})?|on\s+arm|arm))?)\b/);
    return specific ? specific[1] : "windows";
  }
  if (/\b(?:ipados|ipad\s*os)\b/.test(normalized)) return "iPadOS";
  if (/\bios\b/.test(normalized)) return "iOS";
  if (/\b(?:macos|mac\s+os|osx)\b/.test(normalized)) return "macOS";
  if (/\bandroid\b/.test(normalized)) return "Android";
  return null;
}

function parseTargetModel(question: string): string | null {
  const match = question.match(/\b(qwen\s*(?:3\.8|4|3\.6|3\.5|3)?\s*flash\s*next|deepseek\s*(?:v\s*\d+(?:\.\d+)?|r\s*\d+(?:\.\d+)?)(?:\s*(?:flash|\d+b(?:-a\d+b)?))?|glm\s*[45](?:\.\d+)?(?:\s*(?:flash|air))?|muse(?:\s*glimmer(?:\s*1\.5)?|\s*\d+b)?|hy4\s*flash|minimax\s*m\d+(?:\.\d+)?|mimo\s*v\d+(?:\s*flash)?|kimi(?:\s*(?:k\s*\d+(?:\.\d+)?|vl|dev))?|phi\s*4(?:\s*mini)?|granite\s*\d+(?:\.\d+)?|hermes\s*\d+|lfm\s*2|kokoro(?:\s*82m)?|orpheus(?:\s*3b)?|chatterbox|whisper(?:\s*large\s*v3(?:\s*turbo)?)?|flux(?:\.1)?(?:\s*(?:dev|schnell))?|sdxl|wan\s*2(?:\.\d+)?(?:\s*(?:14b|1\.3b))?|hunyuan\s*(?:video|3d(?:\s*2)?)|ltx\s*(?:video|2(?:\.\d+)?)|gemma\s*\d+(?:\.\d+)?(?:\s+\d+b(?:-a\d+b)?)?|qwen\s*\d+(?:\.\d+)?(?:\s+(?:flash(?:\s+next)?|coder|vl|\d+b(?:-a\d+b)?))?|llama\s*\d+(?:\.\d+)?(?:\s+\d+b)?|mistral(?:\s+(?:small|large|nemo))?(?:\s+\d+b)?|nemochonk)\b/i);
  return match ? match[1].replace(/\s+/g, " ").trim() : null;
}

function detectRequestedWorkload(normalized: string): HardwareEngramIntent["workload"] {
  if (/\b(?:tts|text\s+to\s+speech|speech|voice|whisper|asr|stt|audio|music|kokoro|chatterbox|pocket\s*tts|omnivoice|parakeet)\b/.test(normalized)) return "audio";
  if (/\b(?:embed(?:ding|dings)?|rerank(?:er|ing)?|bge|nomic\s+embed)\b/.test(normalized)) return "embedding";
  if (/\b(?:image\s+gen|video\s+gen|flux|sdxl|wan\s*2|ltx|comfy\s*ui|stable\s+diffusion|3d\s+gen|blender|hunyuan\s*3d|z\s*image)\b/.test(normalized)) return "creative";
  if (/\b(?:ocr|vision|vlm|multimodal|image\s+understanding)\b/.test(normalized)) return "vlm";
  if (/\b(?:cod(?:e|ing|er)|programming|software\s+eng|swe|agent(?:ic)?|dev|developer|harness)\b/.test(normalized)) return "coding";
  return "llm";
}

function impliedOsFromHardware(slug: string | null): string | null {
  if (!slug) return null;
  if (slug.includes("ipados")) return "iPadOS";
  if (slug.includes("ios")) return "iOS";
  if (slug.includes("android")) return "Android";
  if (slug.startsWith("apple-") || slug.startsWith("m3-") || slug.startsWith("m4-")) return "macOS";
  if (slug.includes("dgx-") || slug.includes("jetson-") || slug.includes("raspberry-pi") || slug.includes("rk3588") || slug.includes("ascend")) return "Linux";
  if (slug.includes("steam-deck")) return "SteamOS (Linux)";
  return null;
}

/**
 * Recognise only questions that have a hardware, local-model, or engine
 * signal. In particular, words such as "model" and "benchmark" alone do not
 * divert an ordinary published-evidence question away from Ask TRACE.
 */
export function parseHardwareEngramIntent(question: string, priorContext?: HardwareContext | null): HardwareEngramIntent | null {
  if (typeof question !== "string" || !question.trim()) return null;
  const normalized = normalize(question);

  let gpu: GpuAlias | undefined;
  let gpuIndex = Number.POSITIVE_INFINITY;
  let gpuMatchLength = -1;
  for (const alias of GPU_ALIASES) {
    const match = alias.pattern.exec(normalized);
    if (!match) continue;
    const index = match.index ?? 0;
    const length = match[0].length;
    if (length > gpuMatchLength || (length === gpuMatchLength && index < gpuIndex)) {
      gpu = alias;
      gpuIndex = index;
      gpuMatchLength = length;
    }
  }

  const unknownGpuMatch = !gpu
    ? question.match(/\b((?:geforce\s+)?(?:rtx|gtx)\s*\d{3,4}(?:\s*(?:ti|super))?|(?:amd\s+)?(?:radeon\s+)?(?:rx|r)\s*\d{3,4}(?:\s*(?:xtx?|pro))?|(?:intel\s+)?arc\s+[a-z]?\d{3,4}|tesla\s+[a-z]\d{2,3}|quadro\s+[a-z0-9]+|(?:unknown|mystery)\s+(?:gpu|card))\b/i)
    : null;
  const unknownGpuModel = unknownGpuMatch ? unknownGpuMatch[1].replace(/\s+/g, " ").trim() : null;

  const engineSlugs = ENGINE_PATTERNS
    .filter((engine) => engine.pattern.test(normalized))
    .map((engine) => engine.slug);

  const systemRamMatch = normalized.match(/\b(\d+(?:\.\d+)?)\s*(?:gb|gib)\s*(?:of\s+)?(?:(?:lp)?ddr\s*\d+x?(?:\s*\d{4})?\s*)?(?:ram\b|system\s+(?:ram|memory)\b)/)
    ?? normalized.match(/\b(\d+(?:\.\d+)?)\s*(?:gb|gib)\s*(?:of\s+)?(?:lp)?ddr\s*\d+x?\b/)
    ?? normalized.match(/\bsystem\s+(?:ram|memory)(?:\s+of)?\s*(\d+(?:\.\d+)?)\s*(?:gb|gib)\b/);
  const systemRamGib = systemRamMatch ? Number(systemRamMatch[1]) : null;
  const ramSpec = parseRamSpec(normalized);
  const cpu = parseCpu(question);
  const { storageGib, storageType } = parseStorage(normalized);
  const os = parseOs(normalized);
  const targetModel = parseTargetModel(question);
  const parsedGpuCount = parseGpuCount(normalized);

  let vramGib: number | null = null;
  const explicitVramPatterns = [
    /\b(\d+(?:\.\d+)?)\s*(?:gb|gib)\s*vram\b/,
    /\bvram(?:\s+of)?\s*(\d+(?:\.\d+)?)\s*(?:gb|gib)?\b/,
  ];
  for (const pattern of explicitVramPatterns) {
    const match = normalized.match(pattern);
    if (match) {
      vramGib = Number(match[1]);
      break;
    }
  }

  // A GPU followed by "12 GB" is the common shorthand for its VRAM. Do not
  // mistake a DDR4/RAM or storage mention for VRAM.
  if ((gpu || unknownGpuModel) && vramGib === null) {
    const memoryMentions = [...normalized.matchAll(/\b(\d+(?:\.\d+)?)\s*(?:gb|gib)\b/g)];
    const unqualified = memoryMentions.find((match) => {
      const end = (match.index ?? 0) + match[0].length;
      const after = normalized.slice(end);
      const before = normalized.slice(0, match.index ?? 0);
      return !/^\s*(?:of\s+)?(?:(?:lp)?ddr\s*\d+x?|ram\b|system\s+(?:ram|memory)\b|nvme\b|ssd\b|hdd\b|storage\b|disk\b)/.test(after)
        && !/\bsystem\s+(?:ram|memory)\s*$/.test(before);
    });
    vramGib = unqualified ? Number(unqualified[1]) : null;
  }

  if (!gpu && !unknownGpuModel && vramGib === null && systemRamGib === null
    && /\b(?:gpu|vram|run|fit|models?|quants?|local|inference|hardware|abliterated|uncensored)\b/.test(normalized)) {
    const bareMemory = normalized.match(/\b(\d+(?:\.\d+)?)\s*(?:gb|gib)\b/);
    if (bareMemory) {
      const end = (bareMemory.index ?? 0) + bareMemory[0].length;
      if (!/^\s*(?:of\s+)?(?:(?:lp)?ddr\s*\d+x?|ram\b|system\s+(?:ram|memory)\b|nvme\b|ssd\b|hdd\b|storage\b|disk\b)/.test(normalized.slice(end))) {
        vramGib = Number(bareMemory[1]);
      }
    }
  }

  const onlyAbliterated = /\b(?:abliterated|uncensored)\b/.test(normalized)
    && !/\b(?:not|without|non)\s+(?:abliterated|uncensored)\b/.test(normalized);
  const contextTokens = contextFromQuestion(question);

  // Merge prior multi-turn hardwareContext when the follow-up provides missing
  // prerequisites (e.g. "Ryzen 9 9950X, 2TB NVMe, Ubuntu 24.04").
  const hasFollowUpSignal = Boolean(priorContext && (cpu || storageGib !== null || os || systemRamGib !== null || vramGib !== null || gpu || unknownGpuModel || targetModel || engineSlugs.length > 0));
  const mergedGpuModel = gpu?.label ?? (unknownGpuModel ?? (hasFollowUpSignal ? (priorContext?.gpuModel ?? null) : null));
  const mergedHardwareSlug = gpu?.slug ?? (unknownGpuModel ? null : (hasFollowUpSignal ? (priorContext?.hardwareSlug ?? null) : null));
  const mergedGpuCount = gpu ? parsedGpuCount : (hasFollowUpSignal ? (priorContext?.gpuCount ?? 1) : parsedGpuCount);
  const mergedVramGib = vramGib ?? (gpu || unknownGpuModel ? null : (hasFollowUpSignal ? (priorContext?.vramGib ?? null) : null));
  const mergedSystemRamGib = systemRamGib ?? (hasFollowUpSignal ? (priorContext?.systemRamGib ?? null) : null);
  const mergedRamSpec = ramSpec ?? (hasFollowUpSignal ? (priorContext?.ramSpec ?? null) : null);
  const mergedCpu = cpu ?? (hasFollowUpSignal ? (priorContext?.cpu ?? null) : null);
  const mergedStorageGib = storageGib ?? (hasFollowUpSignal ? (priorContext?.storageGib ?? null) : null);
  const mergedStorageType = storageType ?? (hasFollowUpSignal ? (priorContext?.storageType ?? null) : null);
  const mergedOs = os ?? (hasFollowUpSignal ? (priorContext?.os ?? null) : null);
  const mergedTargetModel = targetModel ?? (hasFollowUpSignal ? (priorContext?.targetModel ?? null) : null);
  const mergedContextTokens = contextTokens ?? (hasFollowUpSignal ? (priorContext?.contextTokens ?? null) : null);
  const mergedEngines = engineSlugs.length > 0 ? engineSlugs : (hasFollowUpSignal ? (priorContext?.engineSlugs ?? []) : []);
  const mergedAbliterated = onlyAbliterated || (hasFollowUpSignal ? Boolean(priorContext?.onlyAbliterated) : false);

  const hasHardwareSignal = Boolean(mergedGpuModel || mergedHardwareSlug || mergedVramGib !== null || mergedSystemRamGib !== null);
  if (!hasHardwareSignal && mergedEngines.length === 0) return null;
  const newsOnly = /\b(?:news|latest|headline|this week|today|yesterday)\b/.test(normalized);
  const engineSetup = /\b(?:setup|set up|compare|comparison|vs|how (?:do|can|to)|install|engine|backend|format|guide|run|use)\b/.test(normalized);
  if (!hasHardwareSignal && newsOnly && !engineSetup) return null;

  let kvQuant: "fp16" | "q8" | "fp8" = (hasFollowUpSignal && priorContext?.kvQuant) ? priorContext.kvQuant : "fp16";
  if (/\b(?:q8|fp8)\b/.test(normalized)) kvQuant = "q8";
  if (/\bfp16\b/.test(normalized)) kvQuant = "fp16";

  return {
    kind: !hasHardwareSignal && mergedEngines.length > 0 ? "engine" : "hardware",
    workload: detectRequestedWorkload(normalized),
    gpuModel: mergedGpuModel,
    hardwareSlug: mergedHardwareSlug,
    gpuCount: Math.max(1, Math.min(8, mergedGpuCount)),
    vramGib: mergedVramGib,
    systemRamGib: mergedSystemRamGib,
    ramSpec: mergedRamSpec,
    cpu: mergedCpu,
    storageGib: mergedStorageGib,
    storageType: mergedStorageType,
    os: mergedOs ?? impliedOsFromHardware(mergedHardwareSlug),
    targetModel: mergedTargetModel,
    unknownGpuModel,
    onlyAbliterated: mergedAbliterated,
    contextTokens: mergedContextTokens,
    minContext: mergedContextTokens ?? 0,
    engineSlugs: mergedEngines,
    kvQuant,
  };
}

function citationFor(
  table: "hardware_profiles" | "inference_engines" | "model_variants" | "verified_benchmarks" | "engine_hardware_compatibility",
  row: Record<string, unknown>,
  name: string,
): PublicCitation | null {
  const id = textValue(row.id);
  if (!id) return null;
  const sourceId = `engram:${table}:${id}`;
  return {
    sourceId,
    claimId: sourceId,
    sourceName: `${table}: ${name}`,
    sourceUrl: textValue(row.repo_url) || textValue(row.source_url) || undefined,
    sourceClassification: table === "engine_hardware_compatibility"
      ? "TRACE Engram compatibility matrix (migration-0084)"
      : "TRACE Engram Matrix (migration-0083)",
    observedAt: textValue(row.updated_at ?? row.measured_at) || undefined,
    publishedAt: textValue(row.updated_at ?? row.measured_at) || undefined,
  };
}

function uniqueCitations(citations: Array<PublicCitation | null>): PublicCitation[] {
  const byId = new Map<string, PublicCitation>();
  for (const citation of citations) {
    if (citation && !byId.has(citation.sourceId)) byId.set(citation.sourceId, citation);
  }
  return [...byId.values()];
}

function hardwareMatchesGpu(row: HardwareLike, gpu: GpuAlias): boolean {
  const keys = [row.slug, row.name].map((value) => compact(textValue(value)));
  return gpu.keys.some((key) => keys.some((candidate) => candidate === key || candidate.includes(key)));
}

function hardwareLabel(row: HardwareLike): string {
  return textValue(row.name, textValue(row.slug, textValue(row.id, "hardware profile")));
}

function engineLabel(row: EngineRow): string {
  return textValue(row.name, textValue(row.slug, textValue(row.id, "engine")));
}

function engineMatches(row: EngineRow, slug: string): boolean {
  const requested = ENGINE_PATTERNS.find((engine) => engine.slug === slug);
  const keys = (requested?.keys ?? [slug]).map(compact);
  const candidates = [row.slug, row.name, row.id].map((value) => compact(textValue(value)));
  return keys.some((key) => candidates.some((candidate) => candidate === key || candidate.includes(key)));
}

function engineDescription(row: EngineRow): string {
  const backends = jsonArray(row.supported_backends_json);
  const formats = jsonArray(row.supported_formats_json);
  const guide = textValue(row.setup_guide_slug);
  const notes = textValue(row.notes);
  return [
    `${engineLabel(row)} (${textValue(row.slug, textValue(row.id))})`,
    `supported backends: ${backends.length ? backends.join(", ") : "not stored"}`,
    `supported formats: ${formats.length ? formats.join(", ") : "not stored"}`,
    `setup guide: ${guide || "not stored"}`,
    notes ? `notes: ${notes}` : "",
  ].filter(Boolean).join("; ") + ".";
}

function benchmarkDescription(benchmarks: MeasuredBenchmark[]): string {
  if (!benchmarks.length) return "";
  const decodes = benchmarks.map((benchmark) => numberValue(benchmark.decode_tps)).filter((value) => value > 0);
  if (!decodes.length) return `verified benchmark rows: ${benchmarks.length}`;
  return `verified decode range: ${formatNumber(Math.min(...decodes))}–${formatNumber(Math.max(...decodes))} tok/s across ${benchmarks.length} benchmark row${benchmarks.length === 1 ? "" : "s"}`;
}

function intentToHardwareContext(intent: HardwareEngramIntent, resolvedVramGib: number | null): HardwareContext {
  return {
    gpuModel: intent.gpuModel,
    hardwareSlug: intent.hardwareSlug,
    gpuCount: intent.gpuCount,
    vramGib: resolvedVramGib ?? intent.vramGib,
    systemRamGib: intent.systemRamGib,
    ramSpec: intent.ramSpec,
    cpu: intent.cpu,
    storageGib: intent.storageGib,
    storageType: intent.storageType,
    os: intent.os,
    targetModel: intent.targetModel,
    contextTokens: intent.contextTokens,
    kvQuant: intent.kvQuant,
    onlyAbliterated: intent.onlyAbliterated,
    engineSlugs: intent.engineSlugs,
  };
}

function computeMissingPrerequisites(
  intent: HardwareEngramIntent,
  vramGib: number,
  recommendations: HardwareRecommendation[],
  targetModelRequested: string | null,
  targetModelFound: boolean,
): MissingPrerequisite[] {
  const missing: MissingPrerequisite[] = [];
  const topRec = recommendations[0];
  const needsRamOffload = Boolean(
    intent.systemRamGib !== null
    || (targetModelRequested && !targetModelFound)
    || (targetModelRequested && /deepseek\s*(?:v[34]|r1)|671b|405b|235b|120b|70b/i.test(targetModelRequested) && vramGib < 200),
  );
  const largeWeights = Boolean(
    (topRec && topRec.weightSizeGib >= 30)
    || (targetModelRequested && /deepseek\s*(?:v[34]|r1)|671b|405b|235b|120b|70b/i.test(targetModelRequested))
    || (targetModelRequested && !targetModelFound),
  );

  if (!intent.os) {
    missing.push({
      field: "os",
      reason: "OS determines CUDA/ROCm/Vulkan driver support, Linux-only engines (vLLM, Radiance, Strata, KTransformers, ik_llama.cpp), and Windows WDDM VRAM overhead.",
      question: "What operating system are you running (e.g. Ubuntu/Linux, Windows 11, or macOS)?",
    });
  }
  if (intent.systemRamGib === null) {
    missing.push({
      field: "ram",
      reason: "System RAM is required before recommending a model that spills layers or experts out of VRAM; offload options are shown only as conditional offers until RAM is known.",
      question: "How much system RAM do you have (e.g. 16 GB, 32 GB, or 64 GB DDR4/DDR5)?",
    });
  }
  if (needsRamOffload && !intent.cpu) {
    missing.push({
      field: "cpu",
      reason: "When model layers or MoE experts spill into system RAM, CPU architecture (AVX-512/AMX) and memory channel count (2-channel desktop vs 8/12-channel EPYC/Xeon) govern decode speed.",
      question: "Which CPU / platform do you have (e.g. Ryzen 9 9950X, Threadripper, Xeon, or EPYC)?",
    });
  }
  if (largeWeights && intent.storageGib === null) {
    missing.push({
      field: "storage",
      reason: "Frontier quantised models require 40–400+ GiB of free disk space and fast NVMe read throughput for initial weight loading and mmap.",
      question: "How much free storage do you have and is it NVMe SSD, SATA SSD, or HDD?",
    });
  }
  return missing;
}

function makePayload(
  intent: HardwareEngramIntent,
  answer: string,
  citations: PublicCitation[],
  hardware: HardwareLike | null,
  recommendations: HardwareRecommendation[],
  engines: EngineRow[],
  matchCount: number,
  freshest: string | null,
  caveats: string[] = [],
  missingPrerequisites: MissingPrerequisite[] = [],
  resolvedVramGib: number | null = null,
  conditionalRecommendations: HardwareRecommendation[] = [],
): DeterministicEngramAnswer {
  const claims = citations.slice(0, 12).map((citation, index) => ({
    text: citation.sourceName,
    evidenceSourceIds: [citation.sourceId],
    evidenceClaimIds: citation.claimId ? [citation.claimId] : [],
    claimId: citation.claimId ?? `engram-claim:${index}`,
    statement: citation.sourceName,
    relationship: "supports",
    citationAssertionIds: [],
  }));
  const sourceSummaries = citations.map((citation) => ({
    sourceId: citation.sourceId,
    sourceName: citation.sourceName,
    sourceRole: "engram_catalogue",
    summary: "Deterministic row from the migration-0083 Engram Matrix; no LLM generated this row.",
    materialClaims: [citation.sourceName],
    caveats: [],
    publishedAt: citation.publishedAt ?? null,
    retrievedAt: citation.observedAt ?? null,
  }));
  const boundedAnswer = answer.length <= 4000 ? answer : `${answer.slice(0, 3997)}...`;
  return {
    mode: "deterministic_engram",
    answer: boundedAnswer,
    evidenceMode: "knowledge",
    conclusionMode: missingPrerequisites.length > 0 ? "qualified_lean" : "supported",
    directAnswer: boundedAnswer,
    lean: null,
    whyLean: "No position lean is selected for a deterministic catalogue answer.",
    positions: [],
    sourceSummaries,
    keyPoints: answer.split("\n").filter((line) => line.trim()).slice(0, 10),
    claims,
    citations,
    confidence: missingPrerequisites.length > 0 ? "medium" : "medium",
    confidenceScore: null,
    confidenceReasons: [
      "The answer is derived directly from migration-0083 rows and the deterministic hardware estimator.",
      "Measured benchmarks are kept separate from estimated throughput ranges.",
    ],
    limitations: [
      "Estimated prefill/decode ranges are heuristics, not verified benchmark results.",
      "Compatibility depends on the selected engine backend and installed drivers.",
      ...caveats,
    ],
    unresolvedQuestions: missingPrerequisites.map((item) => item.question),
    freshestEvidenceAt: freshest,
    freshestObservedAt: freshest,
    hasMaterialDisagreement: false,
    disagreements: [],
    caveats: ["No paid LLM or provider call was made.", ...caveats],
    whatCouldChange: missingPrerequisites.length > 0
      ? `Providing ${missingPrerequisites.map((item) => item.field).join(", ")} will lock in compatibility and throughput estimates.`
      : "A newer Engram Matrix catalogue row or a verified benchmark could change this answer.",
    nonAnswer: false,
    matchCount,
    intent,
    hardware,
    recommendations,
    conditionalRecommendations,
    conditionalOffers: conditionalRecommendations,
    engines,
    hardwareContext: intentToHardwareContext(intent, resolvedVramGib),
    missingPrerequisites,
  };
}

async function tableNames(db: D1Database): Promise<Set<string> | null> {
  try {
    const result = await db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('hardware_profiles', 'inference_engines', 'model_variants', 'verified_benchmarks')",
    ).all<{ name: string }>();
    return new Set(result.results.map((row) => row.name));
  } catch {
    return null;
  }
}

async function allRows<T extends Record<string, unknown>>(db: D1Database, table: string): Promise<T[]> {
  const result = await db.prepare(`SELECT * FROM ${table}`).all<T>();
  return result.results;
}

async function optionalTableRows<T extends Record<string, unknown>>(db: D1Database, table: string): Promise<T[]> {
  try {
    const exists = await db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
    ).bind(table).first<{ name?: string }>();
    if (!exists?.name) return [];
    return (await db.prepare(`SELECT * FROM ${table}`).all<T>()).results;
  } catch {
    return [];
  }
}

function latestDate(rows: Array<Record<string, unknown>>): string {
  const minValidMs = Date.UTC(2020, 0, 1);
  const dates = rows
    .map((row) => textValue(row.updated_at ?? row.measured_at))
    .filter((value) => {
      if (!value) return false;
      const ms = Date.parse(value);
      return Number.isFinite(ms) && ms >= minValidMs;
    })
    .sort();
  return dates.at(-1) ?? new Date().toISOString();
}

function syntheticHardware(intent: HardwareEngramIntent, vramGib: number): HardwareLike {
  const gpu = GPU_ALIASES.find((alias) => alias.slug === intent.hardwareSlug);
  const arch = gpu?.arch ?? "unknown";
  return {
    id: undefined,
    slug: "custom",
    name: `${intent.gpuModel ?? "Custom hardware"} — ${formatNumber(vramGib)} GiB VRAM`,
    vendor: gpu ? "see GPU model" : "custom",
    arch,
    vram_gib: vramGib,
    vramGib,
    bandwidth_gbps: Math.max(50, vramGib * 30),
    bandwidthGbps: Math.max(50, vramGib * 30),
    notes: "No exact hardware_profiles row matched; estimates use a synthetic bandwidth profile.",
  };
}

function findEngineRowForSlug(engineRows: EngineRow[], slug: string | null | undefined): EngineRow | null {
  if (!slug) return null;
  const wanted = compact(slug);
  const exact = engineRows.find((row) =>
    [row.slug, row.id].some((value) => compact(textValue(value)) === wanted),
  );
  if (exact) return exact;
  return engineRows.find((row) => engineMatches(row, slug)) ?? null;
}

function engineSlugsEquivalent(left: string | null | undefined, right: string | null | undefined): boolean {
  if (!left || !right) return false;
  const compactLeft = compact(left);
  const compactRight = compact(right);
  if (compactLeft === compactRight) return true;
  return engineMatches({ slug: left }, right) || engineMatches({ slug: right }, left);
}

function stateBadge(state: RecommendationSupportState | undefined): string {
  return state === "unknown" || !state ? "[not confirmed]" : `[${stateLabel(state)}]`;
}

/**
 * Answer a recognised local-inference question from the Engram Matrix.
 * Missing 0083 tables, incomplete fixtures, and unrelated questions all return
 * null so the existing published-evidence path remains the fallback.
 */
export async function answerFromEngramMatrix(
  db: D1Database,
  question: string,
  priorContext?: HardwareContext | null,
): Promise<DeterministicEngramAnswer | null> {
  const intent = parseHardwareEngramIntent(question, priorContext);
  if (!intent) return null;
  const names = await tableNames(db);
  const required = ["hardware_profiles", "inference_engines", "model_variants", "verified_benchmarks"];
  if (!names || required.some((table) => !names.has(table))) return null;

  try {
    const [hardwareRows, engineRows, rawBenchmarkRows, compatibilityRows] = await Promise.all([
      allRows<HardwareLike & Record<string, unknown>>(db, "hardware_profiles"),
      allRows<EngineRow>(db, "inference_engines"),
      allRows<MeasuredBenchmark & Record<string, unknown>>(db, "verified_benchmarks"),
      optionalTableRows<CompatibilityRow>(db, "engine_hardware_compatibility"),
    ]);
    // Never expose internal private workstation benchmark IDs (workstation-*) on public answers.
    const benchmarkRows = rawBenchmarkRows.filter((row) => !textValue(row.id).toLowerCase().startsWith("workstation-"));
    engineRows.sort((left, right) => textValue(left.id).localeCompare(textValue(right.id)));
    benchmarkRows.sort((left, right) => textValue(left.id).localeCompare(textValue(right.id)));
    const engines = engineRows.filter((row) => intent.engineSlugs.some((slug) => engineMatches(row, slug)));
    const gpu = GPU_ALIASES.find((alias) => alias.slug === intent.hardwareSlug);
    hardwareRows.sort((left, right) => textValue(left.id).localeCompare(textValue(right.id)));
    let hardwareRow: (HardwareLike & Record<string, unknown>) | undefined;
    if (gpu) {
      const matches = hardwareRows.filter((row) => hardwareMatchesGpu(row, gpu));
      hardwareRow = (intent.vramGib !== null
        ? matches.find((row) => Math.abs(numberValue(row.vram_gib) - intent.vramGib!) < 0.001)
        : undefined) ?? matches[0];
    }

    const singleCardVram = intent.vramGib ?? (hardwareRow ? numberValue(hardwareRow.vram_gib) : null);
    const vramGib = singleCardVram !== null ? singleCardVram * intent.gpuCount : null;
    if (vramGib === null) {
      if (engines.length > 0) {
        // Engine-only questions are answered from engine metadata, without
        // inventing a hardware profile or asking the estimator for a VRAM value.
        const relevantBenchmarks = benchmarkRows.filter((row) => engines.some((engine) => engineMatches(engine, textValue(row.engine_slug))));
        const sections = engines.map(engineDescription);
        for (const engine of engines) {
          const measured = relevantBenchmarks.filter((row) => engineMatches(engine, textValue(row.engine_slug)));
          const description = benchmarkDescription(measured);
          if (description) sections.push(`${engineLabel(engine)}: ${description}.`);
        }
        if (!sections.length) return null;
        if (engines.length > 1) sections.push("Comparison is limited to stored engine metadata and verified benchmarks; no unmeasured performance claim is made.");
        const citations = uniqueCitations([
          ...engines.map((row) => citationFor("inference_engines", row, engineLabel(row))),
          ...relevantBenchmarks.map((row) => citationFor("verified_benchmarks", row, textValue(row.id, "benchmark"))),
        ]);
        return makePayload(
          intent,
          sections.join("\n\n"),
          citations,
          null,
          [],
          engines,
          engines.length,
          latestDate([...engines, ...relevantBenchmarks]),
        );
      }
      if (!intent.gpuModel && !intent.unknownGpuModel) return null;
      const missing = computeMissingPrerequisites(intent, 0, [], intent.targetModel, false);
      missing.unshift({
        field: "vram",
        reason: "GPU model and VRAM size determine which quantised models fit and which architecture compatibility rules apply.",
        question: "Which GPU model and how much VRAM does it have (e.g. RTX 3060 12 GB)?",
      });
      const answer = [
        `Hardware: ${intent.gpuModel ?? "unknown GPU"}; VRAM not specified.`,
        "No model recommendation is made until the GPU model and VRAM are known.",
        "Missing information needed to lock in an exact verdict:\n" + missing.map((item) => `- ${item.question} (${item.reason})`).join("\n"),
      ].join("\n\n");
      return makePayload(
        intent,
        answer,
        [],
        null,
        [],
        [],
        1,
        new Date().toISOString(),
        [],
        missing,
        null,
      );
    }

    const arch = hardwareRow
      ? textValue(hardwareRow.arch, "unknown")
      : gpu?.arch ?? "unknown";
    const systemRamKnown = intent.systemRamGib !== null;
    const UNKNOWN_RAM_ESTIMATE_GIB = 2048;
    const systemRamEstimate = intent.systemRamGib ?? UNKNOWN_RAM_ESTIMATE_GIB;
    let packet: HardwareRecommendationPacket;
    try {
      packet = await recommendForHardware(db, {
        vramGib,
        systemRamGib: systemRamEstimate,
        arch,
        includeAbliterated: intent.onlyAbliterated,
        onlyAbliterated: intent.onlyAbliterated,
        minContext: intent.minContext,
        contextTokens: intent.contextTokens ?? undefined,
        kvQuant: intent.kvQuant,
        limit: 150,
      });
    } catch {
      return null;
    }

    const hardware: HardwareLike = hardwareRow
      ? { ...hardwareRow, vram_gib: vramGib, vramGib }
      : syntheticHardware(intent, vramGib);
    const hardwareSlug = textValue(hardwareRow?.slug, textValue(hardware.slug, "custom"));

    const engineInfos: EngineInfo[] = engineRows.map((row) => toEngineInfo(row));
    const requestedActualSlugs = intent.engineSlugs.map((slug) => {
      const row = findEngineRowForSlug(engineRows, slug);
      return row ? textValue(row.slug, textValue(row.id)) : null;
    }).filter((slug): slug is string => Boolean(slug));

    const ENGINE_SUPPORTED_PATTERNS: Record<string, RegExp> = {
      "maya": /deepseek-v4|glm-5|hy4-flash|qwen 3\.8|qwen 4|nemochonk/i,
      "project-maya": /deepseek-v4|glm-5|hy4-flash|qwen 3\.8|qwen 4|nemochonk/i,
      "strata": /qwen 3\.8|qwen 4|qwen 3\.5|qwen 3|nemochonk|deepseek-v4|deepseek v3|glm-5|glm-4\.5|minimax|mimo/i,
      "basalt": /qwen 3\.8|qwen 4|qwen 3|deepseek-v4|glm-5/i,
      "radiance": /qwen 3\.8|qwen 4|qwen 3|nemochonk|deepseek-v4|gemma 4|glm-5/i,
    };

    const isNonLlmVariant = (rec: HardwareRecommendation): boolean => {
      const tags = String(rec.variant.tags_json ?? "").toLowerCase();
      const label = `${rec.displayName} ${String(rec.variant.model_family ?? "")} ${rec.modelVariantId}`.toLowerCase();
      return /(?:tts|asr|audio|speech|voice|embedding|reranker|image-gen|video-gen|3d-gen|ocr)/.test(tags)
        || /\b(?:tts|kokoro|pockettts|chatterbox|orpheus|omnivoice|parakeet|whisper|embed|bge-m3|flux|sdxl|wan 2|ltx-|hunyuan3d|z-image|ace-step|glm-ocr)\b/.test(label);
    };

    // Refit every candidate against the exact cited hardware profile and the
    // context length the estimator will use. Unknown RAM is estimated with a
    // large offload budget so conditional offers can state their RAM need,
    // but such offers are never promoted to main picks.
    let candidates: HardwareRecommendation[] = packet.recommendations.flatMap((rec) => {
      const estimate = estimateFitAndSpeed(hardware, rec.variant, {
        systemRamGib: systemRamEstimate,
        contextTokens: rec.contextTokens,
        kvQuant: intent.kvQuant,
      });
      if (estimate.fit === "too_large") return [];
      return [{
        ...rec,
        fit: estimate.fit,
        fitClass: estimate.fit,
        classification: estimate.fit,
        kvCacheGib: estimate.kvCacheGib,
        vramRequiredGib: estimate.vramRequiredGib,
        ramRequiredGib: estimate.ramRequiredGib,
        decodeTpsRange: estimate.decodeTpsRange,
        prefillTpsRange: estimate.prefillTpsRange,
        warnings: estimate.warnings,
        contextTokens: estimate.contextTokens,
        estimate,
        measuredBenchmark: null,
        measuredBenchmarks: [],
        measured: null,
        benchmarks: [],
        measuredDecodeTps: null,
        measuredPrefillTps: null,
      }];
    });

    candidates = candidates.filter((recommendation) => {
      if (String(recommendation.quantFormat ?? "").toLowerCase() === "candidate") return false;
      if (intent.onlyAbliterated && !recommendation.isAbliterated) return false;
      // Modality filtering: never recommend TTS/embeddings/image models for coding or general LLM questions
      if (!intent.targetModel) {
        const nonLlm = isNonLlmVariant(recommendation);
        if ((intent.workload === "llm" || intent.workload === "coding") && nonLlm) return false;
        if (intent.workload === "audio" && !/(?:tts|asr|audio|speech|voice|kokoro|pockettts|chatterbox|orpheus|omnivoice|parakeet|whisper)/i.test(`${recommendation.displayName} ${String(recommendation.variant.tags_json ?? "")}`)) return false;
        if (intent.workload === "embedding" && !/(?:embed|rerank|bge)/i.test(`${recommendation.displayName} ${String(recommendation.variant.tags_json ?? "")}`)) return false;
        if (intent.workload === "creative" && !/(?:image-gen|video-gen|3d-gen|flux|sdxl|wan 2|ltx|hunyuan|z-image)/i.test(`${recommendation.displayName} ${String(recommendation.variant.tags_json ?? "")}`)) return false;
        if (intent.workload === "vlm" && !/(?:vlm|vision|ocr|gemma 4|muse-glimmer|qwen.*vl)/i.test(`${recommendation.displayName} ${String(recommendation.variant.tags_json ?? "")}`)) return false;
      }
      if (intent.engineSlugs.length) {
        const engineSlug = recommendation.engineSlug;
        const modelLabel = `${recommendation.displayName} ${String(recommendation.variant.model_family ?? "")} ${recommendation.modelVariantId}`;
        const matchesDirect = engineSlug
          ? intent.engineSlugs.some((slug) => engineSlugsEquivalent(engineSlug, slug))
          : false;
        const matchesFamily = intent.engineSlugs.some((slug) => {
          const pattern = ENGINE_SUPPORTED_PATTERNS[slug];
          return Boolean(pattern && pattern.test(modelLabel));
        });
        const requestedHasPattern = intent.engineSlugs.some((slug) => Boolean(ENGINE_SUPPORTED_PATTERNS[slug]));
        if (requestedHasPattern && !matchesDirect && !matchesFamily) return false;
      }
      return true;
    });

    // Filter BEFORE ranking: architecture, quant format, engine, OS and fit
    // compatibility are resolved here. Unsupported candidates are dropped.
    const evaluated: HardwareRecommendation[] = [];
    for (const recommendation of candidates) {
      if (intent.engineSlugs.length && requestedActualSlugs.length === 0) continue;
      const preferredRow = findEngineRowForSlug(engineRows, recommendation.engineSlug);
      const preferredSlug = preferredRow ? textValue(preferredRow.slug, textValue(preferredRow.id)) : null;
      const resolution = resolveBestEngine({
        hardware,
        arch,
        variant: recommendation.variant,
        engines: engineInfos,
        compatRows: compatibilityRows,
        os: intent.os,
        fit: recommendation.fit,
        contextTokens: recommendation.contextTokens,
        requestedEngineSlugs: intent.engineSlugs.length ? requestedActualSlugs : null,
        preferredEngineSlug: intent.engineSlugs.length ? null : preferredSlug,
      });
      if (!resolution) continue;
      const selectedEngine = resolution.engine;
      const evaluation = resolution.evaluation;
      const matchingBench = benchmarkRows.filter((row) =>
        row.hardware_slug === hardwareSlug
        && row.model_variant_id === recommendation.modelVariantId
        && Number(row.context_tokens) === recommendation.contextTokens
        && engineSlugsEquivalent(textValue(row.engine_slug), selectedEngine.slug),
      ).sort((left, right) =>
        Number(right.context_tokens ?? 0) - Number(left.context_tokens ?? 0)
        || String(right.measured_at ?? "").localeCompare(String(left.measured_at ?? "")),
      );
      const measured = matchingBench[0] ?? null;
      const isConditional = !systemRamKnown && recommendation.fit !== "full_vram";
      const requiredSystemRamGib = isConditional
        ? Math.max(8, Math.ceil(recommendation.ramRequiredGib + 4))
        : undefined;
      let recipe = evaluation.recipe;
      if (isConditional) recipe = null;
      if (recipe && recipe.contextTokens !== recommendation.contextTokens) {
        recipe = { ...recipe, contextTokens: recommendation.contextTokens };
      }
      const state = evaluation.state;
      evaluated.push({
        ...recommendation,
        engineSlug: selectedEngine.slug,
        engine: selectedEngine.row,
        state,
        compatibilityState: state,
        stateLabel: stateLabel(state),
        recipe,
        launchRecipe: recipe,
        conditional: isConditional,
        mainPick: !isConditional,
        requiredSystemRamGib,
        conditionalMessage: isConditional && requiredSystemRamGib !== undefined
          ? `if you have ${requiredSystemRamGib} GB of RAM, ${recommendation.displayName} can run with MoE RAM offload.`
          : undefined,
        decodeTpsSource: measured && numberValue(measured.decode_tps) > 0 ? "measured" : "estimated",
        compatibilityRoute: compatibilityReason(evaluation.route),
        measuredBenchmark: measured,
        measuredBenchmarks: matchingBench,
        measured,
        benchmarks: matchingBench,
        measuredDecodeTps: measured?.decode_tps ?? null,
        measuredPrefillTps: measured?.prefill_tps ?? null,
      });
    }

    // Check if the user asked about a specific target model (e.g. "DeepSeek V4.1" or "Qwen Flash Next")
    let targetModelMatched = false;
    let compatible = evaluated;
    if (intent.targetModel) {
      const targetCompact = compact(intent.targetModel);
      const targetTokens = normalize(intent.targetModel).split(" ").filter((t) => t.length >= 2);
      const exactMatches = compatible.filter((rec) => {
        const hayCompact = compact(`${rec.displayName} ${rec.modelVariantId}`);
        if (hayCompact.includes(targetCompact)) return true;
        const hayNorm = normalize(`${rec.displayName} ${rec.modelVariantId}`);
        return targetTokens.length >= 2 && targetTokens.every((tok) => hayNorm.includes(tok));
      });
      if (exactMatches.length > 0) {
        targetModelMatched = true;
        compatible = exactMatches;
      }
    }

    // An abliterated-only "fit in VRAM" request is deliberately a full-VRAM
    // answer; MoE spill is called out separately for general hardware queries.
    if (intent.onlyAbliterated) compatible = compatible.filter((recommendation) => recommendation.fit === "full_vram");

    // Rank modern 2026 quantized LLMs by capability & recency (not by smallest 82M tok/s),
    // while keeping a balanced mix of full-VRAM and MoE RAM-offload picks.
    const modelRankScore = (rec: HardwareRecommendation): number => {
      const label = `${rec.displayName} ${String(rec.variant.model_family ?? "")}`;
      const isQuant = String(rec.quantFormat ?? "").toLowerCase() !== "standard" ? 1 : 0;
      const recency = /nemochonk|muse-glimmer-1\.5|deepseek-v4\.1|glm-5\.3|hy4-flash|qwen 3\.8|qwen 4/i.test(label)
        ? 5000
        : /gemma 4|qwen 3\.6|qwen 3\.5|glm-5\.1|kimi k2\.5|minimax m2\.7|mimo-v2/i.test(label)
          ? 3500
          : /gpt-oss|kimi k2|glm-4\.5|qwen 3|llama 4|devstral|magistral/i.test(label)
            ? 1500
            : 0;
      const codingBoost = intent.workload === "coding" && /coder|qwen 3\.8|qwen 4|deepseek|glm-5|devstral|nemochonk|minimax/i.test(label) ? 1200 : 0;
      const measuredBoost = rec.measuredBenchmark ? 400 : 0;
      const params = numberValue(rec.variant.total_params_b, rec.weightSizeGib);
      return isQuant * 10000 + recency + codingBoost + measuredBoost + params;
    };
    const sortByStateAndScore = (list: HardwareRecommendation[]): HardwareRecommendation[] =>
      [...list].sort((left, right) =>
        stateRank(right.state) - stateRank(left.state)
        || modelRankScore(right) - modelRankScore(left),
      );

    const mainCandidates = compatible.filter((recommendation) => !recommendation.conditional);
    const conditionalCandidates = compatible.filter((recommendation) => recommendation.conditional);
    const fullVramRecs = sortByStateAndScore(mainCandidates.filter((rec) => rec.fit === "full_vram"));
    const moeRamRecs = sortByStateAndScore(mainCandidates.filter((rec) => rec.fit !== "full_vram"));

    let selected: HardwareRecommendation[];
    if (targetModelMatched || intent.onlyAbliterated) {
      selected = [...fullVramRecs, ...moeRamRecs].slice(0, 5);
    } else if (fullVramRecs.length > 0 && moeRamRecs.length > 0) {
      selected = [...fullVramRecs.slice(0, 3), ...moeRamRecs.slice(0, 2)];
    } else {
      selected = [...fullVramRecs, ...moeRamRecs].slice(0, 5);
    }
    // Unknown-compatibility entries always follow confirmed entries.
    selected = [...selected.filter((rec) => rec.state !== "unknown"), ...selected.filter((rec) => rec.state === "unknown")];
    let recommendations = selected.map((rec, index) => ({ ...rec, rank: index + 1 }));
    let conditionalRecommendations = [...conditionalCandidates]
      .sort((left, right) =>
        stateRank(right.state) - stateRank(left.state)
        || (left.requiredSystemRamGib ?? Number.POSITIVE_INFINITY) - (right.requiredSystemRamGib ?? Number.POSITIVE_INFINITY)
        || modelRankScore(right) - modelRankScore(left),
      )
      .slice(0, 3)
      .map((rec, index) => ({ ...rec, rank: index + 1 }));

    const missingPrerequisites = computeMissingPrerequisites(intent, vramGib, recommendations, intent.targetModel, targetModelMatched);

    const hardwareCitation = hardwareRow ? citationFor("hardware_profiles", hardwareRow, hardwareLabel(hardwareRow)) : null;
    const allRecommendationList = [...recommendations, ...conditionalRecommendations];
    const recommendationCitations = allRecommendationList.flatMap((recommendation) => [
      citationFor("model_variants", recommendation.variant, recommendation.displayName),
      recommendation.engine ? citationFor("inference_engines", recommendation.engine, engineLabel(recommendation.engine)) : null,
      recommendation.measuredBenchmark
        ? citationFor("verified_benchmarks", recommendation.measuredBenchmark, textValue(recommendation.measuredBenchmark.id, "benchmark"))
        : null,
    ]);
    const routeRows = allRecommendationList.map((recommendation) => {
      const id = textValue(recommendation.compatibilityRoute?.id);
      return id ? compatibilityRows.find((row) => textValue(row.id) === id) ?? null : null;
    }).filter((row): row is CompatibilityRow => Boolean(row));
    const compatibilityCitations = routeRows.map((row) => citationFor(
      "engine_hardware_compatibility",
      row,
      `${textValue(row.engine_slug, "engine")} on ${textValue(row.hardware_arch, "hardware")}`,
    ));
    const citations = uniqueCitations([
      hardwareCitation,
      ...recommendationCitations,
      ...compatibilityCitations,
      ...engines.map((row) => citationFor("inference_engines", row, engineLabel(row))),
    ]);

    const sections: string[] = [];
    const bandwidth = numberValue(hardware.bandwidth_gbps ?? hardware.bandwidthGbps);
    const hardwareNotes = textValue(hardware.notes);
    sections.push([
      `Hardware: ${intent.gpuCount > 1 ? `${intent.gpuCount}x ` : ""}${hardwareLabel(hardware)}`,
      `${formatNumber(numberValue(hardware.vram_gib ?? hardware.vramGib, vramGib))} GiB VRAM${intent.gpuCount > 1 ? " combined" : ""}`,
      bandwidth > 0 ? `${formatNumber(bandwidth)} GB/s bandwidth` : "bandwidth not stored",
      `architecture ${textValue(hardware.arch, "unknown")}`,
      hardwareNotes ? `notes: ${hardwareNotes}` : "",
      intent.systemRamGib !== null ? `system RAM: ${formatNumber(intent.systemRamGib)} GiB${intent.ramSpec ? ` ${intent.ramSpec}` : ""}` : "",
      intent.cpu ? `CPU: ${intent.cpu}` : "",
      intent.storageGib !== null ? `storage: ${formatNumber(intent.storageGib)} GiB${intent.storageType ? ` ${intent.storageType}` : ""}` : "",
      intent.os ? `OS: ${intent.os}` : "",
    ].filter(Boolean).join("; ") + ".");

    if (intent.targetModel && !targetModelMatched) {
      sections.push(`Target model check: "${intent.targetModel}" is not yet verified in the TRACE Engram Matrix. Showing the closest verified models that fit your memory envelope; do not assume unverified model weights will fit without checking exact parameter count and quant size.`);
    }

    const describeRecommendation = (recommendation: HardwareRecommendation): string => {
      const fitLabel = recommendation.fit === "full_vram" ? "full VRAM" : recommendation.fit === "moe_ram_offload" ? "MoE RAM offload" : recommendation.fit;
      const abliterated = recommendation.isAbliterated ? " [ABLITERATED]" : "";
      const measured = recommendation.measuredBenchmark;
      const measuredDecode = measured ? numberValue(measured.decode_tps) : 0;
      const measuredPrefill = measured ? numberValue(measured.prefill_tps) : 0;
      const speed = [
        measuredDecode > 0
          ? `measured decode ${formatNumber(measuredDecode)} tok/s`
          : `estimated decode ${formatRange(recommendation.decodeTpsRange)} tok/s`,
        measuredPrefill > 0
          ? `measured prefill ${formatNumber(measuredPrefill)} tok/s`
          : recommendation.prefillTpsRange ? `estimated prefill ${formatRange(recommendation.prefillTpsRange)} tok/s` : "",
        `at ${formatNumber(recommendation.contextTokens)} context`,
      ].filter(Boolean).join("; ");
      const guide = recommendation.engine ? textValue(recommendation.engine.setup_guide_slug) : "";
      const quantSuffix = recommendation.quantFormat && !recommendation.displayName.toLowerCase().includes(recommendation.quantFormat.toLowerCase())
        ? ` ${recommendation.quantFormat}`
        : "";
      return [
        `${recommendation.rank}. ${recommendation.displayName}${quantSuffix}${abliterated} ${stateBadge(recommendation.state)}`,
        `${fitLabel}; weights ${formatNumber(recommendation.weightSizeGib)} GiB`,
        `recommended engine: ${recommendation.engineSlug ?? "not stored"}`,
        speed,
        guide ? `guide: ${guide}` : "",
        recommendation.ramRequiredGib > 0 ? `system-RAM spill: approximately ${formatNumber(recommendation.ramRequiredGib)} GiB` : "",
      ].filter(Boolean).join("; ") + ".";
    };

    if (!recommendations.length && !conditionalRecommendations.length) {
      sections.push("No stored model variant fits the requested constraints. Try a larger memory budget, a different context requirement, or a different engine.");
    } else if (recommendations.length) {
      const confirmed = recommendations.filter((rec) => rec.state !== "unknown");
      const notConfirmed = recommendations.filter((rec) => rec.state === "unknown");
      if (confirmed.length > 0) {
        sections.push("Top matching models and quants:\n" + confirmed.map(describeRecommendation).join("\n"));
      }
      if (notConfirmed.length > 0) {
        sections.push("Not confirmed — compatibility has not been verified for this hardware:\n" + notConfirmed.map(describeRecommendation).join("\n"));
      }
    } else {
      sections.push("No model fits fully in VRAM for these constraints; conditional RAM-offload options are shown below.");
    }

    if (conditionalRecommendations.length) {
      const conditionalLines = conditionalRecommendations.map((recommendation) => {
        const requiredRam = recommendation.requiredSystemRamGib
          ?? Math.max(8, Math.ceil(recommendation.ramRequiredGib + 4));
        const quantSuffix = recommendation.quantFormat && !recommendation.displayName.toLowerCase().includes(recommendation.quantFormat.toLowerCase())
          ? ` ${recommendation.quantFormat}`
          : "";
        const abliterated = recommendation.isAbliterated ? " [ABLITERATED]" : "";
        const measuredDecode = recommendation.measuredBenchmark ? numberValue(recommendation.measuredBenchmark.decode_tps) : 0;
        const decodeText = measuredDecode > 0
          ? `measured decode ${formatNumber(measuredDecode)} tok/s`
          : `estimated decode ${formatRange(recommendation.decodeTpsRange)} tok/s`;
        return `- Conditional offer — if you have ${requiredRam} GB of RAM: ${recommendation.displayName}${quantSuffix}${abliterated} ${stateBadge(recommendation.state)}; MoE RAM offload; weights ${formatNumber(recommendation.weightSizeGib)} GiB; recommended engine: ${recommendation.engineSlug ?? "not stored"}; ${decodeText} at ${formatNumber(recommendation.contextTokens)} context; system-RAM spill approximately ${formatNumber(recommendation.ramRequiredGib)} GiB.`;
      });
      sections.push([
        "Conditional RAM-offload options (not main picks until system RAM is known):",
        ...conditionalLines,
        "Provide your system RAM to turn one of these into a confirmed pick.",
      ].join("\n"));
    }

    if (missingPrerequisites.length > 0) {
      sections.push(
        "Missing information needed to lock in an exact verdict:\n"
        + missingPrerequisites.map((item) => `- ${item.question} (${item.reason})`).join("\n"),
      );
    }

    const recipeRec = recommendations.find((recommendation) => recommendation.recipe && recommendation.recipe.contextTokens === recommendation.contextTokens)
      ?? null;
    if (recipeRec?.recipe) {
      const recipe = recipeRec.recipe;
      const recipeState = recipeRec.state ?? recipe.state;
      const recipeStateText = recipeState === "unknown" ? "not confirmed" : stateLabel(recipeState);
      sections.push([
        `Launch Recipe (${recipeStateText} — for ${recipe.osLabel}${recipe.osKnown ? "" : ", OS not specified"} / ${recipe.backend}):`,
        `Engine: ${recipe.engineSlug}${recipe.minVersion ? ` (min version: ${recipe.minVersion})` : ""}`,
        `Recipe OS: ${recipe.osLabel}${recipe.osKnown ? "" : ` (you did not specify an OS; this recipe is for ${recipe.osLabel})`}`,
        `Context: ${formatNumber(recipe.contextTokens)} tokens (matches the estimate above)`,
        recipe.installHint ? `Install: ${recipe.installHint}` : "",
        recipe.command ? `Launch: ${recipe.command}` : "",
        recipe.notes ? `Route notes: ${recipe.notes}` : "",
      ].filter(Boolean).join("\n"));
    }

    if (engines.length) sections.push(`Engine setup notes:\n${engines.map(engineDescription).join("\n")}`);
    const warnings = [...new Set([...recommendations, ...conditionalRecommendations].flatMap((recommendation) => recommendation.warnings ?? []))];
    sections.push("Estimates use weights plus a deterministic KV-cache heuristic; measured tok/s values, when present, come from verified benchmark records and are labelled separately from estimates.");
    if (warnings.length) sections.push(`Compatibility notes: ${warnings.join(" ")}`);

    const matchCount = (hardwareRow ? 1 : 0) + recommendations.length + conditionalRecommendations.length + engines.length;
    if (matchCount === 0) return null;
    const freshestRows = [
      hardwareRow,
      ...allRecommendationList.map((recommendation) => recommendation.variant),
      ...engines,
      ...allRecommendationList.map((recommendation) => recommendation.measuredBenchmark).filter((row): row is MeasuredBenchmark => Boolean(row)),
      ...routeRows,
    ].filter((row): row is Record<string, unknown> => Boolean(row));
    return makePayload(
      intent,
      sections.join("\n\n"),
      citations,
      hardware,
      recommendations,
      engines,
      matchCount,
      latestDate(freshestRows),
      warnings,
      missingPrerequisites,
      vramGib,
      conditionalRecommendations,
    );
  } catch {
    // A partial or older D1 fixture must degrade to the normal Ask TRACE path,
    // never to a provider call or a partially fabricated Engram answer.
    return null;
  }
}
