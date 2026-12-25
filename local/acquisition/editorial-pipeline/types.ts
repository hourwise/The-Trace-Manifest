export interface VerbatimClaim {
  claim_id: string;
  source_label: string;
  source_url: string;
  published_at?: string | null;
  quote: string;
  numbers?: string[];
  dates?: string[];
  qualifiers?: string[];
  claim_kind?: "vendor_claim" | "primary_artifact" | "independent_measurement" | "community_report" | "licence_or_config";
}

export interface EngramBriefingRow {
  row_id: string;
  table:
    | "hardware_profiles"
    | "model_variants"
    | "inference_engines"
    | "engine_hardware_compatibility"
    | "openevals_leaderboard"
    | "knowledge_documents"
    | "technical_records"
    | "story_clusters";
  date: string;
  source: string;
  verbatim_text: string;
  relevance_hint?: string;
}

export interface EngramFeedbackProposal {
  proposal_id: string;
  origin_story_id: string;
  origin_story_db_id?: number | null;
  origin_url: string;
  origin_headline: string;
  target_table: "model_variants" | "inference_engines" | "hardware_profiles";
  action: "add" | "update";
  proposed_id: string;
  proposed_fields: Record<string, string | number | boolean | null>;
  evidence_quote: string;
  source_url: string;
  hop_count: number;
  created_at: string;
}

export interface TraceBriefingPacket {
  schema_version: "trace-briefing-packet-v1";
  packet_id: string;
  created_at: string;
  hop_count?: number;
  update_of_story_id?: number | null;
  story_db_id?: number | null;
  stage1_producer?: {
    model: string;
    endpoint: string;
    retrieval_mode: "recall_first" | "synthetic";
  };
  story: {
    story_id: string;
    headline: string;
    canonical_url: string;
    published_at?: string | null;
    source_name: string;
    source_domain?: string;
    source_class:
      | "vendor_official"
      | "primary_research"
      | "primary_technical"
      | "independent_press"
      | "community_reported"
      | "external_source";
    topic: "models" | "hardware" | "engines" | "security" | "research" | "agents" | "policy" | "general";
    supporting_urls?: string[];
  };
  verbatim_claims: VerbatimClaim[];
  engram_rows: EngramBriefingRow[];
  missing_evidence_flags: string[];
}

export interface GlimmerAssessmentTelemetry {
  packet_id: string;
  story_id: string;
  model: string;
  endpoint: string;
  reasoning_effort: "high";
  started_at: string;
  completed_at: string;
  elapsed_s: number;
  prompt_tokens: number;
  completion_tokens: number;
  reasoning_chars: number;
  final_chars: number;
  prefill_tps: number | null;
  decode_tps: number | null;
  headings_valid: boolean;
  missing_headings: string[];
  cited_engram_ids: string[];
  contradiction_flagged: boolean;
  status: "ok" | "failed";
  error?: string;
}
