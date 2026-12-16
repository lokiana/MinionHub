'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const {parseDefinition}=require('./skills.cjs');
const {getChatFile}=require('./chat-files.cjs');
const {fetchMarkdown}=require('./public-images.cjs');

const string={type:'string'};
const readSkill={
  name:'office_read_skill',
  description:'Read one page of an active profile skill. Start at offset 0, then use each nextOffset once. Stop when nextOffset is null.',
  inputSchema:{type:'object',additionalProperties:false,required:['skillId'],properties:{
    skillId:string,offset:{type:'integer',minimum:0}
  }}
};
const listSkills={
  name:'office_list_skills',
  description:'List shared MinionHub skill names and IDs, office switches, and current office agents and assignments.',
  inputSchema:{type:'object',additionalProperties:false,properties:{}}
};
const installSkill={
  name:'office_install_skill',
  description:'Permanently install a skill in MinionHub, enable in this office and assign to yourself or a named office agent. Only on a direct user request. Choose exactly one source: existing skillId, attachmentId from this chat, project-relative path, public HTTPS Markdown URL (including GitHub blob or skill directory), or full markdown instructions. Supply name if missing from front matter. Imports instructions only, never runs scripts.',
  inputSchema:{type:'object',additionalProperties:false,properties:{
    skillId:string,attachmentId:string,path:string,url:string,markdown:string,name:string,description:string,
    agentId:{type:'string',description:'Omit to install for the current Admin. Otherwise use the ID from office_list_skills.'}
  }}
};

function skillUrl(value) {
  const url=URL.parse(value);
  if (!url || url.protocol!=='https:' || url.port || url.username || url.password) {
    throw new Error('Укажите публичную HTTPS-ссылку на файл навыка.');
  }
  const github=url.hostname==='github.com' && url.pathname.match(/^\/([^/]+\/[^/]+)\/(blob|tree)\/(.+)$/);
  if (github) {
    url.hostname='raw.githubusercontent.com';
    url.pathname='/'+github[1]+'/'+github[3].replace(/\/$/,'')+(github[2]==='tree'?'/SKILL.md':'');
    url.search='';
  }
  url.hash='';
  return url;
}

function requestedInstall(message) {
  const text=String(message||'').trim().replace(/«[^»]*»|"[^"]*"|\x60[^\x60]*\x60/gu,'');
  const action=/(?:^|[\s,:])(?:установи(?:те|ть)?|поставь(?:те)?|подключи(?:те|ть)?|добавь(?:те)?|сохрани(?:те|ть)?|импортируй(?:те)?|назначь(?:те)?|включи(?:те|ть)?|загрузи(?:те|ть)?|создай(?:те)?|install|add|enable|assign|import|save)(?=[\s,.:!]|$)/iu.exec(text);
  if (!action) return false;
  const before=text.slice(0,action.index);
  return !/(?:^|[\s,])(?:не|отмени|не надо|не нужно|don't|do not|never)\s*$/iu.test(before) &&
    !/(?:^|[\s,])(?:как|зачем|почему|how to)(?:\s+\S+){0,3}\s*$/iu.test(before);
}

async function definitionFrom(args,{store,officeId,chatId,fileIds,resolvePath,signal}) {
  const sources=['skillId','attachmentId','path','url','markdown'].filter(key=>args[key]);
  if (sources.length!==1 || typeof args[sources[0]]!=='string') throw new Error('Укажите один источник навыка.');
  if (args.skillId) return {id:args.skillId};
  let markdown=args.markdown, fallback='';
  if (args.url) {
    const url=skillUrl(args.url);
    const filename=decodeURIComponent(url.pathname);
    fallback=/\/skill\.md$/i.test(filename)?path.posix.basename(path.posix.dirname(filename)):path.posix.parse(filename).name;
    markdown=await fetchMarkdown(url.href,signal);
  } else if (args.path || args.attachmentId) {
    let filename;
    if (args.attachmentId) {
      if (!fileIds.includes(args.attachmentId)) throw new Error('Файл не прикреплён к этому диалогу.');
      filename=(await getChatFile(store.localRoot,officeId,chatId,args.attachmentId)).filename;
    } else filename=resolvePath(args.path);
    const stat=await fs.lstat(filename);
    if (!stat.isFile() || !/\.(md|markdown|txt)$/i.test(filename) || stat.size>128*1024) {
      throw new Error('Выберите текстовый файл навыка до 128 КБ.');
    }
    if (!/^skill\.md$/i.test(path.basename(filename))) fallback=path.parse(filename).name;
    else if (args.path) fallback=path.basename(path.dirname(filename));
    markdown=new TextDecoder('utf-8',{fatal:true}).decode(await fs.readFile(filename,{signal}));
  }
  if (Buffer.byteLength(markdown)>128*1024 || markdown.includes('\0') || /^\s*<(?:!doctype|html)/i.test(markdown)) {
    throw new Error('Нужен текст навыка в Markdown до 128 КБ.');
  }
  const definition=parseDefinition(markdown,fallback);
  if (args.name?.trim()) definition.name=args.name.trim();
  if (args.description?.trim()) definition.description=args.description.trim();
  if (definition.name?.length>180 || /[\r\n]/.test(definition.name) || definition.description.length>4000) {
    throw new Error('Слишком длинное название или описание навыка.');
  }
  return definition;
}

function chatSkills(options) {
  const {store,officeId,agentId,admin,latest,signal}=options;
  const active=()=>store.activeSkills(officeId,agentId);
  const initial=active();
  const tools=admin?[listSkills,installSkill,readSkill]:initial.length?[readSkill]:[];
  let remaining=24000;
  const context=initial.map(({id,name,description,body})=>{
    const inline=body.length<=remaining;
    if (inline) remaining-=body.length;
    return {skillId:id,name,description,instructions:inline?body:undefined};
  });
  async function call(office,name,args) {
    signal?.throwIfAborted();
    if (!office.agents.some(a=>a.id===agentId && a.enabled!==false)) throw new Error('Профиль агента недоступен.');
    if (name===readSkill.name) {
      const skill=active().find(item=>item.id===args.skillId);
      if (!skill) throw new Error('Навык не активен в этом профиле.');
      const start=Number.isSafeInteger(args.offset) && args.offset>=0?args.offset:0;
      const end=start+24000;
      return JSON.stringify({name:skill.name,offset:start,nextOffset:end<skill.body.length?end:null,
        instructions:skill.body.slice(start,end)});
    }
    if (!admin) throw new Error('Установка доступна только Админу.');
    admin.check(office);
    if (name===listSkills.name) return JSON.stringify({
      skills:store.state.skills.map(({id,name,description})=>({id,name,description,enabled:office.enabledSkillIds.includes(id)})),
      agents:office.agents.filter(a=>a.enabled!==false).map(({id,name,role,skillIds})=>({id,name,role,skillIds}))
    });
    if (name!==installSkill.name || !requestedInstall(latest)) {
      throw new Error('Для постоянной установки попросите Админа установить или подключить конкретный навык.');
    }
    const definition=await definitionFrom(args,options);
    admin.check(office);
    const receipt=store.installChatSkill(officeId,agentId,args.agentId??agentId,definition);
    return JSON.stringify({...receipt,active:true});
  }
  return {tools,context,call};
}

module.exports={chatSkills,skillUrl};
