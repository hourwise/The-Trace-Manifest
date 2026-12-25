export const TAXONOMY_VERSION='trace-model-purpose-v1';
export const TAXONOMY:Record<string,string[]>={
 modality_input:['text','image','audio','video','spatial','actions'],modality_output:['text','image','audio','video','spatial','actions','vectors','scores'],
 capability:['text_generation','chat','summarisation','translation','question_answering','mathematical_reasoning','logical_reasoning','structured_reasoning',
 'code_generation','debugging','repository_editing','tool_calling','function_calling','structured_output','multi_step_workflows',
 'fiction','roleplay','dialogue','content_writing','image_understanding','visual_question_answering','ocr',
 'text_to_image','image_editing','inpainting','upscaling','text_to_video','image_to_video','video_editing',
 'speech_to_text','transcription','tts','voice_cloning','speech_synthesis','speech_to_speech','conversational_voice',
 'music_generation','sound_effects','audio_generation','text_embeddings','multimodal_embeddings','reranking','classification','search_support',
 'scientific_reasoning','domain_analysis','3d_generation','spatial_understanding','robotics_control','action_prediction','multimodal'],
 intended_purpose:['general_text','coding','agents','creative_writing','reasoning','vision','image_generation','video_generation','speech_recognition','speech_generation','speech_interaction','audio_music','embeddings','retrieval','scientific','spatial_3d','robotics_action'],
 demonstrated_suitability:['coding','creative_writing','tts','speech_to_text','image_generation','video_generation','music_generation','vision','embeddings','reranking','agents'],
};
export interface Label {dimension:string;label:string;verification:'publisher_stated_unverified'|'source_metadata'|'model_suggested_unverified';pointer:string}
const PIPELINES:Record<string,[string[],string[],string[],string[]]>={
 'text-generation':[['text_generation'],['general_text'],['text'],['text']],
 'text2text-generation':[['text_generation'],['general_text'],['text'],['text']],
 'summarization':[['summarisation'],['general_text'],['text'],['text']],
 'translation':[['translation'],['general_text'],['text'],['text']],
 'question-answering':[['question_answering'],['general_text'],['text'],['text']],
 'image-text-to-text':[['image_understanding','multimodal'],['vision'],['text','image'],['text']],
 'visual-question-answering':[['visual_question_answering'],['vision'],['image','text'],['text']],
 'text-to-image':[['text_to_image'],['image_generation'],['text'],['image']],
 'image-to-image':[['image_editing'],['image_generation'],['image'],['image']],
 'text-to-video':[['text_to_video'],['video_generation'],['text'],['video']],
 'image-to-video':[['image_to_video'],['video_generation'],['image'],['video']],
 'automatic-speech-recognition':[['speech_to_text','transcription'],['speech_recognition'],['audio'],['text']],
 'text-to-speech':[['tts','speech_synthesis'],['speech_generation'],['text'],['audio']],
 'text-to-audio':[['audio_generation'],['audio_music'],['text'],['audio']],
 'audio-to-audio':[['speech_to_speech'],['speech_interaction'],['audio'],['audio']],
 'feature-extraction':[['text_embeddings'],['embeddings'],['text'],['vectors']],
 'sentence-similarity':[['text_embeddings'],['embeddings'],['text'],['vectors']],
 'text-ranking':[['reranking'],['retrieval'],['text'],['scores']],
 'text-classification':[['classification'],['retrieval'],['text'],['scores']],
};
const TAGS:Record<string,[string,string][]>={coding:[['intended_purpose','coding']],code:[['intended_purpose','coding']],
 'tool-calling':[['capability','tool_calling'],['intended_purpose','agents']], 'function-calling':[['capability','function_calling'],['intended_purpose','agents']],
 'creative-writing':[['intended_purpose','creative_writing']],reasoning:[['intended_purpose','reasoning']],music:[['capability','music_generation'],['intended_purpose','audio_music']],
 'voice-cloning':[['capability','voice_cloning']],ocr:[['capability','ocr']],robotics:[['intended_purpose','robotics_action']],'3d':[ ['intended_purpose','spatial_3d'] ]};
export function classifyPurpose(model:Record<string,any>):Label[] {
  const labels:Label[]=[];
  const add=(dimension:string,label:string,pointer:string):void=>{if(!labels.some(l=>l.dimension===dimension&&l.label===label))labels.push({dimension,label,pointer,verification:'publisher_stated_unverified'});};
  const pipeline=model.pipeline_tag??model.cardData?.pipeline_tag;
  const ptr=model.pipeline_tag?'/pipeline_tag':'/cardData/pipeline_tag';
  const map=PIPELINES[pipeline];if(map)for(const [i,dimension]of ['capability','intended_purpose','modality_input','modality_output'].entries())for(const l of map[i])add(dimension,l,ptr);
  for(const path of ['tags','cardData.tags']) {
    const tags=path==='tags'?model.tags:model.cardData?.tags;
    if(Array.isArray(tags))tags.forEach((t,i)=>{for(const[d,l]of TAGS[String(t).toLowerCase()]??[])add(d,l,`/${path.replace('.','/')}/${i}`);});
  }
  return labels.sort((a,b)=>`${a.dimension}:${a.label}`.localeCompare(`${b.dimension}:${b.label}`,'en'));
}
export function validLabel(dimension:string,label:string):boolean{return TAXONOMY[dimension]?.includes(label)??false;}
