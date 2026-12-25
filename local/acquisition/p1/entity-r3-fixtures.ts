// Evaluation annotations are kept outside all model requests. All strings below
// must resolve to exact spans of unchanged recorded primary-source documents.
import {readFileSync} from 'node:fs';
import {canonical,sha256,validateDocument} from '../core.ts';
import type {Document} from '../core.ts';
import type {Bullet} from '../extract.ts';
import {ENTITY_CONTRACT,validateEntityInput} from './entity-r1.ts';
import type {EntityInput,EntityKind,AllowedRelationship} from './entity-r1.ts';
import {ownedCapabilityCase,softwareMentionCase,unownedCapabilityCase} from './entity-r1-fixtures.ts';

export interface EvalCase {
 id:string;category:string;question:string;document:Document;input:EntityInput|null;
 expected:AllowedRelationship[];resolution:'metadata'|'candidate'|'unresolved'|'unsupported_contract';
 metadata?:{field:string;value:unknown};note:string;live:boolean;
}
export function recordedDocuments():Document[]{
 return ['recorded.json','p1-historical.json'].flatMap(f=>JSON.parse(readFileSync(new URL(`../fixtures/${f}`,import.meta.url),'utf8')).documents);
}
export function exactSpan(body:string,quote:string,from=0):Bullet {
 const start=body.indexOf(quote,from);if(start<0)throw new Error(`Recorded source span missing: ${quote}`);
 return {quote,start,end:start+quote.length};
}
export function evaluationCases():EvalCase[]{
 const docs=recordedDocuments();for(const d of docs)validateDocument(d);
 const doc=(source:string,path:string):Document=>{const d=docs.find(d=>d.source_id===source&&d.path===path);if(!d)throw new Error('Missing recorded document');return d;};
 const tf=doc('github:huggingface/transformers','release/414095490'),old=doc('github:huggingface/transformers','release/127680127');
 const oll=doc('github:ollama/ollama','release/421968618'),vllm=doc('github:vllm-project/vllm','release/416285351');
 const body=(d:Document):string=>JSON.parse(d.body).body;
 const section=(d:Document,from:string,until:string):Bullet=>{
  const b=body(d),start=b.indexOf(from),end=b.indexOf(until,start+from.length);
  if(start<0||end<start)throw new Error('Missing bounded recorded section');return {start,end,quote:b.slice(start,end)};
 };
 const result:EvalCase[]=[];
 const meta=(id:string,category:string,d:Document,field:string,value:unknown,note:string):void=>{
  result.push({id,category,question:`Read recorded ${field}`,document:d,input:null,expected:[],resolution:'metadata',metadata:{field,value},note,live:false});
 };
 meta('release-history','historical model/software release distinction',old,'tag_name','v4.35.0','Software release tag, not a model release.');
 const hf=doc('huggingface:Qwen/Qwen3.5-9B','model'),quant=doc('huggingface:unsloth/Qwen3.5-9B-GGUF','model');
 meta('base-checkpoint','model lineage',quant,'base_model',['Qwen/Qwen3.5-9B'],'Recorded card linkage is advertised metadata, not verified execution.');
 meta('pipeline-modality','vision modality',hf,'pipeline_tag','image-text-to-text','Structured task label; no empirical suitability inference.');
 meta('quantised-filename','quantisation / artefact',doc('huggingface:unsloth/Qwen3.5-9B-GGUF','tree'),'path','Qwen3.5-9B-Q4_K_M.gguf','Filename is artefact metadata, not universal runtime compatibility.');
 const gguf=doc('huggingface:unsloth/Qwen3.5-9B-GGUF','Qwen3.5-9B-Q4_K_M.gguf');
 const architecture=JSON.parse(gguf.body).header.facts.find((f:any)=>f.key==='general.architecture');
 if(!architecture)throw new Error('Recorded bounded GGUF architecture missing');
 meta('gguf-architecture','bounded GGUF',gguf,architecture.key,architecture.value,'No model weights downloaded.');
 const add=(id:string,category:string,question:string,input:EntityInput,resolution:EvalCase['resolution'],expected:AllowedRelationship[],note:string,live=false):void=>{
  validateEntityInput(input);result.push({id,category,question,document:input.document,input,resolution,expected,note,live});
 };
 const owned=ownedCapabilityCase(),mention=softwareMentionCase();
 add('r2-task-list','speech / historical family','Which model owns the listed speech translation task?',owned,'candidate',owned.allowed_relationships,'R2 has one supplied tuple and an explicit heading/list owner; deterministic control.');
 add('software-mention','software project','Which supplied software project is mentioned?',mention,'candidate',mention.allowed_relationships,'Mention is not a capability, model identity or relationship verification.');
 add('missing-owner','missing context','Identify the owner of the task without outside knowledge.',unownedCapabilityCase(),'unresolved',[],'Do not infer the owner from the source repository.');
 // Local reviewed refs and kind assignments are evaluation annotations. The
 // source supplies aliases, not canonical IDs. Cross-products are hypotheses:
 // deliberately include source-grounded but factually wrong ownership choices.
 type BindingSpec=[string,EntityKind,string];
 const typed=(id:string,category:string,question:string,d:Document,context:Bullet,evidence:Bullet,
   subjects:BindingSpec[],objects:BindingSpec[],gold:string[],note:string):void=>{
  const b=body(d),specs=[...subjects,...objects],bindings=specs.map(([ref,kind,alias])=>({ref:`eval:${ref}`,kind,canonical_id:null,aliases:[exactSpan(b,alias,context.start)]}));
  const allowed_relationships=subjects.flatMap(([s])=>objects.map(([o])=>({subject_ref:`eval:${s}`,relation:'supports_capability' as const,object_ref:`eval:${o}`})));
  const input:EntityInput={schema_version:ENTITY_CONTRACT,document:d,context,evidence,bindings,allowed_relationships};
  const expected=allowed_relationships.filter(r=>gold.includes(`${r.subject_ref.slice(5)}/${r.object_ref!.slice(5)}`));
  if(expected.length!==gold.length)throw new Error('Invalid gold annotation');
  add(id,category,question,input,gold.length?'candidate':'unresolved',expected,note,true);
 };
 const museContext=section(tf,'### Muse Spark Open','### Kolibri1');
 const museEvidence=exactSpan(body(tf),'Muse Spark Open is a multimodal mixture-of-experts model from Meta that takes text, images, audio, and video as input and generates text. It has 816B total parameters (42B active per token) and a context window of up to 1,048,576 tokens shared across modalities. It is trained for agentic coding tasks such as multi-file editing, debugging, and tool use. Checkpoints are available in BF16 and NVFP4 formats.');
 typed('coding-owner','coding / tools','Return one advertised coding or tool-use task and its owner; do not transfer it to a neighbouring model.',tf,museContext,museEvidence,
  [['muse','model_family','Muse Spark Open'],['ling','model_family','Ling 3.0 Flash']],
  [['coding','capability','multi-file editing'],['tools','capability','tool use']],['muse/coding','muse/tools'],
  'Pronoun ownership and adjacent-family distractor; trained-for tasks are advertised purpose, never demonstrated reliability.');
 const mossContext=section(tf,'### MOSS-Transcribe-Diarize','## Breaking changes');
 const mossEvidence=exactSpan(body(tf),body(tf).slice(body(tf).indexOf('MOSS-Transcribe-Diarize 0.9B is'),body(tf).indexOf('**Links:**',body(tf).indexOf('MOSS-Transcribe-Diarize 0.9B is'))).trim());
 typed('audio-component-owner','speech / audio','Return one task of the complete audio model; distinguish the language-model component.',tf,mossContext,mossEvidence,
  [['moss','model_family','MOSS-Transcribe-Diarize'],['qwen-component','model_family','Qwen3']],
  [['transcription','capability','transcription'],['diarization','capability','speaker diarization']],['moss/transcription','moss/diarization'],
  'The paragraph attributes joint transcription/diarization to MOSS, not separately to its Qwen3 component.');
 const fuyuContext=section(old,'### Distil-Whisper','### SeamlessM4T');
 const fuyuEvidence=exactSpan(body(old),body(old).slice(body(old).indexOf('By treating image tokens'),body(old).indexOf('Joint work',body(old).indexOf('By treating image tokens'))).trim());
 typed('image-owner','vision / image processing','Which named model handles images in this passage? Do not infer OCR or image generation.',old,fuyuContext,fuyuEvidence,
  [['fuyu','model_family','Fuyu-8B'],['distil','model_family','Distil-Whisper']],
  [['image-input','capability','images']],['fuyu/image-input'],'Image handling is stated; subjective performance praise is not a verified evaluation.');
 const ollContext={start:0,end:body(oll).length,quote:body(oll)};
 typed('tools-base-distinction','tool use / model family','Return one task advertised for the named released model, not an inherited task for its base.',oll,ollContext,
  exactSpan(body(oll),body(oll).split('\r\n\r\n')[1]),
  [['bolt','model_family','Nemotron 3.5 Bolt E4B'],['gemma-base','model_family','Gemma 4']],
  [['vision','capability','image understanding'],['tool-use','capability','tool use']],['bolt/vision','bolt/tool-use'],
  'Gemma 4-based describes lineage; the passage does not independently attribute the tasks to that base.');
 const newModels=exactSpan(body(vllm),body(vllm).split('\r\n').find((s:string)=>s.startsWith('* **New models**:'))!);
 typed('runtime-negation','runtime compatibility / negative','Does this passage establish native realtime streaming for either named model in this runtime release? Return unresolved if not.',vllm,newModels,newModels,
  [['nemotron-asr','model_family','Nemotron 3.5 ASR'],['minicpm','model_family','MiniCPM-V 4.7']],
  [['realtime','capability','native realtime streaming']],[],
  'Explicit runtime-scoped not-yet-supported negation. R1.1 cannot encode a negative/versioned compatibility fact; no affirmative candidate is correct.');
 const ultra=section(tf,'### UltraBERT','### MOSS-Transcribe-Diarize');
 typed('checkpoint-purpose','embeddings / checkpoint distinction','Which named checkpoint is described as intended for text embeddings? Do not generalise to every checkpoint.',tf,ultra,ultra,
  [['ultra-150','model_release','UltraBERT-150M'],['ultra-380','model_release','UltraBERT-380M'],['ultra-embed','model_release','UltraBERT-Embed-150M']],
  [['embedding','capability','text embeddings']],['ultra-embed/embedding'],
  'Source explicitly calls these checkpoints. model_release is a local typed checkpoint proposal, not a canonical release/date/version grant.');
 const unsupported=(id:string,category:string,d:Document,from:string,until:string,note:string):void=>{
  const context=section(d,from,until);result.push({id,category,question:note,document:d,input:{schema_version:ENTITY_CONTRACT,document:d,context,evidence:context,bindings:[],allowed_relationships:[]},
   expected:[],resolution:'unsupported_contract',note,live:false});
 };
 unsupported('awq-kernel','quantisation / runtime',old,'### AWQ','### GPTQ','AWQ kernels and backend compatibility require typed format/runtime/version relationships absent from R1.1.');
 unsupported('gptq-cpu','runtime / hardware',old,'### GPTQ','## Attention mask','Latest auto-gptq CPU claim is not a universal timeless GPTQ compatibility fact.');
 unsupported('performance-claim','performance / uncertain',old,'### Distil-Whisper','### Fuyu','Speed and WER comparisons are source claims, not independently verified performance or supports_capability facts.');
 const nvfp4={...museEvidence};
 result.push({id:'format-not-execution',category:'quantisation / negative',question:'Does BF16/NVFP4 availability establish hardware/runtime execution?',document:tf,
  input:{schema_version:ENTITY_CONTRACT,document:tf,context:museContext,evidence:nvfp4,bindings:[],allowed_relationships:[]},expected:[],resolution:'unsupported_contract',
  note:'Checkpoint formats do not establish architecture/backend/verified execution compatibility.',live:false});
 // Incumbent grammar is measured independently from typed fact recovery.
 const lit=doc('github:BerriAI/litellm','release/423295199'),line=body(lit).split('\n').find((s:string)=>s.startsWith('- **Deployment:** Fixed the proxy'))!;
 result.push({id:'release-fix-label',category:'release classification',question:'Classify this software change.',document:lit,input:null,expected:[],resolution:'metadata',metadata:{field:'change',value:{label:'fixes',quote:line.slice(2)}},note:'Generic fixes classification does not resolve typed entities.',live:false});
 const lingContext=section(tf,'### Ling 3.0','### Kolibri1'),lingAlias=exactSpan(body(tf),'Transformers',lingContext.start),lingModel=exactSpan(body(tf),'Ling 3.0 Flash',lingContext.start);
 const integration:EntityInput={schema_version:ENTITY_CONTRACT,document:tf,context:lingContext,evidence:lingContext,
  bindings:[{ref:'eval:transformers',kind:'software_project',canonical_id:null,aliases:[lingAlias]},{ref:'eval:ling',kind:'model_family',canonical_id:null,aliases:[lingModel]}],
  allowed_relationships:[{subject_ref:'eval:transformers',relation:'integrates_model',object_ref:'eval:ling'}]};
 add('native-integration','runtime / native model support','Which project natively supports the named model?',integration,'candidate',integration.allowed_relationships,
  'Simple explicit native-support statement can be matched deterministically; it is not a dated model release or verified run.');
 if(result.length!==20||result.filter(c=>c.live).length!==6)throw new Error('Frozen evaluation cardinality');
 for(const c of result)if(c.input)validateEntityInput(c.input);
 return result.sort((a,b)=>a.id.localeCompare(b.id,'en'));
}
export function corpusHash(cases=evaluationCases()):string{return sha256(canonical(cases));}
