'use strict';

const normalize=text=>text.normalize('NFKC').trim().replace(/\s+/gu,' ').toLowerCase().replace(/ё/g,'е');
const allAnswer=/^(?:все(?: черновики)?|все их|их все|all(?: drafts)?)$/u;
const allCommand=/^(?:(?:удали(?:те|ть)?|удаляй|убери(?:те)?|сотри(?:те)?|снеси|очисти(?:те)?) (?:все черновики|черновики все)|очисти(?:те)? черновики|(?:delete|remove|clear) all drafts|clear drafts)$/u;
const unspecified=/^(?:(?:удали(?:те|ть)?|удаляй|убери(?:те)?|сотри(?:те)?|снеси) черновики|(?:delete|remove) drafts)$/u;
const instructions={text:'Ничего не удалено. Для удаления укажи команду с номерами карточек или «удали все черновики».'};

function command(text,agent) {
  const value=normalize(text);
  const mention='@'+normalize(agent.name);
  return (value.startsWith(mention+' ') || value.startsWith(mention+',') ? value.slice(mention.length).replace(/^[, ]+/,'') : value)
    .replace(/[!.]+$/,'').replace(/^пожалуйста,? /,'').replace(/,? пожалуйста$/,'').trim();
}

// Only a direct reply to this chat's pending question may omit the verb.
// Never infer authorization from a model plan, quoted text or the prompt.
async function draftDeletion({office,agent,chatId,latest,drafts,question,scheduler,signal},plan) {
  const input=command(latest,agent);
  const scope={officeId:office.id,agentId:agent.id,chatId};
  const pending=question && chatId && Object.keys(scope).every(k=>question[k]===scope[k]);
  const none={text:'В этом проекте нет свободных черновиков.'};
  const clarify=()=>drafts.length ? {
    text:'Какие черновики удалить? Укажи номера карточек или напиши «все», чтобы удалить все свободные черновики ('+drafts.length+').',
    draftQuestion:{...scope,ids:drafts.map(d=>d.id)}
  } : none;
  let all=allCommand.test(input);
  let cardIds;
  if (!plan) {
    if (unspecified.test(input)) return clarify();
    if (!all && pending) {
      if (/^(?:нет|отмена|отмени|не надо|не удаляй|никакие|cancel|none)$/u.test(input))
        return {text:'Удаление отменено.'};
      all=allAnswer.test(input);
      if (!all) {
        const ids=input.split(/\s*[,;]\s*|\s+и\s+|\s+and\s+/u);
        if (!ids.every(id=>drafts.some(d=>normalize(d.cardId)===id))) return;
        cardIds=ids;
      }
      if (question.ids) {
        const original=new Set(question.ids);
        if ((all && original.size!==drafts.length) ||
            drafts.some(d=>(all || cardIds.includes(normalize(d.cardId))) && !original.has(d.id)))
          return {text:'Список черновиков изменился. Ничего не удалено. Проверь список и повтори команду с нужными номерами или «удали все черновики».'};
      } else {
        const previous=command(question.legacy || '',agent);
        if (!unspecified.test(previous) && !allCommand.test(previous)) return instructions;
      }
    } else if (!all) return;
  } else {
    if (/из\s+(?:всех\s+)?описани|упоминани|фраз[уы]|from (?:the )?descriptions?|mentions?/iu.test(input))
      return {text:'Карточки не удалены. Уточните текст, который нужно изменить в описаниях.'};
    if (!deletionRequested(input)) return instructions;
    all=plan.action==='delete_all_drafts';
    if (all && /кроме|исключени|except|\bbut\b/u.test(input)) return {text:'Ничего не удалено. Укажи номера черновиков для удаления с учётом исключений.'};
    if (all && !/(?:^|\s)(?:все черновики|черновики все|all (?:the )?drafts|очисти(?:те)? черновики|clear drafts)(?:\s|$)/u.test(input))
      return /черновик|\bdrafts?\b/u.test(input) ? clarify() : instructions;
    cardIds=plan.cardIds;
    if (!all && !cardIds?.length) return clarify();
  }
  const targets=all ? drafts : cardIds.map(id=>drafts.find(d=>normalize(d.cardId)===normalize(id)));
  if (targets.some(d=>!d)) return {text:'Один из указанных черновиков не найден в текущем проекте. Проверь номера карточек.'};
  const ids=[...new Set(targets.map(d=>d.id))];
  if (!ids.length) return none;
  signal.throwIfAborted();
  await scheduler.remove(office.id,ids,{draftsOnly:true,signal});
  return {text:'Удалено черновиков: '+ids.length+(all?'':'. '+[...new Set(targets.map(d=>d.cardId))].join(', '))};
}

function deletionRequested(text) {
  return /(?:^|\s)(?:удал|убер|убрат|сотри|стереть|очист|delete|remove|clear)/u.test(text) &&
    !/(?:^|\s)не\s|\b(?:don't|do not|never)\b|\?/u.test(text);
}

module.exports={draftDeletion};
