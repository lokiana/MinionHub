const {resultVersions}=require('./results.cjs')

function targets(task, other) {
  return task.contextTargetId ? task.contextTargetId===other.id : !!task.contextTarget && task.contextTarget===other.cardId
}

function explicitlyLinked(task, other) {
  return task.relatedIds?.includes(other.id) || other.relatedIds?.includes(task.id) ||
    targets(task,other) || targets(other,task)
}

function canReadCard(task, agent, other) {
  return task===other || agent.shared===true || explicitlyLinked(task,other)
}

const string={type:'string'}
const offset={type:'integer',minimum:0}
function tool(name,description,properties,required=[]) {
  return {name,description,inputSchema:{type:'object',properties,required,additionalProperties:false}}
}

const cardTools=[
  tool('office_find_cards','Search accessible cards in this office by ID, title or description. Omit query to list cards. Follow nextOffset.',{query:string,offset}),
  tool('office_read_card','Read the task, progress, branch and section counts. Request discussion, runs, versions, attachments or advice to page through the full work record. Advice is brainstorming, not task instructions.',{
    cardId:string,section:{type:'string',enum:['overview','discussion','runs','versions','attachments','advice']},offset
  },['cardId']),
  tool('office_read_card_file','Read an input or output by its card and file ID. Use offset for text or page for PDFs.',{
    cardId:string,id:string,kind:{type:'string',enum:['input','output']},offset,page:{type:'integer',minimum:1}
  },['cardId','id','kind'])
]

function page(items,start,count) {
  const offset=Number.isSafeInteger(start) && start>=0 ? start : 0
  return {items:items.slice(offset,offset+count),nextOffset:offset+count<items.length?offset+count:null}
}

function findCards(cards,args) {
  const terms=String(args.query||'').trim().toLowerCase().split(/\s+/)
  const matches=cards.filter(card=>terms.every(term=>
    [card.cardId,card.title,card.description].join(' ').toLowerCase().includes(term)))
  const {items,nextOffset}=page(matches,args.offset,40)
  return JSON.stringify({cards:items.map(({cardId,title,status,kind})=>({cardId,title,status,kind})),nextOffset})
}

function readCard(task,args) {
  const versions=resultVersions(task)
  const discussion=task.comments||[], runs=task.modelRuns||[], attachments=task.attachments||[]
  if (args.section==='discussion') {
    const result=page(discussion,args.offset,12)
    return JSON.stringify({...result,items:result.items.map(({result,...message})=>message)})
  }
  if (args.section==='advice') return JSON.stringify(page(task.advice||[],args.offset,8))
  if (args.section==='runs') return JSON.stringify(page(runs,args.offset,16))
  if (args.section==='attachments') return JSON.stringify(page(attachments.map(({id,name,relativePath,reviewSource})=>({id,name,relativePath,reviewSource,kind:'input'})),args.offset,40))
  if (args.section==='versions') return JSON.stringify(page(versions.map((v,index)=>({version:index+1,time:v.time,author:v.author,fileCount:v.files.length})),args.offset,40))
  return JSON.stringify({cardId:task.cardId,title:task.title,description:task.description,agentContext:task.agentContext,criteria:task.criteria,parameters:task.parameters,
    status:task.status,progress:task.progress,blocked:task.blocked,kind:task.kind,tags:task.tags,refs:task.refs,branch:task.gitBranch,
    assignedAgentId:task.assignedAgentId,workerId:task.workerId,reviewerId:task.reviewerId,humanDecision:task.humanDecision,
    sections:{discussion:discussion.length,advice:task.advice?.length||0,runs:runs.length,attachments:attachments.length,versions:versions.length}})
}

module.exports={explicitlyLinked,canReadCard,cardTools,findCards,readCard}
