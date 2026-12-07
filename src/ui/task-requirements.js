'use strict';

const TaskRequirements = (() => {
  const kinds = {
    text: {
      defaults: {genre:'По описанию задачи',audience:'Команда проекта',format:'Markdown'},
      tag: 'Текст', fields: [['genre','Вид текста','Бриф'],['audience','Кто будет читать текст','Например, 3D-художник'],['format','Формат','Markdown']],
      formats: ['Markdown','TXT','PDF','DOCX','HTML'],
      options: [['proofread','Проверить орфографию и пунктуацию.']]
    },
    code: {
      defaults: {module:'По описанию задачи',environment:'Среда проекта',test:'Проверить на примере задачи'},
      tag: 'Код', fields: [['module','Файл или модуль','avatar_loader.py'],['environment','Среда','Python · Pillow'],['test','Как проверить','Загрузить приложенный PNG']],
      options: [['tests','Прогнать существующие тесты.'],['example','Проверить исправление на приложенном примере.']]
    },
    image: {
      defaults: {count:1,width:1024,height:1024,square:true,format:'PNG',background:'Прозрачный'},
      tag: 'Изображения', fields: [['count','Количество','1',true],['width','Ширина, px','1024',true],['height','Высота, px','1024',true],['format','Формат','PNG'],['background','Фон'],['accents','Акценты']],
      formats: ['PNG','JPEG','WebP','AVIF','GIF','SVG','TIFF'],
      backgrounds: ['Прозрачный','Тёмный','Светлый','Окружение'],
      options: [['angles','Варианты отличаются ракурсом.'],['thumbnail','Лицо и силуэт читаются в миниатюре.']]
    },
    '3d': {
      defaults: {formats:'GLB, FBX',target:'Unity',triangles:5000,scale:'1 единица = 1 метр'},
      tag: '3D', fields: [['formats','Форматы экспорта','GLB, FBX'],['target','Импорт в','Unity'],['triangles','Лимит геометрии, треугольники','5000',true],['scale','Масштаб','Например, 1 единица = 1 метр']],
      formats: ['GLB','glTF','FBX','OBJ','STL','USDZ','BLEND'],
      options: [['import','Модель импортируется в указанное приложение.','target'],['textures','Текстуры подключены.']]
    },
    fx: {
      defaults: {target:'Unity',format:'VFX Graph',duration:'2 секунды'},
      tag: 'FX', fields: [['target','Целевая среда','Unity · VFX Graph'],['format','Формат','Например, Shader Graph'],['duration','Длительность','2 секунды']],
      formats: ['VFX Graph','Shader Graph','Particle System','Prefab'],
      options: [['import','Эффект запускается в указанной среде.','target'],['loop','Зацикливание происходит без заметного скачка.']]
    }
  };
  const definition = kind => Object.hasOwn(kinds,kind) ? kinds[kind] : {fields:[],options:[]};
  function executorKinds(tags = []) {
    const selected = new Set(tags.map(tag=>tag.trim().toLowerCase()));
    const allowed = Object.keys(kinds).filter(kind=>selected.has(kinds[kind].tag.toLowerCase()));
    if (selected.has('контекст')) allowed.push('context');
    return allowed;
  }
  const canAssign = agent => agent?.enabled!==false && ['worker','admin'].includes(agent?.role);
  const assignedKinds = agent => agent.role==='admin' ? ['text','code','image','3d','fx','context'] : executorKinds(agent.tags);
  const criterionLines = text => (typeof text === 'string' ? text : '').split(/\r?\n/)
    .map(line=>line.replace(/^[ \t]*(?:[-+*•]|\d+[.)])(?:[ \t]+|$)/, '').trim()).filter(Boolean);
  const criterionKey = text => text.normalize('NFKC').toLowerCase().replace(/\s+/g,' ').trim();
  function templates(kind, saved) {
    return saved?.[kind] ?? definition(kind).options.map(([id,text,parameter])=>
      parameter ? {id,text,parameter} : {id,text});
  }
  function normalize(kind, raw, selected) {
    const {fields, options} = definition(kind);
    const parameters = {};
    for (const [key,label,,numeric] of fields) {
      const value = raw && Object.hasOwn(raw,key) ? String(raw[key] ?? '').trim() : '';
      if (!value) continue;
      if (numeric && (!/^\d+$/.test(value) || Number(value)<1 || !Number.isSafeInteger(Number(value)))) {
        throw new Error(`Поле «${label}» должно быть целым положительным числом.`);
      }
      parameters[key] = numeric ? Number(value) : value.slice(0,500);
    }
    if (kind === 'image' && raw?.square === true) {
      const side = parameters.width ?? parameters.height;
      if (side) {
        parameters.width = side;
        parameters.height = side;
      }
      parameters.square = true;
    }
    const suggestedCriteria = options.filter(([key,,required])=>Array.isArray(selected) && selected.includes(key) && (!required || parameters[required]))
      .map(([key])=>key);
    return {parameters,suggestedCriteria};
  }
  function entries(task) {
    return definition(task.kind).fields.flatMap(([key,label])=>Object.hasOwn(task.parameters||{},key) ? [[label,task.parameters[key]]] : []);
  }
  function selectedCriteria(task) {
    return definition(task.kind).options.filter(([key,,required])=>task.suggestedCriteria?.includes(key) &&
      (!required || task.parameters?.[required])).map(([,label])=>label);
  }
  function editorCriteria(task) {
    const written = new Set(criterionLines(task.criteria).map(criterionKey));
    return [...selectedCriteria(task).filter(text=>!written.has(criterionKey(text))),task.criteria].filter(Boolean).join('\n');
  }
  function generatedCriteria(task) {
    return [...entries(task).map(([label,value])=>`${label} — ${value}`), ...selectedCriteria(task)];
  }
  function criteria(task) {
    return [...generatedCriteria(task),...criterionLines(task.criteria)];
  }
  function acceptance(task) {
    const generated=generatedCriteria(task);
    return generated.length?[...generated,task.criteria].filter(Boolean).join('\n'):task.criteria;
  }
  return {definition,executorKinds,canAssign,assignedKinds,normalize,entries,criteria,acceptance,criterionLines,criterionKey,templates,editorCriteria};
})();

if (typeof module !== 'undefined') module.exports = TaskRequirements;
