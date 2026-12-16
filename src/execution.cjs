'use strict';

// Base mirrors the Desktop profile used for this release. It never grants OS permissions.
const base = Object.freeze({ model:'gpt-6.3-astra', effort:'high', serviceTier:'default' });

function option(value) {
  if (!value) return '';
  if (typeof value!=='string' || !/^[a-zA-Z0-9_.-]{1,128}$/.test(value)) throw new Error('Недопустимый параметр Codex.');
  return value;
}

function profile(input = {}) {
  const mode=input.mode || 'base';
  if (!['base','agent','custom'].includes(mode)) throw new Error('Неизвестный профиль Codex.');
  if (!['auto','project','isolated'].includes(input.workspace || 'auto')) throw new Error('Неизвестная рабочая среда.');
  if (!['auto','all'].includes(input.images || 'auto')) throw new Error('Неизвестный режим загрузки изображений.');
  return { mode, workspace:input.workspace || 'auto', ...(input.images==='all' && {images:'all'}),
    ...(mode==='custom' && {model:option(input.model),effort:option(input.effort),serviceTier:option(input.serviceTier) || 'default'}) };
}

function resolveExecution(task, agent, models=[], phase='worker') {
  const settings=task.execution;
  const selected=!settings || settings.mode==='agent' ? agent : settings.mode==='base' ? base : settings;
  let {model,effort,serviceTier}=selected;
  const spec=models.find(m=>model ? m.id===model : m.isDefault);
  if (effort==='adaptive') {
    const desired=['discussion','clarification','advice'].includes(phase)?'medium':'high';
    effort=spec && !spec.efforts.includes(desired) ? spec.defaultEffort : desired;
  }
  if (serviceTier && serviceTier!=='default' && !spec?.serviceTiers?.some(t=>t.id===serviceTier)) {
    throw new Error('Выбранная скорость Codex недоступна. Проверьте модель и тариф или выберите Standard.');
  }
  return { model, effort, serviceTier:serviceTier || 'default' };
}

module.exports={base,profile,resolveExecution,option};
